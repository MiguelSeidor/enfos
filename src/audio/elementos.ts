/**
 * La voz de los elementos, de las reacciones y de las reliquias.
 *
 * Hasta ahora ninguna carta sonaba: el fuego prendía, el hielo sellaba y el
 * rayo saltaba en silencio. Cada elemento tiene aquí su materia, y es lo que
 * los separa de oído:
 *
 * - **Fuego**: aire que se inflama. Un soplo grave que sube y chasquidos de leña.
 * - **Hielo**: vidrio. Notas agudas y secas, y ningún grave.
 * - **Rayo**: rotura. Un chasquido de milésimas y un zumbido áspero detrás.
 * - **Veneno**: líquido. Burbujas que suben de tono, sin ningún golpe.
 * - **Aire**: sólo soplo, filtrado y sin notas (vive en \`windStep\`).
 *
 * Una reacción suena a sus dos elementos a la vez, en vez de tener un sonido
 * nuevo que aprenderse: Fulgor es rotura e inflamación, Superconducción es
 * rotura y vidrio.
 *
 * Todo lo que se repite va bajo y con intervalo mínimo largo. Con cuarenta
 * cuerpos ardiendo lo que se tiene que oír es que hay fuego, no cuarenta.
 */

import { bell, rand, vary, type Voice } from './synth';
import type { Recipe } from './sounds';

// ── Materias ─────────────────────────────────────────────────────────────────

/** Leña: chasquidos sueltos, cada uno en un sitio distinto. */
function crackle(v: Voice, count: number, from: number, length: number, gain: number): void {
  for (let i = 0; i < count; i++) {
    v.noise({
      gain: gain * rand(0.4, 1),
      dur: rand(0.005, 0.018),
      at: from + rand(0, length),
      filter: { type: 'bandpass', freq: rand(1300, 4200), q: 2.2 },
    });
  }
}

/** Aire que prende: el soplo que se hincha y se cierra. */
function whoomp(v: Voice, at: number, gain: number, length: number): void {
  v.noise({
    gain: gain * 0.8,
    attack: length * 0.22,
    dur: length * 0.78,
    at,
    filter: { type: 'lowpass', freq: 2600, to: 160, q: 0.7 },
  });
  v.tone({ freq: vary(105, 80), to: 42, gain: gain * 0.6, attack: 0.02, dur: length * 0.7, at });
}

/** Vidrio: astillas agudas, sin cuerpo. */
function glass(v: Voice, count: number, from: number, length: number, gain: number, low = 2300, high = 5600): void {
  for (let i = 0; i < count; i++) {
    const at = from + rand(0, length);
    const f = rand(low, high);
    v.tone({ freq: f, gain: gain * rand(0.5, 1), dur: rand(0.07, 0.24), at, attack: 0.001 });
    v.tone({ freq: f * 1.51, gain: gain * 0.4, dur: rand(0.04, 0.12), at, attack: 0.001 });
    v.noise({ gain: gain * 1.6, dur: rand(0.004, 0.012), at, filter: { type: 'highpass', freq: 5200 } });
  }
}

/** Rotura: el chasquido y el zumbido que deja. */
function snap(v: Voice, at: number, gain: number): void {
  v.noise({ gain, dur: 0.028, at, attack: 0.0005, filter: { type: 'bandpass', freq: vary(3900, 260), q: 1.2 } });
  v.tone({
    type: 'square',
    freq: vary(148, 160),
    gain: gain * 0.13,
    dur: 0.11,
    at,
    vibrato: { rate: 47, depth: 110 },
    filter: { type: 'bandpass', freq: 2100, q: 1.2 },
  });
}

/** Burbujas: cada una sube de tono mientras revienta. */
function bubbles(v: Voice, count: number, from: number, length: number, gain: number, low = 190, high = 460): void {
  for (let i = 0; i < count; i++) {
    const f = rand(low, high);
    v.tone({
      freq: f,
      to: f * rand(1.7, 2.5),
      glide: 0.05,
      gain: gain * rand(0.6, 1),
      attack: 0.006,
      dur: rand(0.05, 0.09),
      at: from + rand(0, length),
    });
  }
}

