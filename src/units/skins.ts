/**
 * Los colores de cada héroe: qué partes se pueden pintar y qué conjuntos hay.
 *
 * Es sólo cómo se ve. La simulación no lo conoce, no entra en la suma con la que
 * dos ordenadores comprueban que juegan la misma partida, y no da ninguna ventaja.
 *
 * Cada personaje lleva una textura que es una paleta de 8 × 4 casillas, y cada
 * parte del cuerpo toma el color de una o dos. Pintar una parte es pintar sus
 * casillas (`render/skinPaint.ts`).
 *
 * Unos colores viajan y se guardan como un texto: un color por parte, en el orden
 * de `partes`, separados por puntos, y `-` donde se deja el suyo. El texto vacío
 * es el héroe tal cual. Por ejemplo `b3202a.-.f0e6d2`.
 */

import { isSkin } from '@/net/protocol';

/** Fila y columna de una casilla de la paleta. */
export type Celda = readonly [fila: number, columna: number];

export interface Parte {
  nombre: string;
  celdas: readonly Celda[];
  /** El color que trae, para enseñarlo en el selector. */
  suyo: string;
}

export interface Conjunto {
  nombre: string;
  skin: string;
}

export interface Vestuario {
  partes: readonly Parte[];
  conjuntos: readonly Conjunto[];
}

export const VESTUARIO: Record<string, Vestuario> = {
  bulwark: {
    partes: [
      { nombre: 'Armadura', celdas: [[0, 3], [0, 7], [1, 7]], suyo: '7f8a8e' },
      { nombre: 'Capa', celdas: [[1, 0]], suyo: 'd42027' },
      { nombre: 'Espada', celdas: [[1, 3]], suyo: '7f8a8e' },
      { nombre: 'Correas y escudo', celdas: [[0, 6], [1, 5]], suyo: '97553f' },
    ],
    conjuntos: [
      { nombre: 'Original', skin: '' },
      { nombre: 'Guardia real', skin: '35558f.e0b23c.cfd6dc.c8963a' },
      { nombre: 'Obsidiana', skin: '33343d.7a1fb0.9a5cff.55505e' },
      { nombre: 'Sol de oro', skin: 'd9a637.f2ece0.f0e2b0.8a3324' },
      { nombre: 'Bosque viejo', skin: '4f6b4a.8a5a2b.b9c2a6.5d4630' },
      { nombre: 'Sangre y hueso', skin: 'd8cdb8.7d1220.8e2430.5a1a20' },
    ],
  },
  oracle: {
    partes: [
      { nombre: 'Sombrero', celdas: [[1, 1]], suyo: '4a4675' },
      { nombre: 'Túnica', celdas: [[1, 0]], suyo: '4a4675' },
      { nombre: 'Capa', celdas: [[1, 2]], suyo: 'a01a5c' },
      { nombre: 'Cintas', celdas: [[0, 5]], suyo: 'b2562a' },
      { nombre: 'Pelo', celdas: [[0, 1]], suyo: '1d1a1b' },
      { nombre: 'Orbe', celdas: [[2, 6]], suyo: '5cb86a' },
    ],
    conjuntos: [
      { nombre: 'Original', skin: '' },
      { nombre: 'Escarcha', skin: '5fa3cf.dfe9f2.3f74b0.eef4f8.dfe6ee.7fe3ff' },
      { nombre: 'Brasa', skin: '8f1f1c.3a2024.e0641e.f0b030.c2481c.ff8a2a' },
      { nombre: 'Pantano', skin: '49632f.6d6338.2f4a35.b7c94a.3b2a1c.b6ff4a' },
      { nombre: 'Medianoche', skin: '23253a.2d2f48.111320.c9a24a.e8e4dc.ffd76a' },
      { nombre: 'Rosa de feria', skin: 'd8578f.f3d3e0.8a3fa0.f6c945.5c2a4a.ff8ad0' },
    ],
  },
  talon: {
    partes: [
      { nombre: 'Capa', celdas: [[1, 0], [2, 1]], suyo: '428a34' },
      { nombre: 'Camisa', celdas: [[0, 5], [0, 6]], suyo: 'e8d0b4' },
      { nombre: 'Cuero', celdas: [[0, 7], [2, 3], [2, 7]], suyo: '7d5a48' },
      { nombre: 'Pelo', celdas: [[0, 1]], suyo: '97553f' },
      { nombre: 'Arco', celdas: [[1, 6]], suyo: '97553f' },
    ],
    conjuntos: [
      { nombre: 'Original', skin: '' },
      { nombre: 'Tormenta', skin: '2f5fb8.d7dde6.3d4356.e8c84a.6fb4ff' },
      { nombre: 'Halcón rojo', skin: 'b3202a.3a3236.5a3526.2a1f1c.d9a23c' },
      { nombre: 'Sombra', skin: '2b2b36.4c4a5c.26232b.d9d6d0.7a3fc0' },
      { nombre: 'Desierto', skin: 'd99a3c.f2e3c2.9a6a3e.3a2618.7a4a26' },
      { nombre: 'Nieve', skin: 'eef2f5.8fb4cf.8a7a6c.d8c08a.b9cfdc' },
    ],
  },
  vesper: {
    partes: [
      { nombre: 'Hábito', celdas: [[1, 1], [3, 2], [3, 3]], suyo: 'a8a6a0' },
      { nombre: 'Acero', celdas: [[0, 3], [1, 3]], suyo: '7f8a8e' },
      { nombre: 'Cinturón', celdas: [[0, 6]], suyo: '97553f' },
      { nombre: 'Botas y guantes', celdas: [[1, 7], [0, 7]], suyo: '7d5a48' },
      { nombre: 'Vendas', celdas: [[1, 2]], suyo: 'dce2e5' },
    ],
    conjuntos: [
      { nombre: 'Original', skin: '' },
      { nombre: 'Alba', skin: 'f2e8d0.d9a637.b3202a.8a5a34.ffffff' },
      { nombre: 'Penitente', skin: '3b3338.6a5a50.7d1220.3a2a24.b9a98c' },
      { nombre: 'Mar adentro', skin: '2f6f8f.c9d4da.d9a637.3f4a55.e6f0f2' },
      { nombre: 'Violeta', skin: '6b4596.d6c9e6.e0b23c.43324f.efe6f7' },
      { nombre: 'Olivar', skin: '6f7d45.a89a78.8a4a2a.5a4430.e9e2c8' },
    ],
  },
};

