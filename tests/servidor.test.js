/**
 * El servidor de partidas, atacado.
 *
 * Está abierto a internet: lo que le llega no lo ha escrito el juego, lo ha
 * escrito cualquiera. Cada prueba de aquí le hace algo que un desconocido puede
 * hacer con dos líneas, y comprueba dos cosas: que no consigue lo que busca y
 * que el servidor sigue en pie para los demás.
 *
 * Arranca su propio servidor en un puerto libre, con una web de mentira de tres
 * ficheros, así que no necesita ni `dist/` ni nada encendido.
 */

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { connect } from 'node:net';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocket } from 'ws';
import { PROTOCOL_VERSION } from '../src/net/protocol.ts';

const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let web = '';
let puerto = 0;
let hijo;
let salida = '';
let muerto = null;

const espera = (ms) => new Promise((r) => setTimeout(r, ms));
const libre = () =>
  new Promise((ok) => {
    const s = createServer().listen(0, '127.0.0.1', () => {
      const p = s.address().port;
      s.close(() => ok(p));
    });
  });

before(async () => {
  web = mkdtempSync(path.join(tmpdir(), 'nucleo-'));
  mkdirSync(path.join(web, 'dist', 'play'), { recursive: true });
  mkdirSync(path.join(web, 'dist', 'assets'));
  writeFileSync(path.join(web, 'secreto.txt'), 'FUERA DE LA CARPETA');
  writeFileSync(path.join(web, 'dist', 'index.html'), '<!doctype html><title>portada</title>');
  writeFileSync(path.join(web, 'dist', 'play', 'index.html'), '<!doctype html><title>juego</title>');
  writeFileSync(path.join(web, 'dist', 'assets', 'game-abc.js'), 'export const x = 1;\n'.repeat(400));
  writeFileSync(path.join(web, 'dist', 'video.webm'), Buffer.alloc(1000, 7));
  puerto = await libre();
  hijo = spawn(process.execPath, ['server/index.ts'], {
    cwd: RAIZ,
    env: { ...process.env, PORT: String(puerto), STATIC_DIR: path.join(web, 'dist'), GREET_SECONDS: '1', MAX_PER_IP: '40' },
  });
  hijo.stdout.on('data', (d) => (salida += d));
  hijo.stderr.on('data', (d) => (salida += d));
  hijo.on('exit', (c) => (muerto = c));
  for (let i = 0; i < 100 && !salida.includes('servidor de partidas'); i++) await espera(50);
  assert.match(salida, /servidor de partidas/, `no arranca: ${salida}`);
});

after(() => {
  hijo?.kill();
  rmSync(web, { recursive: true, force: true });
});

const url = (r) => `http://127.0.0.1:${puerto}${r}`;
const enPie = async (que) => {
  await espera(60);
  assert.equal(muerto, null, `el servidor se ha caído con ${que}:\n${salida.slice(-900)}`);
  assert.equal(await (await fetch(url('/health'))).text(), 'ok');
};

/** Una petición escrita a mano: `fetch` arregla las direcciones raras antes de mandarlas. */
const cruda = (linea) =>
  new Promise((ok, mal) => {
    let txt = '';
    const s = connect(puerto, '127.0.0.1', () => s.write(`${linea}\r\nHost: 127.0.0.1:${puerto}\r\nConnection: close\r\n\r\n`));
    s.on('data', (d) => (txt += d));
    s.on('close', () => ok(txt));
    s.on('error', mal);
    s.setTimeout(3000, () => s.destroy());
  });

/** Un jugador de red: guarda lo que recibe y sabe esperar a un mensaje. */
async function jugador(nombre, opciones = {}) {
  const ws = new WebSocket(`ws://127.0.0.1:${puerto}/ws`, opciones);
  const j = { ws, recibe: [], cerrado: null };
  ws.on('message', (d) => j.recibe.push(JSON.parse(String(d))));
  ws.on('close', (c) => (j.cerrado = c));
  ws.on('error', (e) => (j.error = e));
  j.manda = (m) => ws.send(JSON.stringify(m));
  j.hasta = async (cual, ms = 2000) => {
    for (const t = Date.now(); Date.now() - t < ms; await espera(10)) {
      const m = j.recibe.find(typeof cual === 'string' ? (x) => x.t === cual : cual);
      if (m) return m;
    }
    throw new Error(`no llega ${cual}; ha llegado ${JSON.stringify(j.recibe).slice(0, 400)}`);
  };
  await new Promise((ok) => {
    ws.on('open', ok);
    ws.on('close', ok);
    ws.on('error', ok);
  });
  if (nombre !== null && ws.readyState === WebSocket.OPEN) {
    j.manda({ t: 'hello', name: nombre, version: PROTOCOL_VERSION });
    await j.hasta('welcome');
  }
  return j;
}

