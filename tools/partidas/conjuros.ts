/**
 * Lo que conjura el jugador: que nazca donde se pisa y que sea suyo.
 *
 * Tres fallos que estuvieron en el juego hasta finales de diciembre de 2026 y que
 * nadie veía porque pasaban a la vez que otras mil cosas: los nigromantes
 * aliados levantaban esqueletos enemigos, los que caían encima de un risco se
 * quedaban dentro de la piedra hasta el final, y los esqueletos de una avenida
 * se daban la vuelta para bajar por la otra.
 *
 * Lo corre `tests/conjuros.test.js`.
 */

import { readFileSync } from 'node:fs';
import { UnitKey } from '@/core/services';
import { runtimeOf } from '@/gameplay/units';
import { nearestFooting } from '@/gameplay/footing';
import { LANE_COUNT } from '@/world/layout';
import { abrePartida } from './motor';

const fallos: string[] = [];
const overlay = JSON.parse(readFileSync(process.argv[2]!, 'utf8')) as never;
const p = await abrePartida('vesper', 20260812, overlay);
const match = p.engine.ctx.match;
const suelo = p.terrain;
const unidades = p.engine.ctx.services.get(UnitKey);
const corre = (segundos: number): void => {
  p.engine.setStepLimit(p.engine.tick + segundos * 30);
  p.engine.drainToLimit(segundos * 30);
};
corre(1);

// Los nigromantes enemigos, uno a mitad de cada tramo de cada ruta: lo que
// levantan va por donde ellos, y nunca hacia atrás.
const puestos: { ruta: number; k: number; id: number }[] = [];
for (let ruta = 0; ruta < LANE_COUNT; ruta++) {
  const camino = suelo.lanePath(0, ruta);
  for (let k = 0; k + 2 < camino.length; k++) {
    const [a, b] = [camino[k]!, camino[k + 1]!];
    const n = unidades.spawnEnemy('necromancer', { x: (a.x + b.x) / 2, z: (a.z + b.z) / 2 }, 0, 1);
    const suyo = runtimeOf(n.id)!;
    suyo.lane = camino;
    suyo.laneIndex = k + 1;
    puestos.push({ ruta, k, id: n.id });
  }
}
corre(8);
let crias = 0;
for (const { ruta, k, id } of puestos) {
  const suyo = runtimeOf(id);
  for (const c of suyo?.summoned ?? []) {
    const r = runtimeOf(c);
    if (!r || !match.units.get(c)?.alive) continue;
    crias++;
    if (r.lane !== suyo!.lane || r.laneIndex <= k) {
      fallos.push(`en la ruta ${ruta}, pasado el punto ${k}, uno vuelve hacia el ${r.laneIndex}`);
    }
  }
}
for (const u of [...match.units.values()]) if (u.id !== p.hero.id) unidades.despawn(u.id);

// Todo el mapa por el que se podría señalar, piedra incluida.
let riscos = 0;
let conjurados = 0;
for (let x = -92; x <= -4; x += 8) {
  for (let z = -92; z <= 92 && fallos.length < 8; z += 8) {
    if (!suelo.isWalkable(x, z)) riscos++;
    p.hero.influence = 1000;
    p.g.sabotage['summonReadyAt'].clear();
    const r = p.g.sabotage.summon(p.hero.id, { x, z });
    if (!r.ok) fallos.push(`en (${x}, ${z}) no deja conjurar: ${r.reason}`);
    const cuerpos = [...match.units.values()].filter((u) => runtimeOf(u.id)?.allied);
    conjurados += cuerpos.length;
    const cerca = nearestFooting(suelo, { x, z }, 1);
    for (const u of cuerpos) {
      const c = u.pos;
      if (!suelo.isWalkable(c.x, c.z)) {
        fallos.push(`señalando (${x}, ${z}) uno nace en la piedra: ${c.x.toFixed(1)}, ${c.z.toFixed(1)}`);
      }
      const salto = Math.abs(suelo.heightAt(c.x, c.z) - suelo.heightAt(cerca.x, cerca.z));
      if (salto > 2.2) fallos.push(`señalando (${x}, ${z}) uno cae a otra terraza: ${salto.toFixed(1)} m`);
      unidades.despawn(u.id);
    }
  }
}

// Y un nigromante de los suyos, medio minuto levantando esqueletos.
const nigromante = unidades.spawnEnemy('necromancer', { x: -48, z: 62 }, 0, 1);
const rt = runtimeOf(nigromante.id)!;
rt.allied = true;
rt.summonedAtTick = p.engine.tick;
rt.expiresAtTick = p.engine.tick + 30 * 30;
nigromante.faction = p.hero.faction;
nigromante.team = p.hero.team;
corre(20);
const prole = (rt.summoned ?? []).map((id) => match.units.get(id)).filter((u) => u?.alive);
if (prole.length === 0) fallos.push('el nigromante aliado no levanta a nadie');
for (const u of prole) {
  if (u!.faction !== p.hero.faction) fallos.push('un esqueleto de un nigromante aliado va contra el jugador');
}
corre(15);
const quedan = prole.filter((u) => match.units.get(u!.id)?.alive).length;
if (quedan > 0) fallos.push(`${quedan} esqueletos siguen ahí cuando su nigromante ya se ha ido`);

console.log(JSON.stringify({ fallos, riscos, conjurados, prole: prole.length, crias }));