// ── Elementos ────────────────────────────────────────────────────────────────

/** Fuego que muerde. Suena de fondo y pocas veces. */
export const emberTick: Recipe = (v) => {
  crackle(v, 5, 0, 0.3, 0.3);
  v.noise({ gain: 0.1, attack: 0.08, dur: 0.3, filter: { type: 'bandpass', freq: 900, to: 420, q: 0.8 } });
};

export const inferno: Recipe = (v) => {
  whoomp(v, 0, 1, 0.75);
  crackle(v, 12, 0.08, 0.7, 0.32);
};

/** El cuerpo se hiela entero: el vidrio que se cierra, hacia arriba. */
export const freeze: Recipe = (v) => {
  for (let i = 0; i < 6; i++) {
    const f = 1500 + i * 420 + rand(-80, 80);
    v.tone({ freq: f, gain: 0.09, dur: 0.12, at: i * 0.024, attack: 0.001 });
  }
  glass(v, 5, 0.02, 0.16, 0.08);
  v.noise({ gain: 0.2, attack: 0.1, dur: 0.12, filter: { type: 'bandpass', freq: 1800, to: 6400, q: 1.8 } });
};

/** Y se rompe: lo mismo, hacia abajo y de golpe. */
export const iceShatter: Recipe = (v) => {
  v.noise({ gain: 0.55, dur: 0.05, attack: 0.001, filter: { type: 'highpass', freq: 2600 } });
  v.tone({ freq: 260, to: 110, gain: 0.3, dur: 0.1 });
  glass(v, 13, 0, 0.38, 0.1, 1700, 6200);
};

export const boltDischarge: Recipe = (v) => {
  snap(v, 0, 0.8);
  if (Math.random() < 0.6) snap(v, rand(0.03, 0.07), 0.4);
};

/** El rayo del Yunque cae del cielo: por eso lleva el trueno que los otros no. */
export const skyBolt: Recipe = (v) => {
  snap(v, 0, 1);
  v.tone({ freq: vary(130, 90), to: 38, gain: 0.8, dur: 0.32 });
  v.noise({ gain: 0.55, attack: 0.02, dur: 0.85, at: 0.03, brown: true, filter: { type: 'lowpass', freq: 520, to: 80 } });
};

export const poisonTick: Recipe = (v) => {
  bubbles(v, 3, 0, 0.26, 0.2);
};

// ── Reacciones ───────────────────────────────────────────────────────────────

/** Combustión: el veneno prende. Burbujas que acaban en llamarada. */
export const combustion: Recipe = (v) => {
  bubbles(v, 4, 0, 0.09, 0.26, 260, 520);
  whoomp(v, 0.07, 0.85, 0.5);
  crackle(v, 6, 0.14, 0.34, 0.26);
};

/** Vapor: agua sobre hierro caliente. */
export const steam: Recipe = (v) => {
  v.noise({ gain: 0.55, attack: 0.015, dur: 0.5, filter: { type: 'bandpass', freq: 6200, to: 2300, q: 0.7 } });
  v.noise({ gain: 0.18, attack: 0.05, dur: 0.4, filter: { type: 'highpass', freq: 7000 } });
};

export const fulgor: Recipe = (v) => {
  snap(v, 0, 1);
  whoomp(v, 0.015, 1, 0.55);
  crackle(v, 7, 0.1, 0.4, 0.26);
};

export const superconduction: Recipe = (v) => {
  snap(v, 0, 0.8);
  snap(v, 0.075, 0.6);
  snap(v, 0.15, 0.45);
  glass(v, 8, 0.02, 0.3, 0.09, 2600, 6400);
};

/** Gangrena: el veneno se queda dentro del hielo. Burbujas sordas y un crujido. */
export const gangrene: Recipe = (v) => {
  bubbles(v, 5, 0, 0.24, 0.26, 120, 260);
  glass(v, 3, 0.05, 0.16, 0.06, 1400, 2600);
  v.tone({ type: 'triangle', freq: 140, to: 92, gain: 0.26, attack: 0.05, dur: 0.4 });
};