/** Una sala llena con la partida empezada y el reloj en marcha. */
async function partida(mode, cuantos) {
  const todos = [];
  for (let i = 0; i < cuantos; i++) todos.push(await jugador(`Persona ${i}`));
  const [a, ...resto] = todos;
  a.manda({ t: 'create', mode });
  const sala = await a.hasta((m) => m.t === 'room' && m.room);
  for (const j of resto) {
    j.manda({ t: 'join', code: sala.room.code });
    await j.hasta((m) => m.t === 'room' && m.room);
  }
  for (const j of todos) {
    j.manda({ t: 'pick', hero: 'talon' });
    j.manda({ t: 'ready', ready: true });
  }
  for (const j of todos) await j.hasta('start');
  for (const j of todos) j.manda({ t: 'loaded' });
  await a.hasta('turn');
  return { todos, cierra: () => todos.forEach((j) => j.ws.close()) };
}

/** Dos jugadores con la partida empezada. */
async function duelo() {
  const {
    todos: [a, b],
    cierra,
  } = await partida('1v1', 2);
  return { a, b, cierra };
}

test('una dirección mal escrita no tumba el servidor', async () => {
  for (const linea of ['GET /%E0%A4%A HTTP/1.1', 'GET /%', 'GET // HTTP/1.1', 'GET http://[ HTTP/1.1', 'GET /%00 HTTP/1.1']) {
    await cruda(linea.includes('HTTP') ? linea : `${linea} HTTP/1.1`);
    await enPie(linea);
  }
});

test('nadie lee ficheros de fuera de la carpeta publicada', async () => {
  for (const r of ['/../secreto.txt', '/..%2fsecreto.txt', '/%2e%2e/secreto.txt', '/..%5csecreto.txt', '/assets/..%2f..%2fsecreto.txt']) {
    assert.doesNotMatch(await cruda(`GET ${r} HTTP/1.1`), /FUERA DE LA CARPETA/, r);
  }
  await enPie('salirse de la carpeta');
});

test('las páginas salen con sus cabeceras de protección', async () => {
  for (const r of ['/', '/play/']) {
    const res = await fetch(url(r));
    const csp = res.headers.get('content-security-policy') ?? '';
    assert.match(csp, /default-src 'self'/);
    assert.match(csp, /frame-ancestors 'none'/);
    assert.doesNotMatch(/script-src[^;]*/.exec(csp)?.[0] ?? 'sin script-src unsafe-inline', /'unsafe-inline'|'unsafe-eval'|\*/);
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    assert.ok(res.headers.get('referrer-policy'));
  }
});

test('sólo se puede leer: escribir está prohibido', async () => {
  assert.equal((await fetch(url('/'), { method: 'POST', body: 'x' })).status, 405);
  assert.equal((await fetch(url('/'), { method: 'DELETE' })).status, 405);
  assert.equal((await fetch(url('/'), { method: 'HEAD' })).status, 200);
});

test('lo que no cambia no se baja dos veces, y el vídeo se puede pedir a trozos', async () => {
  const js = await fetch(url('/assets/game-abc.js'));
  assert.match(js.headers.get('cache-control'), /immutable/);
  assert.match(js.headers.get('content-type'), /javascript/);
  assert.equal((await js.text()).length, 8000);

  const html = await fetch(url('/play/'));
  const marca = html.headers.get('etag');
  assert.ok(marca);
  assert.equal((await fetch(url('/play/'), { headers: { 'if-none-match': marca } })).status, 304);

  const trozo = await fetch(url('/video.webm'), { headers: { range: 'bytes=10-19' } });
  assert.equal(trozo.status, 206);
  assert.equal(trozo.headers.get('content-type'), 'video/webm');
  assert.equal(trozo.headers.get('content-range'), 'bytes 10-19/1000');
  assert.equal((await trozo.arrayBuffer()).byteLength, 10);
  assert.equal((await fetch(url('/video.webm'), { headers: { range: 'bytes=5000-' } })).status, 416);
});