/** Los colores que se ofrecen de un clic. Aparte se puede elegir cualquiera. */
export const MUESTRAS: readonly string[] = [
  'f4f1ea', 'b9bfc6', '6c737c', '2b2b33',
  'b3202a', 'e0641e', 'e0b23c', 'f3e07a',
  '49632f', '4fae5a', '2f8f8a', '6fb4ff',
  '2f5fb8', '6b4596', 'd8578f', '8a5a34',
];

/** Un color por parte, `null` donde se deja el suyo. */
export function coloresDe(hero: string, skin: string): (string | null)[] {
  const partes = VESTUARIO[hero]?.partes ?? [];
  const trozos = isSkin(skin) && skin !== '' ? skin.split('.') : [];
  return partes.map((_, i) => (trozos[i] && trozos[i] !== '-' ? trozos[i]! : null));
}

/** El texto de unos colores; vacío cuando todos son los suyos. */
export function skinDe(colores: readonly (string | null)[]): string {
  return colores.some((c) => c !== null) ? colores.map((c) => c ?? '-').join('.') : '';
}

// ── Lo que ha elegido este jugador ───────────────────────────────────────────

const CLAVE = 'nucleo-eterno.skins.v1';

function guardadas(): Record<string, unknown> {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(CLAVE) ?? '{}');
    return v && typeof v === 'object' ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

export function miSkin(hero: string): string {
  const v = guardadas()[hero];
  // Pasa por las partes de hoy: lo guardado puede ser de una versión con otras.
  return typeof v === 'string' && isSkin(v) ? skinDe(coloresDe(hero, v)) : '';
}

export function guardaSkin(hero: string, skin: string): void {
  try {
    localStorage.setItem(CLAVE, JSON.stringify({ ...guardadas(), [hero]: skin }));
  } catch {
    // En una ventana privada no se recuerda; en esta partida sí se ve.
  }
}
