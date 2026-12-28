/**
 * Quien persigue a alguien no se queda empujando un escalón.
 *
 * El 28 de diciembre de 2026, al exigir que no quedara nadie en pie para ganar,
 * una de cada veinte partidas no terminaba nunca: un bruto veía al héroe desde
 * abajo de una terraza, iba derecho a por él y se quedaba contra la piedra. El
 * rodeo se calculaba, pero sólo lo seguía quien iba por el carril.
 *
 * Aquí se pone al héroe quieto en medio mapa, se sueltan monstruos a su
 * alrededor y se mira que ninguno acabe parado sin tenerlo a mano.
 *
 * Lo corre `tests/final.test.js`.
 */

import { readFileSync } from 'node:fs';
import { UnitKey } from '@/core/services';
import { runtimeOf } from '@/gameplay/units';
import { abrePartida } from './motor';

const overlay = JSON.parse(readFileSync(process.argv[2]!, 'utf8')) as never;
const p = await abrePartida('bulwark', 20260812, overlay);
const m = p.engine.ctx.match;
const unidades = p.engine.ctx.services.get(UnitKey);
const corre = (tics: number): void => {
  p.engine.setStepLimit(p.engine.tick + tics);
  p.engine.drainToLimit(tics);
};
corre(1);
m.cores[0]!.lives = 1e6;
// Que ni caiga ni pegue: lo que se mira es si llegan hasta él.
const base = p.hero.baseStats;
base.maxHealth = p.hero.stats.maxHealth = 1e12;
base.attackDamage = p.hero.stats.attackDamage = 0;

const parados: string[] = [];
let sueltos = 0;
// El del 28 de diciembre, y luego una rejilla por la mitad del mapa que se juega.
const sitios: [number, number][] = [[-48, 61.1]];
for (let x = -84; x <= -12; x += 12) for (let z = -72; z <= 72; z += 16) sitios.push([x, z]);

for (const [hx, hz] of sitios) {
  if (!p.terrain.isWalkable(hx, hz)) continue;
  for (const u of [...m.units.values()]) if (u.id !== p.hero.id) unidades.despawn(u.id);
  p.g.waves.skipIntermission = () => {};
  (p.g.waves as unknown as { timer: number }).timer = 60;
  const quietos = new Map<number, { x: number; z: number; nx: number; nz: number }>();
  const pon = (x: number, z: number): void => {
    if (!p.terrain.isWalkable(x, z)) return;
    const u = unidades.spawnEnemy('breaker', { x, z }, 0, 1);
    quietos.set(u.id, { x, z, nx: x, nz: z });
    sueltos++;
  };
  if (hx === -48 && hz === 61.1) pon(-61.23, 72);
  for (let k = 0; k < 8; k++) {
    const a = (k / 8) * Math.PI * 2;
    pon(hx + Math.cos(a) * 14, hz + Math.sin(a) * 14);
  }
  const clava = (tics: number): void => {
    for (let i = 0; i < tics; i += 10) {
      p.hero.pos.x = hx;
      p.hero.pos.z = hz;
      p.hero.health = 1e12;
      corre(10);
    }
  };
  clava(30 * 25);
  for (const [id, q] of quietos) {
    const u = m.units.get(id);
    if (u) [q.x, q.z] = [u.pos.x, u.pos.z];
  }
  clava(30 * 8);
  for (const [id, q] of quietos) {
    const u = m.units.get(id);
    if (!u?.alive) continue;
    const anda = Math.hypot(u.pos.x - q.x, u.pos.z - q.z);
    const falta = Math.hypot(u.pos.x - hx, u.pos.z - hz);
    if (anda > 1 || falta < u.stats.attackRange + u.radius + p.hero.radius + 3) continue;
    parados.push(
      `héroe (${hx}, ${hz}): uno que nació en (${q.nx.toFixed(1)}, ${q.nz.toFixed(1)}) lleva parado en ` +
        `(${u.pos.x.toFixed(1)}, ${u.pos.z.toFixed(1)}), a ${falta.toFixed(1)} m, ${runtimeOf(id)?.behavior}`,
    );
  }
}
console.log(JSON.stringify({ parados, sueltos }));
