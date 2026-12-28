/**
 * De cualquier sitio donde pueda acabar un monstruo se sale andando.
 *
 * Para ganar no puede quedar ninguno en pie, así que uno encerrado en un hoyo es
 * una partida que no termina. Se suelta uno en cada casilla pisable de la mitad
 * que se juega, sin nadie a quien perseguir, y todos tienen que llegar al Núcleo.
 *
 * Lo corre `tests/final.test.js`.
 */

import { readFileSync } from 'node:fs';
import { UnitKey } from '@/core/services';
import { solidHit } from '@/world/field';
import { GENERAL_RANK } from '@/gameplay/units';
import { abrePartida } from './motor';

const overlay = JSON.parse(readFileSync(process.argv[2]!, 'utf8')) as never;
const rango = process.argv[3] === 'general' ? GENERAL_RANK : 0;
const p = await abrePartida('bulwark', 20260812, overlay);
const m = p.engine.ctx.match;
const unidades = p.engine.ctx.services.get(UnitKey) as unknown as {
  spawnEnemy(k: string, pos: { x: number; z: number }, team: number, d: number, ruta: number, rango: number): { id: number; radius: number };
};
p.engine.stepHeadless(1);
m.cores[0]!.lives = 1e6;
const olas = p.g.waves as unknown as { timer: number };

const casillas: { x: number; z: number }[] = [];
for (let x = -94; x <= -4; x += 4) {
  for (let z = -94; z <= 94; z += 4) {
    if (p.terrain.isWalkable(x, z) && !solidHit(x, z, 1)) casillas.push({ x, z });
  }
}
const nacio = new Map<number, { x: number; z: number }>();
// De treinta en treinta y repartidos, para que no se estorben unos a otros.
const TANDA = 30;
const tandas = Math.ceil(casillas.length / TANDA);
for (let t = 0; t < tandas; t++) {
  for (let i = t; i < casillas.length; i += tandas) {
    const c = casillas[i]!;
    nacio.set(unidades.spawnEnemy('breaker', { ...c }, 0, 1, i % 4, rango).id, c);
  }
  for (let s = 0; s < 60 * 3; s += 5) {
    olas.timer = 60;
    // El héroe, fuera de juego: aquí nadie persigue a nadie.
    p.hero.pos.x = 90;
    p.hero.pos.z = 0;
    p.engine.setStepLimit(p.engine.tick + 150);
    p.engine.drainToLimit(150);
    if (![...nacio.keys()].some((id) => m.units.get(id)?.alive)) break;
  }
  for (const id of [...nacio.keys()]) if (!m.units.get(id)?.alive) nacio.delete(id);
}
const encerrados = [...nacio].map(([id, c]) => {
  const u = m.units.get(id)!;
  return `nació en (${c.x}, ${c.z}) y sigue en (${u.pos.x.toFixed(1)}, ${u.pos.z.toFixed(1)})`;
});
console.log(JSON.stringify({ sueltos: casillas.length, encerrados }));
