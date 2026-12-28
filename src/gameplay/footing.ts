/**
 * Dónde se puede poner de pie un cuerpo que no ha llegado andando.
 *
 * Casi todo lo que hay en el campo llega por su pie, y `canStand` cuida cada
 * paso. Lo que NACE en mitad del campo --- lo que conjura el jugador, lo que
 * levanta Fuelle de ánimas --- se ponía en un corro alrededor del punto elegido
 * y se daba por bueno. Medido el 2026-12-25 en ocho partidas enteras: hasta
 * trescientos cuerpos por partida nacieron dentro de un risco, donde ni andan,
 * ni alcanzan a nadie, ni nadie los alcanza a ellos.
 */

import type { Vec2 } from '@/core/contracts';
import type { TerrainService } from '@/core/services';
import { cos, hypot, sin } from '@/core/detmath';
import { solidHit } from '@/world/field';
import { MAX_CLIMB } from '@/world/layout';

/** Cada cuánto se mira el suelo, en metros. Más fino que el paso de quien lo anda. */
const PROBE = 0.4;
/** Hasta dónde se busca suelo, en metros: desde el centro de la montaña más ancha del borde. */
const REACH = 48;
const SPOKES = 16;

function fits(terrain: TerrainService, x: number, z: number, radius: number): boolean {
  return terrain.isWalkable(x, z) && solidHit(x, z, radius) === null;
}

/** El suelo pisable más cercano a `spot`: el mismo punto, si vale. */
export function nearestFooting(terrain: TerrainService, spot: Vec2, radius: number): Vec2 {
  if (fits(terrain, spot.x, spot.z, radius)) return { x: spot.x, z: spot.z };
  for (let r = PROBE; r <= REACH; r += PROBE) {
    for (let k = 0; k < SPOKES; k++) {
      const a = (k / SPOKES) * Math.PI * 2;
      const x = spot.x + cos(a) * r;
      const z = spot.z + sin(a) * r;
      if (fits(terrain, x, z, radius)) return { x, z };
    }
  }
  return { x: spot.x, z: spot.z };
}

/**
 * De `from` hacia `to` en línea recta, hasta donde se llega andando.
 *
 * Ni a través de una pared ni por encima de un escalón, en ninguno de los dos
 * sentidos: de un corro conjurado al borde de una terraza no puede caer medio
 * grupo al piso de abajo.
 */
export function strideToward(terrain: TerrainService, from: Vec2, to: Vec2, radius: number): Vec2 {
  const dx = to.x - from.x;
  const dz = to.z - from.z;
  const len = hypot(dx, dz);
  const steps = Math.ceil(len / PROBE);
  let x = from.x;
  let z = from.z;
  let h = terrain.heightAt(x, z);
  for (let i = 1; i <= steps; i++) {
    const nx = from.x + (dx * i) / steps;
    const nz = from.z + (dz * i) / steps;
    const nh = terrain.heightAt(nx, nz);
    if (!fits(terrain, nx, nz, radius) || Math.abs(nh - h) > (len / steps) * MAX_CLIMB) break;
    x = nx;
    z = nz;
    h = nh;
  }
  return { x, z };
}
