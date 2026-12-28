/**
 * Cuánto se tarda en ir andando a un sitio, desde cualquier otro.
 *
 * Una persona sabe de memoria lo lejos que le pilla la tienda; no busca el
 * camino cada vez. Aquí se calcula una vez por destino, sobre una rejilla de un
 * metro y con las mismas reglas de paso que el héroe, y luego se consulta.
 */

import type { Vec2 } from '@/core/contracts';
import type { TerrainService } from '@/core/services';
import { MAP_HALF, MAX_CLIMB } from '@/world/layout';
import { solidHit } from '@/world/field';

const PASO = 1;
const N = Math.floor((2 * MAP_HALF) / PASO) + 1;
const VECINOS: [number, number][] = [
  [1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1],
  [2, 1], [2, -1], [-2, 1], [-2, -1], [1, 2], [1, -2], [-1, 2], [-1, -2],
];

/**
 * Por dónde se puede andar, una vez por partida y compartido por los destinos.
 *
 * La regla es la del juego, y tiene dirección: se limita la SUBIDA, medida
 * cada medio metro, y se puede dejar caer uno desde cualquier altura. La
 * primera versión exigía lo mismo para bajar que para subir, daba por
 * inalcanzable casi todo el mapa y calculaba los trayectos en línea recta sin
 * decírselo a nadie.
 */
export class Rejilla {
  readonly pisa = new Uint8Array(N * N);
  /** Un bit por vecino: si se puede ir de esta celda a la vecina. */
  readonly pasa = new Uint16Array(N * N);

  constructor(terrain: TerrainService, radio: number) {
    // Alturas cada medio metro. Sólo la mitad del mapa donde se juega.
    const M = 2 * N - 1;
    const alto = new Float32Array(M * M);
    const suelo = new Uint8Array(M * M);
    for (let j = 0; j < M; j++) {
      const z = -MAP_HALF + j * PASO * 0.5;
      for (let i = 0; i < M; i++) {
        const x = -MAP_HALF + i * PASO * 0.5;
        if (x > 4) break;
        alto[j * M + i] = terrain.heightAt(x, z);
        suelo[j * M + i] = terrain.isWalkable(x, z) && !solidHit(x, z, radio) ? 1 : 0;
      }
    }
    for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) this.pisa[j * N + i] = suelo[2 * j * M + 2 * i]!;
    for (let j = 0; j < N; j++) {
      for (let i = 0; i < N; i++) {
        const k = j * N + i;
        if (!this.pisa[k]) continue;
        let bits = 0;
        for (let v = 0; v < VECINOS.length; v++) {
          const [di, dj] = VECINOS[v]!;
          const a = i + di;
          const b = j + dj;
          if (a < 0 || b < 0 || a >= N || b >= N || !this.pisa[b * N + a]) continue;
          // Los puntos intermedios caen en la rejilla de medio metro: uno en
          // los pasos de uno, tres en los saltos de caballo (el de en medio, y
          // los cuartos redondeados al más cercano).
          const L = Math.hypot(di, dj) * PASO;
          const n = Math.max(Math.abs(di), Math.abs(dj)) * 2;
          let ok = true;
          let antes = alto[2 * j * M + 2 * i]!;
          for (let s = 1; s <= n && ok; s++) {
            const q = Math.round(2 * j + (2 * dj * s) / n) * M + Math.round(2 * i + (2 * di * s) / n);
            if (!suelo[q] || (alto[q]! - antes) / (L / n) > MAX_CLIMB) ok = false;
            antes = alto[q]!;
          }
          if (ok) bits |= 1 << v;
        }
        this.pasa[k] = bits;
      }
    }
  }
}

export class Distancias {
  // De 64 bits: con 32 el redondeo hacia que ninguna diagonal llegara a expandirse.
  private readonly d = new Float64Array(N * N).fill(Infinity);

  constructor(rejilla: Rejilla, destino: Vec2) {
    const { pasa, pisa } = rejilla;
    const d = this.d;
    // Montículo binario de pares (distancia, celda).
    const cola: number[] = [];
    const quien: number[] = [];
    const mete = (v: number, k: number): void => {
      let i = cola.length;
      cola.push(v);
      quien.push(k);
      while (i > 0) {
        const p = (i - 1) >> 1;
        if (cola[p]! <= v) break;
        cola[i] = cola[p]!;
        quien[i] = quien[p]!;
        i = p;
      }
      cola[i] = v;
      quien[i] = k;
    };
    const saca = (): [number, number] => {
      const v = cola[0]!;
      const k = quien[0]!;
      const uv = cola.pop()!;
      const uk = quien.pop()!;
      const n = cola.length;
      if (n > 0) {
        let i = 0;
        for (;;) {
          let h = 2 * i + 1;
          if (h >= n) break;
          if (h + 1 < n && cola[h + 1]! < cola[h]!) h++;
          if (cola[h]! >= uv) break;
          cola[i] = cola[h]!;
          quien[i] = quien[h]!;
          i = h;
        }
        cola[i] = uv;
        quien[i] = uk;
      }
      return [v, k];
    };

    const ci = Math.round((destino.x + MAP_HALF) / PASO);
    const cj = Math.round((destino.z + MAP_HALF) / PASO);
    for (let r = 0; r < 6 && cola.length === 0; r++) {
      for (let j = cj - r; j <= cj + r; j++) {
        for (let i = ci - r; i <= ci + r; i++) {
          if (i < 0 || j < 0 || i >= N || j >= N) continue;
          const k = j * N + i;
          if (!pisa[k]) continue;
          d[k] = Math.hypot(i - ci, j - cj) * PASO;
          mete(d[k]!, k);
        }
      }
    }
    while (cola.length > 0) {
      const [v, k] = saca();
      if (v > d[k]!) continue;
      const i = k % N;
      const j = (k - i) / N;
      for (let n = 0; n < VECINOS.length; n++) {
        const [di, dj] = VECINOS[n]!;
        // Se viene de la vecina hacia aquí: la que cuenta es SU salida.
        const a = i - di;
        const b = j - dj;
        if (a < 0 || b < 0 || a >= N || b >= N) continue;
        const q = b * N + a;
        if (!pisa[q] || !(pasa[q]! & (1 << n))) continue;
        const w = v + Math.hypot(di, dj) * PASO;
        if (w < d[q]!) {
          d[q] = w;
          mete(w, q);
        }
      }
    }
  }

  /** Lo mismo que `desde`, pero sólo de la celda exacta, sin mirar las de al lado. */
  exacta(p: Vec2): number {
    return this.d[Math.round((p.z + MAP_HALF) / PASO) * N + Math.round((p.x + MAP_HALF) / PASO)]!;
  }

  /** Metros de camino desde `p`, o infinito si no se llega. */
  desde(p: Vec2): number {
    const i0 = Math.round((p.x + MAP_HALF) / PASO);
    const j0 = Math.round((p.z + MAP_HALF) / PASO);
    let m = Infinity;
    for (let r = 0; r <= 2 && m === Infinity; r++) {
      for (let j = j0 - r; j <= j0 + r; j++) {
        for (let i = i0 - r; i <= i0 + r; i++) {
          if (i < 0 || j < 0 || i >= N || j >= N) continue;
          const v = this.d[j * N + i]! + Math.hypot(-MAP_HALF + i * PASO - p.x, -MAP_HALF + j * PASO - p.z);
          if (v < m) m = v;
        }
      }
    }
    return m;
  }
}
