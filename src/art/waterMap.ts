/**
 * El agua, en una sola imagen que se repite: rojo y verde, la pendiente de la
 * ola; azul, la luz que esa misma ola concentra en el fondo; alfa, su altura.
 *
 * La luz del fondo no está dibujada: se sueltan rayos por toda la superficie, la
 * pendiente de la ola desvía cada uno y se cuenta dónde caen. Los hilos
 * brillantes que se cruzan salen solos, igual que en una piscina.
 */

import * as THREE from 'three';
import { fbm } from './noise';

const SIZE = 256;
/** Rayos por punto y lado. */
const RAYS = 3;
/** Lo que se desvía un rayo hasta el fondo, en partes de la baldosa. */
const FOCUS = 0.0021;
/** La luz más fuerte que cabe en la imagen, en veces la media. */
export const CAUSTIC_PEAK = 8;

function bake(): THREE.DataTexture {
  const n = SIZE * SIZE;
  const height = new Float32Array(n);
  for (let j = 0; j < SIZE; j++) {
    for (let i = 0; i < SIZE; i++) height[j * SIZE + i] = fbm(i / SIZE, j / SIZE, 5, 211, 3, 0.42);
  }
  const at = (g: Float32Array, i: number, j: number): number =>
    g[((j + SIZE) % SIZE) * SIZE + ((i + SIZE) % SIZE)]!;

  const sx = new Float32Array(n);
  const sy = new Float32Array(n);
  for (let j = 0; j < SIZE; j++) {
    for (let i = 0; i < SIZE; i++) {
      sx[j * SIZE + i] = (at(height, i + 1, j) - at(height, i - 1, j)) * 0.5 * SIZE;
      sy[j * SIZE + i] = (at(height, i, j + 1) - at(height, i, j - 1)) * 0.5 * SIZE;
    }
  }

  const light = new Float32Array(n);
  const share = 1 / (RAYS * RAYS);
  const between = (g: Float32Array, x: number, y: number): number => {
    const i = Math.floor(x);
    const j = Math.floor(y);
    const fx = x - i;
    const fy = y - j;
    return (
      (at(g, i, j) * (1 - fx) + at(g, i + 1, j) * fx) * (1 - fy) +
      (at(g, i, j + 1) * (1 - fx) + at(g, i + 1, j + 1) * fx) * fy
    );
  };
  for (let b = 0; b < SIZE * RAYS; b++) {
    for (let a = 0; a < SIZE * RAYS; a++) {
      const x = a / RAYS;
      const y = b / RAYS;
      const lx = x - between(sx, x, y) * FOCUS * SIZE;
      const ly = y - between(sy, x, y) * FOCUS * SIZE;
      const i = Math.floor(lx);
      const j = Math.floor(ly);
      const fx = lx - i;
      const fy = ly - j;
      const add = (ii: number, jj: number, w: number): void => {
        light[((jj + SIZE) % SIZE) * SIZE + ((ii + SIZE) % SIZE)]! += w * share;
      };
      add(i, j, (1 - fx) * (1 - fy));
      add(i + 1, j, fx * (1 - fy));
      add(i, j + 1, (1 - fx) * fy);
      add(i + 1, j + 1, fx * fy);
    }
  }

  const byte = (v: number): number => Math.round(Math.min(1, Math.max(0, v)) * 255);
  const data = new Uint8Array(n * 4);
  for (let o = 0; o < n; o++) {
    data[o * 4] = byte(sx[o]! / 24 + 0.5);
    data[o * 4 + 1] = byte(sy[o]! / 24 + 0.5);
    // Raíz cuadrada: la mitad de los números para la mitad oscura.
    data[o * 4 + 2] = byte(Math.sqrt(light[o]! / CAUSTIC_PEAK));
    data[o * 4 + 3] = byte(height[o]! * 0.5 + 0.5);
  }
  const tex = new THREE.DataTexture(data, SIZE, SIZE, THREE.RGBAFormat);
  tex.name = 'water';
  tex.colorSpace = THREE.NoColorSpace;
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  return tex;
}

let cached: THREE.DataTexture | null = null;

export function waterMap(): THREE.DataTexture {
  cached ??= bake();
  return cached;
}

/**
 * `waterSlope` y `causticAt`, en metros de mapa.
 *
 * Dos capas que se cruzan: con una sola, el dibujo entero se desplaza como un
 * papel pintado. En la luz se queda la menor de las dos, y así los hilos se
 * rompen y se vuelven a unir en vez de arrastrarse.
 */
export const WATER_GLSL = /* glsl */ `
uniform sampler2D uWaterMap;
uniform float uTime;
uniform float uCaustics;
uniform vec3 uSunColor;
const mat2 kWaterTurn = mat2(0.788, 0.616, -0.616, 0.788);
vec2 waterSlope(vec2 m, vec2 flow) {
  vec2 a = texture2D(uWaterMap, m * 0.19 + flow * uTime * 0.021 + vec2(0.011, 0.017) * uTime).rg - 0.5;
  vec2 b = texture2D(uWaterMap, (kWaterTurn * m) * 0.31 + flow * uTime * 0.028 - vec2(0.019, 0.008) * uTime).rg - 0.5;
  return a + b * kWaterTurn;
}
// La luz del sol vale 1 de media, asi que multiplicar por esto no la sube ni la baja.
float causticAt(vec2 m) {
  float a = texture2D(uWaterMap, m * 0.23 + vec2(0.014, 0.019) * uTime).b;
  float b = texture2D(uWaterMap, (kWaterTurn * m) * 0.29 - vec2(0.021, 0.012) * uTime + 0.4).b;
  float c = min(a, b);
  return c * c * ${(CAUSTIC_PEAK * 1.5).toFixed(1)};
}
`;

export function waterUniforms(fx: {
  time: { value: number };
  caustics: { value: number };
  sunColor: { value: THREE.Color };
}): Record<string, THREE.IUniform> {
  return {
    uWaterMap: { value: waterMap() },
    uTime: fx.time,
    uCaustics: fx.caustics,
    uSunColor: fx.sunColor,
  };
}
