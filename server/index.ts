/**
 * Match server. Owner: NET.
 *
 * Lobby, rooms, and the turn clock for server-paced lockstep (see
 * `src/net/protocol.ts`). It never simulates the game: it decides *when* each
 * player's command happens and relays it to everyone, compares the checksums
 * the clients report, and handles players leaving and coming back.
 *
 * ## Disconnects
 *
 * A player who drops mid-match is not removed. The match pauses for everyone
 * and the player has `RECONNECT_GRACE_SECONDS` to return. Every turn the room
 * has issued is kept, so a returning client — even one that reloaded the page
 * and has nothing — is sent the turns it is missing and replays them to catch
 * up. Only when that client reports it is caught up does the clock resume.
 * A player who does not return in time forfeits.
 *
 * ## Lo que llega de fuera
 *
 * Este proceso está abierto a internet y lo que recibe no lo ha escrito el
 * juego: lo ha escrito cualquiera. La regla es que nada de lo que mande un
 * desconocido puede tumbar el proceso, ocupar memoria sin límite ni llegarles a
 * los demás tal cual. Qué se aguanta y qué no está en «Límites», más abajo, y
 * `tests/servidor.test.js` le hace al servidor todo lo que aquí se dice que
 * aguanta. Lo que no puede impedir está en `docs/SEGURIDAD.md`.
 *
 * Run with `npm run server` (Node 23.6+ runs this TypeScript directly). In
 * production it also serves the built client from `dist/`, so one process —
 * one Railway service — hosts the whole game. `PORT` comes from the
 * environment, as hosting platforms require.
 */