test('un mensaje enorme cierra a quien lo manda y a nadie más', async () => {
  const j = await jugador('Gordo');
  j.ws.send('x'.repeat(5000));
  await espera(150);
  assert.notEqual(j.cerrado, null);
  await enPie('un mensaje de cinco mil letras');
});

test('basura en vez de mensajes no tumba nada', async () => {
  const j = await jugador('Basura');
  for (const m of ['', 'null', '[]', '7', '{"t":7}', '{"t":"nada"}', '{"t":"join"}', '{"t":"pick","hero":{}}', '{"t":"resume"}', '{"t":"cmd"}']) {
    j.ws.send(m);
  }
  // Una trama con los bits reservados puestos: ni siquiera es del protocolo.
  j.ws._socket.write(Buffer.from([0xff, 0xff, 0xff, 0xff]));
  await enPie('basura');
  j.ws.terminate();
});

test('un modo de partida inventado no abre una sala sin límite', async () => {
  const j = await jugador('Raro');
  for (const mode of ['constructor', 'toString', '__proto__', 'hasOwnProperty', null, 9]) {
    j.recibe.length = 0;
    j.manda({ t: 'create', mode });
    const { room } = await j.hasta((m) => m.t === 'room' && m.room);
    assert.equal(room.mode, '1v1', String(mode));
  }
  j.ws.close();
});

test('el nombre llega limpio: sin etiquetas, sin saltos de línea y corto', async () => {
  const j = await jugador('<svg onload=alert()>\n[00:00:00] mentira\u202e');
  j.manda({ t: 'create', mode: '1v1' });
  const { room } = await j.hasta((m) => m.t === 'room' && m.room);
  assert.doesNotMatch(room.players[0].name, /[<>\n\u202e]/);
  assert.ok(room.players[0].name.length <= 20);
  j.ws.close();
});

test('quien inunda de mensajes se queda fuera', async () => {
  const j = await jugador('Inunda');
  for (let i = 0; i < 4000 && j.ws.readyState === WebSocket.OPEN; i++) j.manda({ t: 'list' });
  await espera(300);
  assert.notEqual(j.cerrado, null);
  assert.ok(j.recibe.length < 400, `le ha contestado ${j.recibe.length} veces`);
  await enPie('cuatro mil mensajes');
});

test('quien se conecta y no dice nada no ocupa sitio', async () => {
  const j = await jugador(null);
  await espera(2200);
  assert.notEqual(j.cerrado, null);
});

test('otra web no puede usar a sus visitantes contra este servidor', async () => {
  const ajena = await jugador(null, { origin: 'https://otra-web.example' });
  assert.notEqual(ajena.ws.readyState, WebSocket.OPEN);
  const propia = await jugador('Propia', { origin: `http://127.0.0.1:${puerto}` });
  assert.equal(propia.ws.readyState, WebSocket.OPEN);
  propia.ws.close();
});

test('una sola dirección no acapara el servidor', async () => {
  const muchos = await Promise.all(Array.from({ length: 60 }, () => jugador(null)));
  const dentro = muchos.filter((j) => j.ws.readyState === WebSocket.OPEN).length;
  assert.ok(dentro <= 40, `han entrado ${dentro}`);
  for (const j of muchos) j.ws.terminate();
  await espera(200);
  await enPie('sesenta conexiones de golpe');
});

