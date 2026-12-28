/**
 * Órdenes escritas a mano por un tramposo.
 *
 * En una partida en línea cada ordenador ejecuta las órdenes de todos, así que
 * la única defensa contra quien se escribe las suyas es que el juego las
 * rechace. Aquí se le manda a una partida de verdad todo lo que se le ocurriría
 * a alguien con la consola abierta, y se mira que ni gane nada, ni rompa los
 * números, ni deje la partida colgada para los demás.
 *
 * Lo corre `tests/trampas.test.js`.
 */

import { readFileSync } from 'node:fs';
import { sanitizeCommand } from '@/gameplay';
import { abrePartida } from './motor';

const fallos: string[] = [];
const overlay = JSON.parse(readFileSync(process.argv[2]!, 'utf8')) as never;

const RAROS = ['constructor', 'toString', '__proto__', 'hasOwnProperty', 'valueOf', '', 'x'.repeat(5000), null, 7, {}, []];
const LEJOS = [1e300, -1e300, 1e9, Number.MAX_VALUE, 1e-300];
const IDS = [-1, 0, 1, 2, 3, 4, 5, 1e15, -1e15, 2 ** 53];

const trampas: unknown[] = [null, 7, 'move', [], {}, { kind: 'constructor' }, { kind: '__proto__' }];
for (const id of RAROS) {
  trampas.push({ kind: 'invoke', id }, { kind: 'attribute', attribute: id }, { kind: 'draftPick', cardId: id });
  for (const kind of ['buy', 'use', 'sell', 'drop']) trampas.push({ kind, itemId: id });
  trampas.push({ kind: 'giveItem', toId: 1, itemId: id });
}
for (const n of LEJOS) {
  for (const pos of [{ x: n, z: n }, { x: n, z: 0 }, { x: 0, z: n }]) {
    trampas.push({ kind: 'move', pos }, { kind: 'attackMove', pos }, { kind: 'summon', pos });
    trampas.push({ kind: 'herd', ids: IDS, order: 'move', pos });
    for (let index = 0; index < 4; index++) trampas.push({ kind: 'cast', index, target: { kind: 'point', pos } });
  }
}
for (const id of IDS) {
  trampas.push({ kind: 'attack', targetId: id }, { kind: 'pickUp', dropId: id }, { kind: 'herd', ids: [id], order: 'attack', targetId: id });
  for (const amount of [-1e9, 1e300, 0.5, '1e9', null]) trampas.push({ kind: 'giveGold', toId: id, amount });
  for (let index = -1; index < 6; index++) trampas.push({ kind: 'cast', index, target: { kind: 'unit', id } });
}
for (const texto of ['NaN', 'Infinity', '1', null, {}]) {
  trampas.push({ kind: 'move', pos: { x: texto, z: 0 } }, { kind: 'summon', pos: { x: 0, z: texto } });
}

const p = await abrePartida('vesper', 20260812, overlay);
const h = p.hero;
const match = p.engine.ctx.match;
// Lejos de las tiendas, para que comprar sea siempre una trampa.
const limpio = (que: string): void => {
  for (const [k, v] of Object.entries({ oro: h.gold, influencia: h.influence, vida: h.health, mana: h.mana, x: h.pos.x, z: h.pos.z })) {
    if (!Number.isFinite(v)) fallos.push(`${que}: ${k} = ${v}`);
  }
  for (const u of match.units.values()) {
    if (!Number.isFinite(u.pos.x) || Math.abs(u.pos.x) > 200 || Math.abs(u.pos.z) > 200) {
      fallos.push(`${que}: un cuerpo en ${u.pos.x}, ${u.pos.z}`);
    }
  }
};
const corre = (tics: number): void => {
  p.engine.setStepLimit(p.engine.tick + tics);
  p.engine.drainToLimit(tics);
};

corre(30);
let oro = h.gold;
for (const t of trampas) {
  const que = JSON.stringify(t)?.slice(0, 90) ?? String(t);
  // Tal como llega por la red: lo que no cabe en un JSON no puede venir.
  const cmd = sanitizeCommand(JSON.parse(JSON.stringify(t)));
  if (!cmd) continue;
  // Con dinero de sobra para convocar: lo que se prueba es adónde.
  if (cmd.kind === 'summon') h.influence = 1000;
  const t0 = performance.now();
  p.manda(cmd);
  corre(4);
  const ms = performance.now() - t0;
  if (ms > 1500) fallos.push(`${que}: ${Math.round(ms)} ms para cuatro tics`);
  if (h.gold > oro + 50) fallos.push(`${que}: el oro pasa de ${oro} a ${h.gold}`);
  limpio(que);
  if (fallos.length > 8) break;
  oro = h.gold;
}
console.log(JSON.stringify({ fallos, probadas: trampas.length }));
