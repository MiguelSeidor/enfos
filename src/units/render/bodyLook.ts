/**
 * Cómo se ve un cuerpo según lo que lleva encima.
 *
 * Los efectos cuentan el elemento con partículas, y entre treinta cuerpos las
 * partículas se mezclan. El cuerpo no: uno azulado y quieto está helado, uno
 * que brilla por dentro en naranja está ardiendo, y se sabe sin mirar el suelo.
 *
 * No hay un material por criatura. Cada aspecto es UNA copia del material del
 * personaje, que comparten todas las de su especie: las mismas texturas y el
 * mismo programa de la tarjeta, sólo cambian tres números. Cambiar de aspecto
 * es cambiar un puntero.
 *
 * Los brillos van por debajo de 0,1 a propósito: con 0,16 un cuerpo ardiendo
 * perdía las sombras y se volvía una mancha de luz sin forma.
 */

import * as THREE from 'three';

export type BodyLook = 'normal' | 'golpe' | 'fuego' | 'hielo' | 'helado' | 'rayo' | 'veneno';

interface Look {
  /** Multiplica el color del material. */
  tint: [number, number, number];
  glow: number;
  strength: number;
  roughness?: number;
}

const LOOKS: Record<Exclude<BodyLook, 'normal'>, Look> = {
  // El destello de encajar un golpe. Dura siete centésimas.
  golpe: { tint: [1.3, 1.2, 1.1], glow: 0xffd0a0, strength: 0.05 },
  fuego: { tint: [1.08, 0.72, 0.5], glow: 0xff4a0c, strength: 0.055 },
  hielo: { tint: [0.74, 0.95, 1.3], glow: 0x2a78b8, strength: 0.035 },
  // Helado del todo: más azul, y pulido, que es lo que hace que parezca hielo
  // y no un cuerpo pintado de azul.
  helado: { tint: [0.6, 0.98, 1.65], glow: 0x4aaeea, strength: 0.1, roughness: 0.3 },
  rayo: { tint: [1.16, 1.08, 0.66], glow: 0xf2e03a, strength: 0.05 },
  veneno: { tint: [0.76, 1.12, 0.55], glow: 0x4f8f12, strength: 0.04 },
};

const cache = new WeakMap<THREE.Material, Map<BodyLook, THREE.Material>>();

function variant(base: THREE.Material, look: Exclude<BodyLook, 'normal'>): THREE.Material {
  let made = cache.get(base);
  if (!made) {
    made = new Map();
    cache.set(base, made);
  }
  let material = made.get(look);
  if (!material) {
    const spec = LOOKS[look];
    const copy = base.clone() as THREE.MeshStandardMaterial;
    // `clone` no se lleva los retoques del sombreado, y sin esto una calavera
    // helada volvería a quemarse.
    copy.onBeforeCompile = base.onBeforeCompile;
    if (copy.color) {
      copy.color.r *= spec.tint[0];
      copy.color.g *= spec.tint[1];
      copy.color.b *= spec.tint[2];
    }
    if (copy.emissive) {
      copy.emissive.setHex(spec.glow, THREE.SRGBColorSpace);
      copy.emissiveIntensity = spec.strength;
    }
    if (spec.roughness !== undefined) copy.roughness = spec.roughness;
    material = copy;
    made.set(look, material);
  }
  return material;
}

/** El material (o la lista) que corresponde a `base` con ese aspecto. */
export function dress(
  base: THREE.Material | THREE.Material[],
  look: BodyLook,
): THREE.Material | THREE.Material[] {
  if (look === 'normal') return base;
  return Array.isArray(base) ? base.map((m) => variant(m, look)) : variant(base, look);
}