test('al rival sólo le llegan órdenes de verdad, y cada uno manda en lo suyo', async () => {
  const { a, b, cierra } = await duelo();
  a.manda({ t: 'cmd', cmd: { kind: 'move', pos: { x: 1e300, z: -2 }, relleno: 'z'.repeat(1500) } });
  a.manda({ t: 'cmd', cmd: { kind: 'inventada', x: 1 } });
  a.manda({ t: 'cmd', slot: 1, cmd: { kind: 'stop' } });
  await b.hasta((m) => m.t === 'turn' && m.cmds.some((c) => c.cmd.kind === 'stop'));
  const cmds = b.recibe.filter((m) => m.t === 'turn').flatMap((m) => m.cmds);
  assert.deepEqual(cmds.map((c) => c.cmd.kind), ['move', 'stop']);
  assert.equal(cmds.every((c) => c.slot === 0), true);
  assert.equal('relleno' in cmds[0].cmd, false);
  assert.ok(Math.abs(cmds[0].cmd.pos.x) < 1000, `x = ${cmds[0].cmd.pos.x}`);
  cierra();
});

test('comprobaciones falsas de momentos que no existen no se guardan', async () => {
  const { a, b, cierra } = await duelo();
  for (const tick of [30 * 1e9, 30 * 1e8, -30, 0]) {
    a.manda({ t: 'hash', tick, hash: 1 });
    b.manda({ t: 'hash', tick, hash: 2 });
  }
  await espera(300);
  assert.equal(a.recibe.some((m) => m.t === 'resync' || m.t === 'desync'), false);
  cierra();
  await enPie('comprobaciones falsas');
});

test('un asiento ajeno no se roba sin su clave', async () => {
  const { a, b, cierra } = await duelo();
  const { code } = a.recibe.find((m) => m.t === 'start');
  for (const token of ['', undefined, null, 0, 'f'.repeat(36), { length: 36 }]) {
    const ladron = await jugador(null);
    ladron.manda({ t: 'resume', code, token, haveTurn: 0, version: PROTOCOL_VERSION });
    await ladron.hasta('error');
    assert.equal(ladron.recibe.some((m) => m.t === 'start'), false);
    ladron.ws.terminate();
  }
  assert.equal(a.cerrado, null);
  assert.equal(b.cerrado, null);
  cierra();
});

test('que se vaya uno no les quita la partida a los demás', async () => {
  const { todos, cierra } = await partida('2v2', 4);
  const turnos = (j) => j.recibe.filter((m) => m.t === 'turn').length;
  const equipoDe = (j) => {
    const s = j.recibe.find((m) => m.t === 'start');
    return s.players.find((p) => p.slot === s.yourSlot).team;
  };
  // Se va uno y a su equipo le queda otro: el reloj sigue.
  todos[3].manda({ t: 'leave' });
  await todos[0].hasta('left');
  await espera(3600);
  let antes = turnos(todos[0]);
  await espera(500);
  assert.ok(turnos(todos[0]) > antes, 'la partida se ha parado al irse uno de cuatro');
  // Se va también su compañero: ya no hay contra quién, y se acaba.
  const mate = todos.slice(0, 3).find((j) => equipoDe(j) === equipoDe(todos[3]));
  const queda = todos.slice(0, 3).find((j) => j !== mate);
  mate.manda({ t: 'leave' });
  await espera(3800);
  antes = turnos(queda);
  await espera(500);
  assert.equal(turnos(queda), antes, 'sigue corriendo una partida que ya ha terminado');
  cierra();
});

test('los colores de un jugador llegan a los demás, y sólo si son colores', async () => {
  const a = await jugador('Ana');
  const b = await jugador('Blas');
  a.manda({ t: 'create', mode: '1v1' });
  const sala = await a.hasta((m) => m.t === 'room' && m.room);
  b.manda({ t: 'join', code: sala.room.code });
  await b.hasta((m) => m.t === 'room' && m.room);
  await espera(50);
  const visto = async (skin) => {
    a.recibe.length = 0;
    b.manda({ t: 'pick', hero: 'talon', skin });
    const { room } = await a.hasta((m) => m.t === 'room' && m.room);
    return room.players.find((p) => p.name === 'Blas').skin;
  };
  assert.equal(await visto('b3202a.-.6fb4ff'), 'b3202a.-.6fb4ff');
  for (const malo of ['<img src=x onerror=alert(1)>', 'red', 'b3202a;x', { a: 1 }, ['b3202a'], 'b3202a.'.repeat(60), undefined]) {
    assert.equal(await visto(malo), '', String(JSON.stringify(malo)).slice(0, 40));
  }
  a.ws.close();
  b.ws.close();
  await enPie('colores inventados');
});