/** Corrosión: ácido. Un siseo que burbujea. */
export const corrosion: Recipe = (v) => {
  snap(v, 0, 0.4);
  v.noise({ gain: 0.26, attack: 0.03, dur: 0.42, filter: { type: 'bandpass', freq: 4200, to: 3000, q: 2.4 } });
  bubbles(v, 6, 0.03, 0.3, 0.2, 300, 700);
};

// ── Reliquias y mano ─────────────────────────────────────────────────────────

export const campanario: Recipe = (v) => {
  bell(v, vary(196, 15), 0, 0.3, 2.4);
  v.tone({ freq: 98, gain: 0.35, dur: 0.6 });
};

/** Todo hacia dentro: un soplo al revés que se corta en un golpe sordo. */
export const singularity: Recipe = (v) => {
  v.noise({ gain: 0.5, attack: 0.34, dur: 0.05, filter: { type: 'bandpass', freq: 260, to: 1900, q: 1.6 } });
  v.tone({ freq: 48, to: 130, gain: 0.5, attack: 0.33, dur: 0.05 });
  v.tone({ freq: 120, to: 34, gain: 0.9, dur: 0.5, at: 0.37 });
};

export const gravityNail: Recipe = (v) => {
  v.tone({ freq: 210, to: 62, gain: 0.6, dur: 0.2 });
  v.noise({ gain: 0.22, attack: 0.1, dur: 0.04, filter: { type: 'bandpass', freq: 380, to: 1500, q: 1.6 } });
};

export const souls: Recipe = (v) => {
  const f = vary(520, 160);
  v.tone({ freq: f, to: f * 1.4, gain: 0.14, attack: 0.09, dur: 0.38, vibrato: { rate: 6, depth: 35 } });
  v.noise({ gain: 0.16, attack: 0.1, dur: 0.32, filter: { type: 'bandpass', freq: 1500, to: 2900, q: 2.4 } });
};

/** Una evolución: es lo mejor que le pasa a una mano, y suena a hallazgo. */
export const evolution: Recipe = (v) => {
  [392, 587.33, 783.99, 1174.66].forEach((f, i) => bell(v, f, i * 0.09, 0.13, 1.5));
  v.noise({ gain: 0.12, attack: 0.36, dur: 0.6, filter: { type: 'bandpass', freq: 1400, to: 6400, q: 1.2 } });
  v.tone({ freq: 98, gain: 0.3, attack: 0.02, dur: 0.9, at: 0.27 });
};

// ── Interfaz ─────────────────────────────────────────────────────────────────

/** Botón: madera, corta y baja. Se oye doscientas veces por partida. */
export const click: Recipe = (v) => {
  v.tone({ type: 'triangle', freq: vary(430, 40), to: 260, gain: 0.3, dur: 0.045 });
  v.noise({ gain: 0.14, dur: 0.012, filter: { type: 'bandpass', freq: 2600, q: 2.4 } });
};

/** Se ofrecen cartas: tres naipes que se posan. */
export const cardsDealt: Recipe = (v) => {
  for (let i = 0; i < 3; i++) {
    v.noise({ gain: 0.4, attack: 0.008, dur: 0.055, at: i * 0.075, filter: { type: 'bandpass', freq: 1500 + i * 420, to: 3400, q: 1 } });
    v.tone({ freq: 523.25 * [1, 1.25, 1.5][i]!, gain: 0.07, dur: 0.4, at: i * 0.075 });
  }
};

export const cardTaken: Recipe = (v) => {
  v.noise({ gain: 0.34, dur: 0.05, filter: { type: 'bandpass', freq: 2100, to: 900, q: 1 } });
  bell(v, 659.25, 0.02, 0.12, 0.8);
  bell(v, 987.77, 0.08, 0.09, 0.9);
};

