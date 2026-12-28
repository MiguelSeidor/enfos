/**
 * Una orden de ir a un sitio tiene que llevar hasta él, andando de verdad.
 *
 * `salidas.ts` mira que haya ruta; esto la recorre paso a paso con el mismo
 * código que mueve al héroe. No es lo mismo: desde 22 de 3.912 sitios la ruta
 * era buena y el héroe se quedaba contra un escalón por atajar una esquina, se
 * paraba solo a los dos segundos y la orden se perdía. Uno estaba al lado del
 * puesto de abajo y dos junto a la fuente. Lo corre `tests/rutas.test.js`.
 *
 *   node andar.mjs public/map/overlay.json [metros entre salidas] [parte/partes]
 */

import { readFileSync } from 'node:fs';
import { heroOrders } from '@/gameplay/movement';
import type { UnitState, Vec2 } from '@/core/contracts';
import { MAP_HALF } from '@/world/layout';
import { Distancias, Rejilla } from './distancias';
import { abrePartida } from './motor';

const TIENDA: Vec2 = { x: -36, z: 34.5 };
const PUESTO: Vec2 = { x: -48, z: 74 };
const CRUCE: Vec2 = { x: -48, z: -29 };

/** Donde se quedaba. Se prueban siempre, por si alguien vuelve a romperlo. */
const SABIDOS: [Vec2, Vec2][] = [
  [{ x: -61.2, z: 78.2 }, TIENDA],
  [{ x: -60.8, z: 77.8 }, TIENDA],
  [{ x: -63, z: 21 }, PUESTO],
  [{ x: -47, z: 21 }, PUESTO],
  [{ x: -31, z: -41 }, PUESTO],
  [{ x: -9, z: -25 }, PUESTO],
  [{ x: -8.426, z: 67.31 }, TIENDA],
  [{ x: -23.996, z: -40.0108 }, CRUCE],
  [{ x: -12.785, z: -49.067 }, CRUCE],
  [{ x: -32.566, z: -33.15 }, PUESTO],
];

const paso = Number(process.argv[3] ?? 6);
const [parte, partes] = (process.argv[4] ?? '0/1').split('/').map(Number) as [number, number];
const p = await abrePartida('oracle', 3, JSON.parse(readFileSync(process.argv[2]!, 'utf8')) as never);
const mov = (
  p.g.modules as unknown as { paths?: unknown; routes: Map<number, unknown>; stepHero(h: UnitState, s: number): void }[]
).find((m) => m.paths)!;
const rejilla = new Rejilla(p.terrain, 0.7);
const mapas = new Map([TIENDA, PUESTO, CRUCE].map((m) => [m, new Distancias(rejilla, m)]));
const h = p.hero as unknown as UnitState;
p.engine.stepHeadless(2);

let probados = 0;
const malos: { de: Vec2; a: Vec2; en: Vec2; falta: number; parado: number }[] = [];
const anda = (de: Vec2, a: Vec2): void => {
  const largo = mapas.get(a)!.desde(de);
  probados++;
  h.pos.x = de.x;
  h.pos.z = de.z;
  mov.routes.delete(h.id);
  heroOrders.set(h.id, { kind: 'move', pos: { ...a } });
  const tope = ((largo === Infinity ? 120 : largo) / h.stats.moveSpeed) * 2 + 15;
  let quieto = 0;
  let parado = 0;
  let en: Vec2 = { ...de };
  for (let t = 0; t < tope && heroOrders.has(h.id); t += 1 / 30) {
    const x = h.pos.x;
    const z = h.pos.z;
    mov.stepHero(h, 1 / 30);
    quieto = Math.hypot(h.pos.x - x, h.pos.z - z) < 0.02 ? quieto + 1 / 30 : 0;
    if (quieto > parado) {
      parado = quieto;
      en = { x: h.pos.x, z: h.pos.z };
    }
  }
  const falta = Math.hypot(h.pos.x - a.x, h.pos.z - a.z);
  if (falta > 2 || parado > 1.2) malos.push({ de, a, en, falta, parado });
};

if (parte === 0) for (const [de, a] of SABIDOS) anda(de, a);
let fila = 0;
for (let z = -MAP_HALF + 1; z < MAP_HALF; z += paso) {
  if (fila++ % partes !== parte) continue;
  for (let x = -MAP_HALF + 1; x <= 0; x += paso) {
    // Nadie se para en números redondos.
    const de = { x: x + 0.37 * ((x * 7 + z * 13) % 2), z: z + 0.41 * ((x * 3 + z * 5) % 2) };
    if (!p.terrain.isWalkable(de.x, de.z)) continue;
    for (const [a, d] of mapas) {
      const largo = d.exacta(de);
      if (largo !== Infinity && largo < 140) anda(de, a);
    }
  }
}
console.log(JSON.stringify({ probados, malos: malos.length, ejemplos: malos.slice(0, 8) }));
