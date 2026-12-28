/**
 * La huella de una partida en un instante: lo bastante para saber si dos
 * máquinas están jugando la misma, y dónde se separan si no.
 */

import type { Partida } from './motor';
import type { Jugador } from './jugador';

export function huella(p: Partida): string {
  const m = p.engine.ctx.match;
  let suma = 0;
  let vivos = 0;
  for (const u of m.units.values()) {
    if (!u.alive) continue;
    vivos++;
    suma += u.pos.x * 1.7 + u.pos.z * 0.9 + u.health * 0.01;
  }
  const azar = (p.engine as unknown as { rng: { state(): number } }).rng.state();
  const h = p.hero;
  return [
    `t${p.engine.tick}`, `ol${m.wave}`, `vidas ${m.cores[0]!.lives}`, `oro ${Math.round(h.gold)}`,
    `nivel ${h.level}`, `(${h.pos.x.toFixed(3)},${h.pos.z.toFixed(3)})`, `vida ${h.health.toFixed(2)}`,
    `cuerpos ${vivos}`, `suma ${suma.toFixed(2)}`, `azar ${azar}`,
  ].join(' ');
}

/** Juega `tics` tics y devuelve una huella cada `cada`. */
export function juegaConHuellas(p: Partida, j: Jugador, tics: number, cada: number): string[] {
  const out: string[] = [];
  for (let i = 0; i < tics; i++) {
    j.juega();
    p.engine.stepHeadless(1);
    if (p.engine.tick % cada === 0) out.push(huella(p));
  }
  return out;
}