/** No se puede: dos golpes sordos. Sin estridencia, que no es un castigo. */
export const denied: Recipe = (v) => {
  v.tone({ type: 'triangle', freq: 196, to: 150, gain: 0.32, dur: 0.07 });
  v.tone({ type: 'triangle', freq: 165, to: 120, gain: 0.32, dur: 0.1, at: 0.085 });
};

// ── Cartas y reliquias del 24-12-2026 ────────────────────────────────────────

/** Bola de fuego: prende y revienta, más corta que Infierno. */
export const fireball: Recipe = (v) => {
  whoomp(v, 0, 0.9, 0.4);
  crackle(v, 7, 0.05, 0.35, 0.28);
};

/** El frasco: cristal fino primero, líquido después. */
export const flaskBreak: Recipe = (v) => {
  v.noise({ gain: 0.35, dur: 0.03, attack: 0.001, filter: { type: 'highpass', freq: 3200 } });
  glass(v, 6, 0, 0.12, 0.09, 2600, 5200);
  bubbles(v, 6, 0.06, 0.4, 0.24);
};

/** Dosis letal: una burbuja gorda que revienta hacia abajo. */
export const lethalDose: Recipe = (v) => {
  v.tone({ freq: vary(230, 90), to: 62, gain: 0.5, attack: 0.004, dur: 0.24 });
  bubbles(v, 5, 0.04, 0.22, 0.22, 240, 620);
};

/** El segundo golpe: un filo corto, seco. */
export const twinStrike: Recipe = (v) => {
  v.noise({ gain: 0.4, dur: 0.045, attack: 0.001, filter: { type: 'bandpass', freq: vary(3300, 260), to: 1500, q: 1.4 } });
  v.tone({ freq: vary(1500, 160), gain: 0.06, dur: 0.09, attack: 0.001 });
};

/** El disco sale girando: un silbido que sube y baja con cada vuelta. */
export const discThrow: Recipe = (v) => {
  v.noise({ gain: 0.4, attack: 0.05, dur: 0.42, filter: { type: 'bandpass', freq: 900, to: 2400, q: 3 } });
  v.tone({ freq: vary(640, 60), to: 820, gain: 0.08, attack: 0.03, dur: 0.4, vibrato: { rate: 19, depth: 60 } });
};

/** Estrella: golpe grave con campanas encima. */
export const starFall: Recipe = (v) => {
  v.tone({ freq: vary(120, 60), to: 40, gain: 0.8, dur: 0.34 });
  v.noise({ gain: 0.4, dur: 0.16, attack: 0.001, filter: { type: 'lowpass', freq: 2200, to: 300 } });
  for (const [i, f] of [1318, 1760, 2637].entries()) {
    v.tone({ freq: f, gain: 0.09, dur: 0.5, at: 0.02 + i * 0.035, attack: 0.001 });
  }
};

/** Puñetazo de gigante: aire y peso, sin metal. */
export const giantPunch: Recipe = (v) => {
  v.noise({ gain: 0.45, attack: 0.03, dur: 0.1, filter: { type: 'bandpass', freq: 500, to: 1400, q: 0.9 } });
  v.tone({ freq: vary(150, 70), to: 38, gain: 1, dur: 0.3, at: 0.04 });
  v.noise({ gain: 0.5, dur: 0.2, at: 0.04, attack: 0.001, brown: true, filter: { type: 'lowpass', freq: 900, to: 120 } });
};

/** La moneda que gira, cae y se queda de pie. */
export const coinSave: Recipe = (v) => {
  for (const [i, at] of [0, 0.11, 0.2, 0.27, 0.32].entries()) {
    v.tone({ freq: 2093, gain: 0.12 - i * 0.014, dur: 0.3, at, attack: 0.001 });
    v.tone({ freq: 3150, gain: 0.06 - i * 0.007, dur: 0.18, at, attack: 0.001 });
  }
  for (const [i, f] of [392, 523, 659, 784].entries()) {
    v.tone({ freq: f, gain: 0.14, attack: 0.05, dur: 0.9, at: 0.34 + i * 0.05 });
  }
};