import { createServer, type IncomingMessage } from 'node:http';
import { randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { WebSocketServer, WebSocket } from 'ws';
import { sanitizeCommand } from '../src/gameplay/commandShape.ts';
import { creaWeb } from './web.ts';
import {
  HASH_EVERY_TICKS,
  HERO_KEYS,
  isSkin,
  PAUSES_PER_PLAYER,
  PAUSE_SECONDS,
  PROTOCOL_VERSION,
  RECONNECT_GRACE_SECONDS,
  ROOM_CAPACITY,
  SNAPSHOT_EVERY_TICKS,
  TURN_MS,
  TURN_TICKS,
  type ClientMessage,
  type LobbyPlayer,
  type RoomMode,
  type RoomSummary,
  type RoomView,
  type ServerMessage,
  type TurnRecord,
  type WaitingPlayer,
  type WireCommand,
} from '../src/net/protocol.ts';

const PORT = Number(process.env.PORT ?? 8787);
/** Overridable so the forfeit path can be tested without waiting a minute. */
const GRACE_MS = Number(process.env.RECONNECT_GRACE_SECONDS ?? RECONNECT_GRACE_SECONDS) * 1000;
/** A rejoining client replaying a long match gets longer, but not forever. */
const LOADING_LIMIT_MS = 5 * 60 * 1000;
/** How long a pause holds the clock before the match restarts by itself. */
const PAUSE_MS = Number(process.env.PAUSE_SECONDS ?? PAUSE_SECONDS) * 1000;

// ── Límites ──────────────────────────────────────────────────────────────────

/** Largest message a client may send, in bytes. Commands are tiny. */
const MAX_MESSAGE = 2048;
/** Commands one player may send per turn; more is a stuck key or abuse. */
const MAX_COMMANDS_PER_TURN = 20;
/**
 * Órdenes de un jugador en toda una partida. Se guardan todas, para quien tenga
 * que volver, así que sin tope son memoria que se le regala a cualquiera. Dos
 * horas dando cuatro por segundo sin parar no llegan a la mitad.
 */
const MAX_COMMANDS_PER_MATCH = 60_000;
/** Mensajes por segundo que se le atienden a una conexión, y cuántos de golpe. */
const MESSAGES_PER_SECOND = 40;
const MESSAGE_BURST = 160;
/** Conexiones a la vez, en total y desde una misma dirección. 0 quita el límite. */
const MAX_CLIENTS = Number(process.env.MAX_CLIENTS ?? 1000);
const MAX_PER_IP = Number(process.env.MAX_PER_IP ?? 40);
/** Segundos que tiene quien se conecta para decir quién es. */
const GREET_MS = Number(process.env.GREET_SECONDS ?? 10) * 1000;
/** Una partida que sigue abierta pasado esto no la está jugando nadie. */
const MATCH_LIMIT_MS = 5 * 60 * 60 * 1000;
/** Salas que se enseñan en la lista. */
const MAX_LISTED = 50;
/**
 * Webs desde las que se puede jugar contra este servidor, además de la que
 * sirve él mismo. Separadas por comas: `https://mi-juego.com`.
 */
const ALLOWED_ORIGINS = (process.env.ALLOWED_ORIGINS ?? '').split(',').map((o) => o.trim()).filter(Boolean);

/** Turns the clock keeps running after a forfeit, so the forfeit turn is delivered and played. */
const DRAIN_TURNS = 30;
/** Recoveries a match may need before it is called irrecoverable. */
const MAX_RESYNCS = 3;

interface Client {
  id: string;
  ws: WebSocket;
  name: string;
  greeted: boolean;
  room: Room | null;
  alive: boolean;
  /** De dónde viene, para contar cuántas tiene abiertas. Ni se guarda ni se escribe. */
  from: string;
  /** Mensajes que aún se le atienden; se rellena solo. Ver `allowed`. */
  budget: number;
  budgetAt: number;
}

interface Member {
  client: Client;
  team: 0 | 1;
  hero: string | null;
  skin: string;
  ready: boolean;
  slot: number;
  token: string;
  connected: boolean;
  /** Has built the match and is caught up with the turns. */
  loaded: boolean;
  /** Left for good (explicitly, or the grace ran out). Never waited for again. */
  gone: boolean;
  disconnectedAt: number | null;
  loadingSince: number | null;
  sentThisTurn: number;
  /** Órdenes que lleva en toda la partida. */
  sent: number;
  /** When this player paused the match, or null. */
  pausedAt: number | null;
  /** Pauses left this match. */
  pauses: number;
}

interface Room {
  code: string;
  mode: RoomMode;
  hostId: string;
  members: Member[];
  started: boolean;
  startedAt: number;
  seed: number;
  turn: number;
  /** Wall-clock time turn 0 would have happened, adjusted after every pause. */
  clockStart: number;
  /** True while the clock is advancing; false before the first load and during pauses. */
  running: boolean;
  timer: ReturnType<typeof setInterval> | null;
  pending: WireCommand[];
  /** Turns that carried commands, for replaying to a rejoining client. */
  history: TurnRecord[];
  hashes: Map<number, Map<number, number>>;
  desynced: boolean;
  /** True while somebody is replaying the match to get back in step. */
  resyncing: boolean;
  /** How many recoveries this match has needed. */
  resyncs: number;
  drain: number | null;
  /** Serialised last `waiting` broadcast, to send only on change or once a second. */
  lastWaiting: string;
  lastWaitingAt: number;
}

const clients = new Map<string, Client>();
const rooms = new Map<string, Room>();
let nextClientId = 1;

// ── Helpers ──────────────────────────────────────────────────────────────────

function send(client: Client, msg: ServerMessage): void {
  if (client.ws.readyState === WebSocket.OPEN) client.ws.send(JSON.stringify(msg));
}

function broadcast(room: Room, msg: ServerMessage): void {
  const data = JSON.stringify(msg);
  for (const m of room.members) {
    if (m.connected && m.client.ws.readyState === WebSocket.OPEN) m.client.ws.send(data);
  }
}

/**
 * Un nombre que se puede enseñar en la pantalla de otro y escribir en un
 * registro: sin etiquetas, sin saltos de línea y sin las letras invisibles que
 * dan la vuelta al texto o lo estiran hacia arriba.
 */
function cleanName(raw: unknown): string {
  const text = typeof raw === 'string' ? raw.slice(0, 200) : '';
  const name = text
    .replace(/[\p{C}\p{Zl}\p{Zp}<>&"`]/gu, ' ')
    .replace(/\p{M}{3,}/gu, '')
    .replace(/\s+/g, ' ')
    .trim();
  return [...name].slice(0, 20).join('').trim() || 'Jugador';
}

/**
 * Si a esta conexión se le atiende un mensaje más. Cada una tiene un cupo que se
 * va rellenando: jugando no se gasta ni la cuarta parte.
 */
function allowed(client: Client): boolean {
  const now = performance.now();
  client.budget = Math.min(MESSAGE_BURST, client.budget + ((now - client.budgetAt) / 1000) * MESSAGES_PER_SECOND);
  client.budgetAt = now;
  if (client.budget < 1) return false;
  client.budget--;
  return true;
}

/** Compara dos claves sin que el tiempo que tarda diga cuánto se parecen. */
function sameToken(a: string, b: unknown): boolean {
  if (typeof b !== 'string' || a.length !== b.length || a === '') return false;
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/** Four letters, no I/O/0/1 look-alikes, so a code read aloud is unambiguous. */
function newCode(): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  for (;;) {
    let code = '';
    for (let i = 0; i < 4; i++) code += alphabet[randomInt(alphabet.length)];
    if (!rooms.has(code)) return code;
  }
}

function view(room: Room): RoomView {
  return {
    code: room.code,
    mode: room.mode,
    hostId: room.hostId,
    started: room.started,
    players: room.members.map(
      (m): LobbyPlayer => ({ id: m.client.id, name: m.client.name, team: m.team, hero: m.hero, skin: m.skin, ready: m.ready }),
    ),
  };
}

function summaries(): RoomSummary[] {
  const out: RoomSummary[] = [];
  for (const room of rooms.values()) {
    if (room.started) continue;
    const capacity = ROOM_CAPACITY[room.mode];
    if (room.members.length >= capacity) continue;
    const host = room.members.find((m) => m.client.id === room.hostId);
    out.push({ code: room.code, mode: room.mode, host: host?.client.name ?? '—', players: room.members.length, capacity });
    if (out.length >= MAX_LISTED) break;
  }
  return out;
}

function publishRoom(room: Room): void {
  broadcast(room, { t: 'room', room: view(room) });
}

function newRoom(mode: RoomMode, hostId: string): Room {
  return {
    code: newCode(),
    mode,
    hostId,
    members: [],
    started: false,
    startedAt: 0,
    seed: 0,
    turn: 0,
    clockStart: 0,
    running: false,
    timer: null,
    pending: [],
    history: [],
    hashes: new Map(),
    desynced: false,
    resyncing: false,
    resyncs: 0,
    drain: null,
    lastWaiting: '',
    lastWaitingAt: 0,
  };
}

// ── Lobby ────────────────────────────────────────────────────────────────────

/** An explicit exit: the lobby button, or leaving a match for good. */
function leaveRoom(client: Client): void {
  const room = client.room;
  if (!room) return;
  client.room = null;
  const member = room.members.find((m) => m.client === client);
  if (!member) return;

  if (!room.started) {
    room.members = room.members.filter((m) => m !== member);
    if (room.members.length === 0) {
      rooms.delete(room.code);
    } else {
      if (room.hostId === client.id) room.hostId = room.members[0]!.client.id;
      publishRoom(room);
    }
    send(client, { t: 'room', room: null });
    return;
  }
  forfeit(room, member);
}

/** A socket closed. In the lobby that is a leave; mid-match, a disconnect with a grace period. */
function dropClient(client: Client): void {
  const room = client.room;
  if (!room) return;
  const member = room.members.find((m) => m.client === client);
  if (!member) return;
  if (!room.started) {
    leaveRoom(client);
    return;
  }
  if (member.gone || !member.connected) return;
  member.connected = false;
  member.loaded = false;
  member.disconnectedAt = Date.now();
  member.loadingSince = null;
  log(`room ${room.code}: ${client.name} disconnected`);
  updateClock(room);
}

/**
 * Removes a player from a running match. The forfeit is itself a command, so
 * every remaining client processes it on the same tick and the match ends
 * identically for all of them.
 */
function forfeit(room: Room, member: Member): void {
  if (member.gone) return;
  member.gone = true;
  member.connected = false;
  member.loaded = false;
  member.disconnectedAt = null;
  // A pause dies with the player who called it; the rest play on.
  member.pausedAt = null;
  if (member.client.room === room) member.client.room = null;
  room.pending.push({ slot: member.slot, cmd: { kind: 'forfeit' } });
  broadcast(room, { t: 'left', slot: member.slot, name: member.client.name });
  log(`room ${room.code}: ${member.client.name} forfeited`);

  if (room.members.every((m) => m.gone)) {
    stopRoom(room);
    return;
  }
  // Con un equipo entero fuera la partida ha terminado: el reloj sigue lo justo
  // para que esa última orden llegue y se juegue. Si al que se va le queda un
  // compañero, siguen: antes, en un tres contra tres, bastaba con que uno se
  // marchara para quitarles la partida a los otros cinco.
  const teamLeft = room.members.every((m) => m.gone || m.team !== member.team);
  if (teamLeft && room.drain === null) room.drain = DRAIN_TURNS;
  updateClock(room);
}

function joinRoom(client: Client, room: Room): void {
  if (room.started) return send(client, { t: 'error', message: 'La partida ya ha empezado' });
  if (room.members.length >= ROOM_CAPACITY[room.mode]) {
    return send(client, { t: 'error', message: 'La sala está llena' });
  }
  leaveRoom(client);
  const onTeam0 = room.members.filter((m) => m.team === 0).length;
  const onTeam1 = room.members.length - onTeam0;
  room.members.push({
    client,
    team: onTeam1 < onTeam0 ? 1 : 0,
    hero: null,
    skin: '',
    ready: false,
    slot: -1,
    token: '',
    connected: true,
    loaded: false,
    gone: false,
    disconnectedAt: null,
    loadingSince: null,
    sentThisTurn: 0,
    sent: 0,
    pausedAt: null,
    pauses: PAUSES_PER_PLAYER,
  });
  client.room = room;
  publishRoom(room);
}

function startMessage(room: Room, member: Member): ServerMessage {
  return {
    t: 'start',
    code: room.code,
    seed: room.seed,
    mode: room.mode,
    players: room.members.map((m) => ({ slot: m.slot, team: m.team, heroKey: m.hero!, name: m.client.name, skin: m.skin })),
    yourSlot: member.slot,
    token: member.token,
  };
}

function maybeStart(room: Room): void {
  const capacity = ROOM_CAPACITY[room.mode];
  if (room.started || room.members.length !== capacity) return;
  if (!room.members.every((m) => m.ready && m.hero)) return;

  room.started = true;
  room.startedAt = Date.now();
  room.seed = randomInt(1, 2 ** 31 - 1);
  // Slots in join order; the host is slot 0.
  room.members.forEach((m, i) => {
    m.slot = i;
    m.token = randomBytes(18).toString('hex');
    m.loadingSince = Date.now();
  });
  for (const m of room.members) send(m.client, startMessage(room, m));
  // The timer runs from now on, but turns only advance once everyone has built
  // the match — see `updateClock`.
  room.timer = setInterval(() => tick(room), TURN_MS / 2);
  log(`room ${room.code} started (${room.members.map((m) => `${m.client.name}/${m.hero}/t${m.team}`).join(', ')})`);
}

// ── Turn clock ───────────────────────────────────────────────────────────────

/** Players the match is currently waiting on. */
function waitingOn(room: Room, now: number): WaitingPlayer[] {
  const out: WaitingPlayer[] = [];
  for (const m of room.members) {
    if (m.gone) continue;
    if (!m.connected) {
      const left = Math.max(0, GRACE_MS - (now - (m.disconnectedAt ?? now)));
      out.push({ slot: m.slot, name: m.client.name, reason: 'disconnected', secondsLeft: Math.ceil(left / 1000) });
    } else if (!m.loaded) {
      out.push({ slot: m.slot, name: m.client.name, reason: 'loading', secondsLeft: -1 });
    } else if (m.pausedAt !== null) {
      const left = Math.max(0, PAUSE_MS - (now - m.pausedAt));
      out.push({ slot: m.slot, name: m.client.name, reason: 'paused', secondsLeft: Math.ceil(left / 1000) });
    }
  }
  return out;
}

/**
 * Starts or stops the clock to match who is present, and tells everyone.
 * Resuming re-anchors the clock at the current turn, so the time spent paused
 * is not played back afterwards as a burst of turns.
 */
function updateClock(room: Room): void {
  const now = Date.now();
  const waiting = waitingOn(room, now);
  const shouldRun = waiting.length === 0 || room.drain !== null;
  if (shouldRun && !room.running) {
    room.running = true;
    room.clockStart = performance.now() - room.turn * TURN_MS;
  } else if (!shouldRun && room.running) {
    room.running = false;
  }
  const serial = JSON.stringify(waiting);
  if (serial !== room.lastWaiting || (waiting.length > 0 && now - room.lastWaitingAt >= 1000)) {
    room.lastWaiting = serial;
    room.lastWaitingAt = now;
    broadcast(room, { t: 'waiting', players: waiting });
  }
}

function tick(room: Room): void {
  const now = Date.now();
  if (now - room.startedAt > MATCH_LIMIT_MS) {
    stopRoom(room);
    return;
  }
  // Deadlines first: a player out of time forfeits, which may unpause.
  for (const m of room.members) {
    if (m.gone) continue;
    // A pause that runs out lets go on its own, so a player who walked away
    // cannot hold the match hostage.
    if (m.pausedAt !== null && now - m.pausedAt > PAUSE_MS) {
      m.pausedAt = null;
      broadcast(room, { t: 'paused', slot: m.slot, name: m.client.name, paused: false });
    }
    if (!m.connected && m.disconnectedAt !== null && now - m.disconnectedAt > GRACE_MS) forfeit(room, m);
    else if (m.connected && !m.loaded && m.loadingSince !== null && now - m.loadingSince > LOADING_LIMIT_MS) {
      forfeit(room, m);
    }
  }
  if (!rooms.has(room.code)) return;
  updateClock(room);
  if (!room.running) return;

  const due = Math.floor((performance.now() - room.clockStart) / TURN_MS);
  while (room.turn < due) {
    room.turn++;
    const cmds = room.pending;
    room.pending = [];
    if (cmds.length > 0) room.history.push({ n: room.turn, cmds });
    for (const m of room.members) m.sentThisTurn = 0;
    broadcast(room, { t: 'turn', n: room.turn, cmds });
    if (room.drain !== null && --room.drain <= 0) {
      stopRoom(room);
      return;
    }
  }
}

function stopRoom(room: Room): void {
  if (room.timer) clearInterval(room.timer);
  room.timer = null;
  rooms.delete(room.code);
  for (const m of room.members) if (m.client.room === room) m.client.room = null;
  log(`room ${room.code} closed`);
}

function recordHash(room: Room, member: Member, tick: number, hash: number): void {
  // Nothing to compare while somebody is rebuilding their simulation: their
  // reports belong to the old, wrong timeline.
  if (room.desynced || room.resyncing || tick % HASH_EVERY_TICKS !== 0) return;
  // Sólo de un momento que ya ha pasado y hace poco. Quien se inventara ticks
  // del futuro iría llenando la tabla de abajo sin que nada la vaciara.
  const last = room.turn * TURN_TICKS;
  if (tick <= 0 || tick > last || tick < last - HASH_EVERY_TICKS * 40) return;
  let byTick = room.hashes.get(tick);
  if (!byTick) {
    byTick = new Map();
    room.hashes.set(tick, byTick);
  }
  if (byTick.has(member.slot)) return;
  byTick.set(member.slot, hash >>> 0);
  const expected = room.members.filter((m) => !m.gone).length;
  if (byTick.size >= expected) {
    const groups = new Map<number, number[]>();
    for (const [slot, h] of byTick) groups.set(h, [...(groups.get(h) ?? []), slot]);
    room.hashes.delete(tick);
    if (groups.size > 1) startResync(room, tick, byTick, groups);
    // Everyone agrees: tell the clients, so each one can mark its own snapshot
    // of this tick as trustworthy ground to fall back to.
    else if (tick % SNAPSHOT_EVERY_TICKS === 0) broadcast(room, { t: 'agreed', tick });
  }
  // A player who was away never reports some ticks; do not keep them forever.
  for (const t of room.hashes.keys()) if (t < tick - HASH_EVERY_TICKS * 40) room.hashes.delete(t);
}

/**
 * Puts the machines that disagree back on the majority's timeline.
 *
 * Commands are the only input to the simulation and the server keeps every
 * turn, so replaying the match from turn 0 recomputes the canonical state —
 * which is what a resyncing client does, the same way a reloaded page rejoins.
 * The clock stops for everyone meanwhile (the odd ones out count as loading).
 *
 * The majority is the state to keep; a tie goes to the group holding the
 * lowest slot, so the choice never depends on message order.
 */
function startResync(room: Room, tick: number, byTick: Map<number, number>, groups: Map<number, number[]>): void {
  const report = [...byTick.entries()].map(([s, h]) => `${s}:${h}`).join(' ');
  let best: number[] = [];
  for (const slots of groups.values()) {
    const sorted = [...slots].sort((a, b) => a - b);
    if (sorted.length > best.length || (sorted.length === best.length && (best[0] ?? Infinity) > sorted[0]!)) {
      best = sorted;
    }
  }
  const odd = room.members.filter((m) => !m.gone && !best.includes(m.slot));
  room.resyncs++;
  log(`room ${room.code} DESYNC at tick ${tick}: ${report} — resync ${room.resyncs} for slot(s) ${odd.map((m) => m.slot).join(',')}`);

  // A match that keeps diverging is diverging for a reason a replay cannot
  // fix; say so once rather than reloading everyone forever.
  if (room.resyncs > MAX_RESYNCS) {
    room.desynced = true;
    broadcast(room, { t: 'desync', tick });
    return;
  }

  room.hashes.clear();
  room.resyncing = true;
  for (const m of odd) {
    m.loaded = false;
    m.loadingSince = Date.now();
  }
  broadcast(room, { t: 'resync', tick, slots: odd.map((m) => m.slot), attempt: room.resyncs });
  updateClock(room);
}

// ── Messages ─────────────────────────────────────────────────────────────────

function resume(client: Client, msg: Extract<ClientMessage, { t: 'resume' }>): void {
  const fail = (message: string): void => {
    send(client, { t: 'error', message });
    client.ws.close();
  };
  if (msg.version !== PROTOCOL_VERSION) return fail('Versión del juego distinta a la del servidor. Recarga la página.');
  const room = rooms.get(String(msg.code ?? '').toUpperCase());
  const member = room?.members.find((m) => sameToken(m.token, msg.token));
  if (!room || !member || member.gone) return fail('La partida ya no está disponible');
  const have = Number.isInteger(msg.haveTurn) ? Math.max(0, Math.min(msg.haveTurn, room.turn)) : 0;

  // Takes over the seat. If the old socket is somehow still open (a second
  // tab), it is closed: one seat, one connection.
  const old = member.client;
  if (old !== client && old.ws.readyState === WebSocket.OPEN) {
    old.room = null;
    old.ws.close();
  }
  client.name = old.name;
  client.greeted = true;
  client.room = room;
  member.client = client;
  member.connected = true;
  member.loaded = false;
  member.disconnectedAt = null;
  member.loadingSince = Date.now();

  send(client, { t: 'welcome', id: client.id });
  // A client with nothing (a reloaded page) must rebuild the match first.
  if (have === 0) send(client, startMessage(room, member));
  send(client, { t: 'history', turns: room.history.filter((r) => r.n > have), last: room.turn });
  log(`room ${room.code}: ${client.name} resumed from turn ${have} of ${room.turn}`);
  updateClock(room);
}

function handle(client: Client, msg: ClientMessage): void {
  if (msg.t === 'resume') {
    if (!client.greeted) resume(client, msg);
    return;
  }
  if (!client.greeted && msg.t !== 'hello') return;
  const room = client.room;
  const member = room?.members.find((m) => m.client === client);

  switch (msg.t) {
    case 'hello': {
      if (client.greeted) return;
      if (msg.version !== PROTOCOL_VERSION) {
        send(client, { t: 'error', message: 'Versión del juego distinta a la del servidor. Recarga la página.' });
        client.ws.close();
        return;
      }
      client.name = cleanName(msg.name);
      client.greeted = true;
      send(client, { t: 'welcome', id: client.id });
      return;
    }
    case 'list':
      send(client, { t: 'rooms', rooms: summaries() });
      return;
    case 'create': {
      // `hasOwn` y no `in`: "constructor" también está «dentro», y una sala de
      // ese modo no tiene número de plazas.
      const mode: RoomMode = Object.hasOwn(ROOM_CAPACITY, String(msg.mode)) ? msg.mode : '1v1';
      leaveRoom(client);
      const created = newRoom(mode, client.id);
      rooms.set(created.code, created);
      joinRoom(client, created);
      return;
    }
    case 'join': {
      const target = rooms.get(String(msg.code ?? '').trim().toUpperCase());
      if (!target) return send(client, { t: 'error', message: 'No existe ninguna sala con ese código' });
      joinRoom(client, target);
      return;
    }
    case 'leave':
      leaveRoom(client);
      return;
    case 'pick': {
      if (!room || !member || room.started) return;
      if (!HERO_KEYS.includes(msg.hero)) return;
      member.hero = msg.hero;
      member.skin = isSkin(msg.skin) ? msg.skin : '';
      publishRoom(room);
      return;
    }
    case 'team': {
      if (!room || !member || room.started) return;
      const team = msg.team === 1 ? 1 : 0;
      if (member.team === team) return;
      // Sides stay even: a 2v2 with three on one side is not a 2v2.
      if (room.members.filter((m) => m.team === team).length >= ROOM_CAPACITY[room.mode] / 2) {
        return send(client, { t: 'error', message: 'Ese equipo está completo' });
      }
      member.team = team;
      // Changing sides is a decision worth confirming again.
      member.ready = false;
      publishRoom(room);
      return;
    }
    case 'ready': {
      if (!room || !member || room.started) return;
      member.ready = msg.ready === true && member.hero !== null;
      publishRoom(room);
      maybeStart(room);
      return;
    }
    case 'pause': {
      if (!room || !member || !room.started || member.gone) return;
      if (msg.paused === true) {
        if (member.pausedAt !== null) return;
        // Pausing while the match is already stopped for a disconnect would
        // spend a pause on time the player is not losing anyway.
        if (waitingOn(room, Date.now()).length > 0) {
          return send(client, { t: 'error', message: 'La partida ya está detenida' });
        }
        if (member.pauses <= 0) return send(client, { t: 'error', message: 'No te quedan pausas' });
        member.pauses--;
        member.pausedAt = Date.now();
        log(`room ${room.code}: ${member.client.name} paused (${member.pauses} left)`);
      } else {
        // Only the player who paused can start the match again — until the
        // pause runs out on its own.
        if (member.pausedAt === null) return;
        member.pausedAt = null;
      }
      broadcast(room, { t: 'paused', slot: member.slot, name: member.client.name, paused: member.pausedAt !== null });
      updateClock(room);
      return;
    }
    case 'loaded': {
      if (!room || !member || !room.started || member.loaded) return;
      member.loaded = true;
      member.loadingSince = null;
      // Once everyone is caught up the checksums mean something again.
      if (room.members.every((m) => m.gone || m.loaded)) room.resyncing = false;
      updateClock(room);
      return;
    }
    case 'cmd': {
      if (!room || !member || !room.started || !member.connected || member.gone) return;
      if (++member.sentThisTurn > MAX_COMMANDS_PER_TURN) return;
      // Rebuilt, not passed along: what reaches the others and stays in the
      // history is a command of the game and nothing else, whatever arrived.
      // Every client runs the same filter again, and the slot is this
      // member's: nobody gets to act for anyone but themselves.
      const cmd = sanitizeCommand(msg.cmd);
      if (!cmd || ++member.sent > MAX_COMMANDS_PER_MATCH) return;
      room.pending.push({ slot: member.slot, cmd });
      return;
    }
    case 'hash':
      if (room && member && room.started && Number.isInteger(msg.tick) && Number.isInteger(msg.hash)) {
        recordHash(room, member, msg.tick, msg.hash);
      }
      return;
    case 'ping':
      if (Number.isFinite(msg.at)) send(client, { t: 'pong', at: msg.at });
      return;
  }
}

// ── Wiring ───────────────────────────────────────────────────────────────────

function log(text: string): void {
  console.log(`[${new Date().toISOString().slice(11, 19)}] ${text}`);
}

const web = creaWeb(process.env.STATIC_DIR ?? 'dist');
const http = createServer((req, res) => {
  web(req, res).catch((error: unknown) => {
    log(`petición fallida: ${(error as Error).message}`);
    res.destroy();
  });
});
// Quien abre una conexión y va soltando letras una a una no la tiene para siempre.
http.headersTimeout = 15_000;
http.requestTimeout = 30_000;

/**
 * De dónde viene una conexión. Detrás de un alojamiento, todas llegan desde su
 * propia red privada y la dirección de verdad la apunta él en una cabecera. Esa
 * cabecera sólo se cree cuando la conexión viene de ahí: a quien se conecta
 * directamente le bastaría con escribirse una distinta cada vez.
 */
function fromOf(req: IncomingMessage): string {
  const bare = (ip: string): string => ip.trim().replace(/^::ffff:/, '');
  const inside = (ip: string): boolean =>
    /^(10\.|127\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.|::1$|f[cd]|fe80)/i.test(ip);
  const direct = bare(req.socket.remoteAddress ?? '');
  if (!inside(direct)) return direct;
  const chain = String(req.headers['x-forwarded-for'] ?? '').split(',').map(bare).filter(Boolean);
  // De derecha a izquierda: lo de la derecha lo ha escrito el alojamiento, lo
  // de la izquierda puede venir escrito de casa.
  return chain.reverse().find((ip) => !inside(ip)) ?? direct;
}

/** Cuántas conexiones abiertas tiene cada dirección. */
const openFrom = new Map<string, number>();

/**
 * Si se deja entrar a una conexión. Una página de otra web puede abrir
 * conexiones desde el navegador de quien la visite; el navegador dice de qué
 * página salen, y sólo valen las nuestras. Lo que no es un navegador no lo dice
 * y pasa: los límites de abajo son también para eso.
 */
function admits(req: IncomingMessage): 200 | 403 | 429 | 503 {
  const origin = req.headers.origin;
  if (origin !== undefined && !ALLOWED_ORIGINS.includes(origin)) {
    let host = '';
    try {
      host = new URL(origin).host;
    } catch {
      return 403;
    }
    if (host !== req.headers.host) return 403;
  }
  if (MAX_CLIENTS > 0 && clients.size >= MAX_CLIENTS) return 503;
  if (MAX_PER_IP > 0 && (openFrom.get(fromOf(req)) ?? 0) >= MAX_PER_IP) return 429;
  return 200;
}

const wss = new WebSocketServer({
  server: http,
  path: '/ws',
  maxPayload: MAX_MESSAGE,
  // Un navegador no manda pings, y contestarlos sin freno es una manera
  // conocida de llenarle la memoria a un servidor.
  autoPong: false,
  verifyClient: ({ req }: { req: IncomingMessage }, done: (ok: boolean, code?: number) => void) => {
    const code = admits(req);
    done(code === 200, code);
  },
});

wss.on('connection', (ws, req) => {
  const from = fromOf(req);
  const client: Client = {
    id: `p${nextClientId++}`,
    ws,
    name: 'Jugador',
    greeted: false,
    room: null,
    alive: true,
    from,
    budget: MESSAGE_BURST,
    budgetAt: performance.now(),
  };
  clients.set(client.id, client);
  openFrom.set(from, (openFrom.get(from) ?? 0) + 1);
  const greeting = setTimeout(() => {
    if (!client.greeted) ws.terminate();
  }, GREET_MS);

  // Un mensaje demasiado grande o una trama mal hecha llegan por aquí. Sin
  // nadie escuchando, Node lo trata como un fallo del programa y lo cierra: con
  // tres mil letras cualquiera acababa con las partidas de todos.
  ws.on('error', () => ws.terminate());
  ws.on('pong', () => (client.alive = true));
  ws.on('message', (data) => {
    if (!allowed(client)) return ws.terminate();
    let msg: ClientMessage;
    try {
      msg = JSON.parse(String(data)) as ClientMessage;
    } catch {
      return;
    }
    if (!msg || typeof msg !== 'object' || typeof msg.t !== 'string') return;
    try {
      handle(client, msg);
    } catch (error) {
      // Un mensaje que rompe algo aquí es cosa de quien lo manda, no de los demás.
      log(`mensaje "${msg.t.slice(0, 12).replace(/\W/g, '')}" fallido: ${(error as Error).message}`);
      ws.terminate();
    }
  });
  ws.on('close', () => {
    clearTimeout(greeting);
    dropClient(client);
    clients.delete(client.id);
    const left = (openFrom.get(from) ?? 1) - 1;
    if (left > 0) openFrom.set(from, left);
    else openFrom.delete(from);
  });
});

// Dead connections (a closed laptop lid, a pulled cable) never send `close`;
// ping them out so the disconnect is noticed within seconds, not minutes.
setInterval(() => {
  for (const client of clients.values()) {
    if (!client.alive) {
      client.ws.terminate();
      continue;
    }
    client.alive = false;
    client.ws.ping();
  }
}, 5000);

http.listen(PORT, () => {
  log(`servidor de partidas en http://localhost:${PORT} (ws: /ws, turno ${TURN_MS} ms = ${TURN_TICKS} ticks, gracia ${GRACE_MS / 1000} s)`);
});
