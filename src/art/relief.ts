/**
 * Relieve y rugosidad de la piedra y de la tierra, hechos con ruido.
 *
 * Una imagen por material, con todo dentro: rojo y verde, hacia dónde se
 * inclina la superficie; azul, lo alto o hundido que está cada punto; alfa, lo
 * áspero o pulido.
 *
 * El juego entero es de colores planos con facetas, así que la piedra también:
 * no es una foto de piedra, son golpes de cincel, celdas que miran cada una a
 * un lado. Un relieve fotográfico debajo de estos personajes parecía otro juego.
 */

import * as THREE from 'three';
import { fbm, ihash, perlin, pmod, worley, worleyResult } from './noise';

/** Con baldosas de 3 a 4 metros es un punto cada centímetro y medio. */
const SIZE = 256;

interface Point {
  height: number;
  rough: number;
}

const clamp01 = (v: number): number => (v < 0 ? 0 : v > 1 ? 1 : v);
const ramp = (a: number, b: number, v: number): number => {
  const t = clamp01((v - a) / (b - a));
  return t * t * (3 - 2 * t);
};

function bake(name: string, slope: number, at: (u: number, v: number, out: Point) => void): THREE.DataTexture {
  const n = SIZE * SIZE;
  const height = new Float32Array(n);
  const rough = new Float32Array(n);
  const p: Point = { height: 0, rough: 0 };
  for (let j = 0; j < SIZE; j++) {
    for (let i = 0; i < SIZE; i++) {
      at(i / SIZE, j / SIZE, p);
      const o = j * SIZE + i;
      height[o] = p.height;
      rough[o] = p.rough;
    }
  }

  const wrap = (v: number): number => (v + SIZE) % SIZE;
  const data = new Uint8Array(n * 4);
  for (let j = 0; j < SIZE; j++) {
    const up = wrap(j - 1) * SIZE;
    const row = j * SIZE;
    const down = wrap(j + 1) * SIZE;
    for (let i = 0; i < SIZE; i++) {
      const l = wrap(i - 1);
      const r = wrap(i + 1);
      const o = row + i;
      const nx = (height[row + l]! - height[row + r]!) * slope;
      const ny = (height[up + i]! - height[down + i]!) * slope;
      data[o * 4] = Math.round(clamp01(nx * 0.5 + 0.5) * 255);
      data[o * 4 + 1] = Math.round(clamp01(ny * 0.5 + 0.5) * 255);
      data[o * 4 + 2] = Math.round(clamp01(height[o]!) * 255);
      data[o * 4 + 3] = Math.round(clamp01(rough[o]!) * 255);
    }
  }

  const tex = new THREE.DataTexture(data, SIZE, SIZE, THREE.RGBAFormat);
  tex.name = name;
  tex.colorSpace = THREE.NoColorSpace;
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.anisotropy = THREE.Texture.DEFAULT_ANISOTROPY;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Piedra tallada: una malla de triángulos torcidos que se aplana en el mapa.
 *
 * Es lo mismo que haría quien modela estos personajes, caras planas que se
 * tocan en una arista, y por eso encaja con ellos. Con celdas sueltas, cada una
 * inclinada a su aire, salía un mosaico o un camuflaje, nunca piedra.
 */
function facets(cells: number, seed: number, height: Float32Array, amount: number): void {
  const corner = (i: number, j: number): [number, number, number] => {
    const h = ihash(pmod(i, cells), pmod(j, cells), seed);
    return [
      ((i + ((h & 0x3ff) / 1023 - 0.5) * 0.55) / cells) * SIZE,
      ((j + (((h >>> 10) & 0x3ff) / 1023 - 0.5) * 0.55) / cells) * SIZE,
      (((h >>> 20) & 0x3ff) / 1023 - 0.5) * amount,
    ];
  };
  const fill = (a: number[], b: number[], c: number[]): void => {
    const area = (b[0]! - a[0]!) * (c[1]! - a[1]!) - (c[0]! - a[0]!) * (b[1]! - a[1]!);
    const y1 = Math.ceil(Math.max(a[1]!, b[1]!, c[1]!));
    const x1 = Math.ceil(Math.max(a[0]!, b[0]!, c[0]!));
    for (let y = Math.floor(Math.min(a[1]!, b[1]!, c[1]!)); y <= y1; y++) {
      for (let x = Math.floor(Math.min(a[0]!, b[0]!, c[0]!)); x <= x1; x++) {
        const v = ((x - a[0]!) * (c[1]! - a[1]!) - (c[0]! - a[0]!) * (y - a[1]!)) / area;
        const w = ((b[0]! - a[0]!) * (y - a[1]!) - (x - a[0]!) * (b[1]! - a[1]!)) / area;
        if (v < 0 || w < 0 || v + w > 1) continue;
        height[pmod(y, SIZE) * SIZE + pmod(x, SIZE)]! += a[2]! + (b[2]! - a[2]!) * v + (c[2]! - a[2]!) * w;
      }
    }
  };
  for (let j = 0; j < cells; j++) {
    for (let i = 0; i < cells; i++) {
      const q = [corner(i, j), corner(i + 1, j), corner(i + 1, j + 1), corner(i, j + 1)] as const;
      // La diagonal cambia de lado al azar, o se ven hileras.
      if (ihash(i, j, seed + 1) & 1) {
        fill(q[0], q[1], q[2]);
        fill(q[0], q[2], q[3]);
      } else {
        fill(q[0], q[1], q[3]);
        fill(q[1], q[2], q[3]);
      }
    }
  }
}

function stone(): (u: number, v: number, out: Point) => void {
  const hewn = new Float32Array(SIZE * SIZE);
  facets(7, 71, hewn, 0.46);
  facets(17, 29, hewn, 0.13);
  return (u, v, out) => {
    const pitted = ramp(-0.05, 0.5, perlin(u * 4, v * 4, 4, 4, 19));
    const pits = fbm(u, v, 22, 5, 3);
    const base = hewn[Math.round(v * SIZE) * SIZE + Math.round(u * SIZE)]!;
    out.height = 0.5 + base + pits * 0.05 * (0.3 + pitted);
    out.rough = 0.56 + perlin(u * 3, v * 3, 3, 3, 43) * 0.3 + pits * 0.2 * pitted;
  };
}

/** Terrones blandos con alguna piedrecita suelta. */
function earth(u: number, v: number, out: Point): void {
  const lumps = fbm(u, v, 6, 23, 4, 0.55);
  worley(u * 19, v * 19, 19, 19, 131, 0.8);
  const { id, f1 } = worleyResult;
  // Una de cada diez, y de tamaños distintos.
  const size = 0.14 + ((id >>> 8) & 0xff) / 255 * 0.2;
  const pebble = (id & 0xff) < 26 ? ramp(size, size * 0.35, f1) : 0;
  out.height = 0.5 + lumps * 0.42 + pebble * 0.16;
  out.rough = 0.72 + perlin(u * 5, v * 5, 5, 5, 61) * 0.2 - pebble * 0.35;
}

/** Hierba: matas blandas y briznas sueltas, cada una hacia su lado. */
function turf(u: number, v: number, out: Point): void {
  let blades = 0;
  for (let k = 0; k < 3; k++) {
    const cells = 13 + k * 4;
    worley(u * cells, v * cells, cells, cells, 7 + k * 13, 1);
    const { id, ox, oy } = worleyResult;
    // Casi todas caen hacia el mismo lado, como peinadas por el viento.
    const turn = ((id & 0xff) / 255 - 0.5) * 2.1 + 0.9;
    const along = ox * Math.cos(turn) + oy * Math.sin(turn);
    const across = oy * Math.cos(turn) - ox * Math.sin(turn);
    const width = 0.13 * (1 - ramp(0.1, 0.62, along + 0.2));
    const blade = Math.exp(-((across / Math.max(width, 0.02)) ** 2)) * ramp(-0.5, -0.3, along) * ramp(0.62, 0.3, along);
    blades = Math.max(blades, blade * (0.6 + ((id >>> 8) & 0xff) / 640));
  }
  const tufts = fbm(u, v, 5, 7, 3);
  out.height = 0.4 + tufts * 0.3 + blades * 0.17;
  out.rough = 0.74 - blades * 0.24;
}

export interface ReliefMaps {
  stone: THREE.DataTexture;
  earth: THREE.DataTexture;
  turf: THREE.DataTexture;
}

let cached: ReliefMaps | null = null;

export function reliefMaps(): ReliefMaps {
  cached ??= {
    stone: bake('relief.stone', 5.5, stone()),
    earth: bake('relief.earth', 3.4, earth),
    turf: bake('relief.turf', 2.4, turf),
  };
  return cached;
}

/**
 * Lo que necesita un sombreador para leerlas.
 *
 * Dos tamaños a la vez y uno girado: con uno solo, una baldosa que se repite
 * cada tres metros se ve repetida en cuanto la cámara se aleja.
 */
export const RELIEF_GLSL = /* glsl */ `
uniform sampler2D uStoneRelief;
uniform sampler2D uEarthRelief;
uniform sampler2D uTurfRelief;
uniform float uRelief;
const mat2 kReliefTurn = mat2(0.829, 0.559, -0.559, 0.829);
// xy inclinacion, z altura y w rugosidad, las cuatro alrededor de cero.
vec4 reliefAt(sampler2D map, vec2 metres, float size) {
  vec4 near = texture2D(map, metres / size) - 0.5;
  vec4 far = texture2D(map, (kReliefTurn * metres) / (size * 2.7) + 0.37) - 0.5;
  far.xy = far.xy * kReliefTurn;
  return near * 1.2 + far * 0.8;
}
`;

/**
 * Relieve para lo que viene de un modelo y no tiene más que color liso.
 *
 * Estos modelos no traen dónde pegar una textura fina, así que se proyecta desde
 * los tres ejes del mundo según hacia dónde mire cada cara.
 */
export function roughen(
  material: THREE.MeshStandardMaterial,
  relief: { value: number },
  size: number,
  strength: number,
): void {
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, reliefUniforms(relief), {
      uGrain: { value: new THREE.Vector2(size, strength) },
    });
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vWorldPos;')
      .replace(
        '#include <project_vertex>',
        '#include <project_vertex>\nvWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;',
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        /* glsl */ `#include <common>
        ${RELIEF_GLSL}
        varying vec3 vWorldPos;
        uniform vec2 uGrain;
        vec3 grainLean_ = vec3(0.0);
        vec2 grain_ = vec2(0.0);`,
      )
      .replace(
        '#include <map_fragment>',
        /* glsl */ `#include <map_fragment>
        if (uRelief > 0.0) {
          // La cara entera, no la normal suavizada: el reparto entre ejes no
          // puede cambiar a mitad de una faceta.
          vec3 face_ = normalize(cross(dFdx(vWorldPos), dFdy(vWorldPos)));
          vec3 w_ = pow(abs(face_), vec3(4.0));
          w_ /= w_.x + w_.y + w_.z;
          vec4 x_ = reliefAt(uStoneRelief, vWorldPos.zy, uGrain.x);
          vec4 y_ = reliefAt(uStoneRelief, vWorldPos.xz, uGrain.x);
          vec4 z_ = reliefAt(uStoneRelief, vWorldPos.xy, uGrain.x);
          float fade_ = uRelief * uGrain.y * (1.0 - smoothstep(60.0, 130.0, distance(cameraPosition, vWorldPos)));
          grainLean_ = (vec3(0.0, x_.y, x_.x) * w_.x + vec3(y_.x, 0.0, y_.y) * w_.y + vec3(z_.xy, 0.0) * w_.z) * fade_;
          grain_ = (x_.zw * w_.x + y_.zw * w_.y + z_.zw * w_.z) * fade_;
          diffuseColor.rgb *= 1.0 + grain_.x * 0.5;
        }`,
      )
      .replace(
        '#include <roughnessmap_fragment>',
        '#include <roughnessmap_fragment>\nroughnessFactor = clamp(roughnessFactor + grain_.y * 0.4, 0.3, 1.0);',
      )
      .replace(
        '#include <normal_fragment_maps>',
        '#include <normal_fragment_maps>\nnormal = normalize(normal + (viewMatrix * vec4(grainLean_, 0.0)).xyz);',
      );
  };
  material.customProgramCacheKey = () => 'relief.grain.v1';
}

export function reliefUniforms(relief: { value: number }): Record<string, THREE.IUniform> {
  const maps = reliefMaps();
  return {
    uStoneRelief: { value: maps.stone },
    uEarthRelief: { value: maps.earth },
    uTurfRelief: { value: maps.turf },
    uRelief: relief,
  };
}
