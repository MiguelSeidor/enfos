/**
 * Desde cualquier sitio que se pueda pisar, y del que haya salida, una orden
 * de ir a la fuente o al cruce tiene que llegar. Lo corre `tests/rutas.test.js`.
 *
 * Existe porque no era verdad: 574 de 23.426 salidas no llevaban a ninguna
 * parte, y un salto de Talon a una de ellas lo dejaba 80 segundos contra una
 * pared mientras se le colaba la oleada.
 */

import { readFileSync } from 'node:fs';
import type { PathFinder } from '@/gameplay/pathfinding';
import { MAP_HALF } from '@/world/layout';
import type { Vec2 } from '@/core/contracts';
import { Distancias, Rejilla } from './distancias';
import { abrePartida } from './motor';

const mapa = process.argv[2]!;
const paso = Number(process.argv[3] ?? 1);
const p = await abrePartida('talon', 3, JSON.parse(readFileSync(mapa, 'utf8')) as never);
const caminos = (p.g.modules as unknown as { paths?: PathFinder }[]).find((m) => m.paths)!.paths!;
const rejilla = new Rejilla(p.terrain, 0.7);
const metas = [
  { x: -48, z: 32 },
  { x: -48, z: -29 },
].map((m) => ({ m, d: new Distancias(rejilla, m) }));
const malos: Vec2[] = [];
let probados = 0;
for (let z = -MAP_HALF + 1; z < MAP_HALF; z += paso) {
  for (let x = -MAP_HALF + 1; x <= 0; x += paso) {
    for (const { m, d } of metas) {
      if (d.exacta({ x, z }) === Infinity || Math.hypot(x - m.x, z - m.z) < 3) continue;
      probados++;
      const fin = caminos.find({ x, z }, m).at(-1);
      if (!fin || Math.hypot(fin.x - m.x, fin.z - m.z) > 3) malos.push({ x, z });
    }
  }
}
console.log(JSON.stringify({ probados, malos: malos.length, ejemplos: malos.slice(0, 8) }));
