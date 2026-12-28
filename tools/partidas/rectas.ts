/**
 * Pinchar en el suelo es ir recto, sin parones y sin que el juego se detenga a
 * pensarlo. Lo corre `tests/rutas.test.js`.
 *
 * No era verdad. Medido el 2026-12-26: dos de cada tres órdenes en campo
 * abierto salían torcidas, porque la rejilla sólo sabe ir en ocho direcciones;
 * una orden larga volvía a buscar camino en cada tic; y pinchar en un risco o
 * en el río dejaba el juego parado hasta 0,6 segundos.
 *
 *   node rectas.mjs public/map/overlay.json [órdenes]
 */

import { readFileSync } from 'node:fs';
import { heroOrders } from '@/gameplay/movement';
import type { PathFinder } from '@/gameplay/pathfinding';
import type { UnitState, Vec2 } from '@/core/contracts';
import { MAP_HALF } from '@/world/layout';
import { abrePartida } from './motor';

const cuantas = Number(process.argv[3] ?? 600);
const p = await abrePartida('talon', 3, JSON.parse(readFileSync(process.argv[2]!, 'utf8')) as never);
const mov = (
  p.g.modules as unknown as { paths?: PathFinder; routes: Map<number, unknown>; stepHero(h: UnitState, s: number): void }[]
).find((m) => m.paths)!;
const caminos = mov.paths!;
const h = p.hero as unknown as UnitState;
p.engine.stepHeadless(2);

let busquedas = 0;
const find = caminos.find.bind(caminos);
caminos.find = (...a) => {
  busquedas++;
  return find(...a);
};

let s = 777;
const azar = (): number => {
  s = (s + 0x6d2b79f5) | 0;
  let t = Math.imul(s ^ (s >>> 15), 1 | s);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
/** Si hay una pared o el borde de una terraza a menos de dos metros. */
const roza = (x: number, z: number): boolean =>
  [0, 1, 2, 3, 4, 5, 6, 7].some((k) => {
    const cx = Math.cos((k * Math.PI) / 4);
    const cz = Math.sin((k * Math.PI) / 4);
    return [1, 2].some(
      (d) =>
        !p.terrain.isWalkable(x + cx * d, z + cz * d) ||
        Math.abs(p.terrain.heightAt(x + cx * d, z + cz * d) - p.terrain.heightAt(x, z)) > 0.5 * d,
    );
  });

const r = { rectas: 0, torcidas: 0, piedra: 0, parones: 0, busquedasPorOrden: 0, ejemplos: [] as unknown[] };
let hechas = 0;
while (hechas < cuantas) {
  const de: Vec2 = { x: -azar() * MAP_HALF, z: (azar() * 2 - 1) * MAP_HALF };
  const giro = azar() * Math.PI * 2;
  const largo = 6 + azar() * 40;
  const a: Vec2 = { x: de.x + Math.cos(giro) * largo, z: de.z + Math.sin(giro) * largo };
  if (a.x > 0 || Math.abs(a.x) > MAP_HALF || Math.abs(a.z) > MAP_HALF || !p.terrain.isWalkable(de.x, de.z) || roza(de.x, de.z)) continue;
  const enPiedra = !p.terrain.isWalkable(a.x, a.z);
  // Recta de verdad: con dos metros de sitio a cada lado en todo el camino.
  let recta = !enPiedra && caminos.clear(de, a, h.radius + 1);
  for (let d = 1; recta && d <= largo; d++) recta = !roza(de.x + Math.cos(giro) * d, de.z + Math.sin(giro) * d);
  if (!enPiedra && !recta) continue;
  hechas++;
  if (enPiedra) r.piedra++;
  else r.rectas++;

  h.pos.x = de.x;
  h.pos.z = de.z;
  mov.routes.delete(h.id);
  heroOrders.set(h.id, { kind: 'move', pos: { ...a } });
  let quieto = 0;
  let parado = false;
  let aparte = 0;
  for (let t = 0; t < 60 * 30 && heroOrders.has(h.id); t++) {
    const { x, z } = h.pos;
    mov.stepHero(h, 1 / 30);
    quieto = Math.hypot(h.pos.x - x, h.pos.z - z) < 0.02 ? quieto + 1 : 0;
    if (quieto >= 15) parado = true;
    aparte = Math.max(aparte, Math.abs((h.pos.x - de.x) * Math.sin(giro) - (h.pos.z - de.z) * Math.cos(giro)));
  }
  const mal = recta && (aparte > 1 || Math.hypot(h.pos.x - a.x, h.pos.z - a.z) > 1.5);
  if (mal) r.torcidas++;
  if (parado) r.parones++;
  if ((mal || parado) && r.ejemplos.length < 6) r.ejemplos.push({ de, a, en: { ...h.pos }, aparte });
}
r.busquedasPorOrden = busquedas / hechas;
console.log(JSON.stringify(r));
