/**
 * Los elementos, las reacciones y las reliquias: su cara. Owner: VFX.
 *
 * Mismo catálogo que `specs.ts` --- se escribe en las mismas tablas --- en otro
 * fichero porque aquel ya tiene casi tres mil líneas. Se importa desde
 * `index.ts` por su efecto, después de `specs.ts`.
 *
 * ## La regla
 *
 * Quitándole el color a la pantalla, cada elemento se tiene que seguir
 * reconociendo. Así que cada uno tiene su forma, su MOVIMIENTO y su ritmo:
 *
 * | Elemento | Forma              | Se mueve                    | Ritmo          |
 * | -------- | ------------------ | --------------------------- | -------------- |
 * | fuego    | lenguas y ascuas   | sube lamiendo               | continuo       |
 * | rayo     | líneas quebradas   | salta de cuerpo a cuerpo    | a chasquidos   |
 * | hielo    | aristas, agujas    | quieto; se quiebra y cae    | seco           |
 * | veneno   | humo y burbujas    | rezuma, oscurece            | lento          |
 * | aire     | arcos de corriente | gira y barre                | una pasada     |
 *
 * Y la del suelo, que es del dueño: en el suelo solo se dibuja lo que cae al
 * suelo. Aquí solo lo tocan los acentos de las auras y la campana, que son
 * áreas de verdad, y nada más.
 */

import { GSHAPE } from './ground';
import { BLEND_SOFT, type BurstSpec } from './quads';
import { BEAMS, EFFECTS, PROJECTILES, estallido, fogonazo, hoguera, lin, out, pop, sustain } from './specs';
import { DECAL, SPRITE } from './sprites';

// ── Piezas ───────────────────────────────────────────────────────────────────

/** Lenguas de fuego. `stretch` las pone de pie: se alinean con su subida. */
const llamas = (count: number, o: Partial<BurstSpec> = {}): BurstSpec => ({
  count,
  layer: SPRITE.flame,
  ring: 0.6,
  ringJitter: 0.3,
  y: 0.3,
  yJitter: 1,
  speed: [0.02, 0.25],
  rise: [1.3, 2.7],
  swirl: [-0.5, 0.5],
  size: [0.55, 0.95],
  sizeEnd: 0.4,
  life: [0.4, 0.72],
  color: 0xffa234,
  colorEnd: 0xc42a08,
  intensity: 1.05,
  intensityEnd: 0.25,
  stretch: 0.35,
  alpha: 0.8,
  fadeIn: 0.2,
  decay: 1.1,
  ...o,
});

const ascuas = (count: number, o: Partial<BurstSpec> = {}): BurstSpec => ({
  count,
  layer: SPRITE.ember,
  ring: 0.55,
  ringJitter: 0.6,
  y: 0.5,
  yJitter: 0.7,
  speed: [0.3, 1.1],
  rise: [1.6, 3.6],
  swirl: [-1, 1],
  size: [0.11, 0.22],
  sizeEnd: 0.35,
  life: [0.5, 1],
  color: 0xffbe6a,
  colorEnd: 0x7a1e0c,
  intensity: 1.4,
  intensityEnd: 0.05,
  drag: 0.9,
  decay: 1,
  ...o,
});

/** Un trazo quebrado que está dos o tres fotogramas. */
const chasquido = (count: number, o: Partial<BurstSpec> = {}): BurstSpec => ({
  count,
  layer: SPRITE.bolt,
  ring: 0.7,
  ringJitter: 0.4,
  y: 0.4,
  yJitter: 1.4,
  size: [0.8, 1.3],
  sizeEnd: 1.1,
  life: [0.07, 0.15],
  // Amarillo, que es su color en las cartas. En blanco azulado se confundía
  // con el hielo en cuanto había seis cuerpos juntos.
  // Limón y no ámbar: el ámbar a esta distancia se lee como una chispa de fuego.
  color: 0xfff066,
  colorEnd: 0xe6cc1a,
  intensity: 1.45,
  intensityEnd: 0.4,
  fadeIn: 0.02,
  decay: 0.8,
  ...o,
});

/** Esquirlas duras que caen de verdad: el hielo pesa. */
const esquirlas = (count: number, o: Partial<BurstSpec> = {}): BurstSpec => ({
  count,
  layer: SPRITE.shard,
  ring: 0.2,
  ringJitter: 0.3,
  y: 0.7,
  yJitter: 0.7,
  speed: [2.6, 6.2],
  rise: [1.6, 4.4],
  size: [0.16, 0.34],
  sizeEnd: 0.8,
  life: [0.4, 0.75],
  color: 0xa9e2ff,
  colorEnd: 0x2f86cc,
  intensity: 1.25,
  intensityEnd: 0.45,
  gravity: -13,
  spin: [-9, 9],
  decay: 1.2,
  ...o,
});

const burbujas = (count: number, o: Partial<BurstSpec> = {}): BurstSpec => ({
  count,
  layer: SPRITE.bubble,
  ring: 0.65,
  ringJitter: 0.4,
  y: 0.25,
  yJitter: 1.2,
  speed: [0.05, 0.3],
  rise: [0.5, 1.3],
  swirl: [-0.4, 0.4],
  size: [0.18, 0.36],
  sizeEnd: 1.4,
  life: [0.45, 0.9],
  color: 0xa6e04a,
  colorEnd: 0x4e7a1e,
  intensity: 0.95,
  intensityEnd: 0.5,
  fadeIn: 0.15,
  // Una burbuja no se apaga: está entera y de repente ya no está.
  decay: 0.35,
  alpha: 0.85,
  ...o,
});

const humo = (color: number, colorEnd: number, count: number, o: Partial<BurstSpec> = {}): BurstSpec => ({
  count,
  layer: SPRITE.smoke,
  blend: BLEND_SOFT,
  ring: 0.5,
  ringJitter: 0.5,
  y: 0.5,
  yJitter: 1.1,
  speed: [0.3, 1.2],
  rise: [0.8, 1.8],
  swirl: [-0.4, 0.4],
  size: [0.5, 0.9],
  sizeEnd: 2.3,
  life: [0.6, 1.1],
  color,
  colorEnd,
  intensity: 1,
  intensityEnd: 0.5,
  drag: 1.8,
  spin: [-0.6, 0.6],
  alpha: 0.55,
  fadeIn: 0.12,
  decay: 1,
  ...o,
});

/** Arcos de corriente: medias lunas que giran sobre sí mismas y barren. */
const corrientes = (count: number, o: Partial<BurstSpec> = {}): BurstSpec => ({
  count,
  layer: SPRITE.wind,
  ring: 0.35,
  ringJitter: 0.35,
  y: 0.3,
  yJitter: 1.3,
  speed: [0.6, 1.6],
  rise: [0.4, 1.4],
  swirl: [3.4, 5.6],
  size: [0.7, 1.25],
  sizeEnd: 1.7,
  life: [0.26, 0.48],
  color: 0xe4f7ec,
  colorEnd: 0x8fc8b4,
  intensity: 0.85,
  intensityEnd: 0.3,
  drag: 2.4,
  spin: [7, 12],
  alpha: 0.6,
  fadeIn: 0.12,
  decay: 1.1,
  ...o,
});

const destello = (color: number, size: number, intensity = 1.6, life = 0.16): BurstSpec => ({
  count: 1,
  layer: SPRITE.flare,
  y: 0.85,
  size: [size, size],
  sizeEnd: 1.4,
  life: [life, life],
  color,
  intensity,
  intensityEnd: 0,
  fadeIn: 0.06,
});

// ── Estados sobre un cuerpo ──────────────────────────────────────────────────

/** Un cuerpo que arde. Repetido cada medio segundo mientras dure la Yesca. */
EFFECTS['elem.fuego'] = {
  // Una hoguera que va con él, y no siete lenguas que se quedan donde estuvo.
  films: [hoguera(1, { ring: 0.1, ringJitter: 0.3 })],
  bursts: [llamas(7, { plain: true }), ascuas(3)],
};

// ── Golpes por elemento ──────────────────────────────────────────────────────

EFFECTS['hit.fire'] = {
  bursts: [
    llamas(3, { speed: [0.8, 2.4], rise: [1.4, 3], size: [0.28, 0.48], life: [0.2, 0.36] }),
    ascuas(4, { speed: [1.4, 3.4], life: [0.25, 0.5] }),
  ],
};

EFFECTS['hit.poison'] = {
  bursts: [
    burbujas(4, { speed: [0.6, 1.8], rise: [0.8, 2], life: [0.25, 0.5] }),
    humo(0x93a66a, 0x1d2412, 2, { life: [0.35, 0.6], size: [0.35, 0.6], alpha: 0.5 }),
  ],
};

/** Lo que una reliquia fundida deja en el cuerpo que toca. */
EFFECTS['toque.fuego'] = {
  films: [hoguera(1, { ring: 0, size: [1.5, 1.9], life: [0.35, 0.5], rise: [0.5, 1] })],
  bursts: [llamas(6, { size: [0.4, 0.7], plain: true }), ascuas(5)],
};
EFFECTS['toque.hielo'] = { bursts: [esquirlas(7, { speed: [1.4, 3.4], size: [0.12, 0.24] })] };
EFFECTS['toque.rayo'] = { bursts: [chasquido(5), chasquido(4, { at: 0.11 })] };
EFFECTS['toque.veneno'] = { bursts: [burbujas(6), humo(0x93a66a, 0x1d2412, 3)] };

// ── Muertes ──────────────────────────────────────────────────────────────────
//
// El último golpe decide cómo cae un cuerpo. Cortas y baratas: en el tramo
// final muere una docena por segundo.

EFFECTS['death.fuego'] = {
  films: [hoguera(1, { ring: 0, size: [2.4, 3], sizeEnd: 1.15, life: [0.5, 0.7], rise: [0.6, 1.2], fadeIn: 0.08 })],
  bursts: [
    llamas(6, { rise: [1.8, 3.6], size: [0.45, 0.8], plain: true }),
    ascuas(8, { rise: [2.4, 5], life: [0.6, 1.2] }),
    humo(0x4a3a30, 0x15100d, 3, { at: 0.12, rise: [1.2, 2.4] }),
  ],
};
EFFECTS['death.hielo'] = {
  bursts: [
    esquirlas(12),
    humo(0xe6f6ff, 0x9fc4d8, 2, { life: [0.35, 0.6], rise: [0.2, 0.7], alpha: 0.4 }),
  ],
};
EFFECTS['death.rayo'] = {
  bursts: [
    chasquido(6, { size: [0.7, 1.1] }),
    chasquido(5, { at: 0.09, y: 0.2 }),
    humo(0x3a4250, 0x14171d, 2, { at: 0.12, life: [0.5, 0.8] }),
  ],
};
EFFECTS['death.veneno'] = {
  bursts: [
    burbujas(9, { speed: [0.4, 1.6], rise: [0.8, 2.4], size: [0.16, 0.34] }),
    humo(0xa9b68c, 0x191d12, 5, { size: [0.6, 1.1] }),
  ],
};

// ── Fuego ────────────────────────────────────────────────────────────────────

/** Infierno: la quemadura entera, de golpe y hacia fuera. */
EFFECTS['elem.fuego.infierno'] = {
  films: [
    estallido(1, { size: [1.25, 1.4], scaled: true, life: [0.7, 0.85], front: 0.8, alpha: 0.9 }),
    fogonazo(6, { at: 0.05, ring: 0.5, ringJitter: 0.2, size: [0.5, 0.7], scaled: true, speed: [1.5, 3.4], drag: 2.4, life: [0.4, 0.6] }),
  ],
  bursts: [
    destello(0xffd9a0, 1.5),
    llamas(16, {
      plain: true,
      ring: 0.2,
      speed: [3.6, 8],
      rise: [2.6, 5.6],
      y: 0.1,
      yJitter: 0.4,
      size: [0.9, 1.6],
      life: [0.3, 0.55],
      drag: 3.6,
      stretch: 0.45,
    }),
    ascuas(12, { speed: [2.5, 6.5], rise: [2, 5.5], drag: 1.6 }),
    humo(0x4a3528, 0x120d0a, 5, { at: 0.14, speed: [1.5, 3.4], size: [0.9, 1.6], plain: true }),
  ],
};

// ── Rayo ─────────────────────────────────────────────────────────────────────

// La descarga ya existía y eran rayas sueltas pegadas al cuerpo, que las
// tapaba. Se le añaden los trazos quebrados por fuera y en dos chasquidos.
EFFECTS['elem.rayo.descarga']!.bursts!.push(chasquido(5), chasquido(4, { at: 0.09 }));

// ── Hielo ────────────────────────────────────────────────────────────────────

/** Carámbano: el bloque se quiebra. Aristas a todas partes, y pesan. */
EFFECTS['elem.hielo.carambano'] = {
  bursts: [
    destello(0xdff6ff, 1, 1.4, 0.12),
    esquirlas(18, { speed: [4, 9.5], size: [0.2, 0.46] }),
    esquirlas(8, { layer: SPRITE.streak, speed: [6, 12], rise: [0.4, 2.4], stretch: 2.2, life: [0.14, 0.26], gravity: -4 }),
    humo(0xeaf7ff, 0xa9cce0, 4, { speed: [2, 4.4], rise: [0.1, 0.6], y: 0.2, alpha: 0.4, drag: 3 }),
  ],
};

// ── Reacciones ───────────────────────────────────────────────────────────────

/** Fulgor, fuego + rayo: una descarga que prende. Trazos dentro, llama fuera. */
EFFECTS['rx.fulgor'] = {
  // Bolas pequeñas hacia fuera y ninguna en medio: salta varias veces por
  // segundo, y lo que hay dentro tiene que seguir viéndose.
  films: [fogonazo(6, { at: 0.04, ring: 0.12, speed: [6, 11], drag: 3.2 })],
  bursts: [
    destello(0xfff2c8, 1, 1.9),
    chasquido(9, { ring: 0.16, ringJitter: 0.4, size: [0.9, 1.6], color: 0xfff6d0, colorEnd: 0xffa040 }),
    chasquido(8, { at: 0.08, ring: 0.42, ringJitter: 0.4, size: [0.7, 1.2], color: 0xfff6d0, colorEnd: 0xff8a2a }),
    llamas(12, { plain: true, at: 0.05, ring: 0.15, speed: [5, 10], rise: [2.4, 5], y: 0.1, yJitter: 0.4, size: [0.8, 1.4], drag: 3.6, stretch: 0.5, life: [0.28, 0.48] }),
    ascuas(9, { at: 0.08, ring: 0.3, speed: [2, 5], rise: [1.6, 4.4] }),
  ],
  shake: [0.12, 0.14],
};

/** Combustión, fuego + veneno: el gas prende. Columna verde que se hace fuego. */
EFFECTS['rx.combustion'] = {
  films: [
    fogonazo(1, { at: 0.1, size: [2.8, 3.2], fire: 0xd8ff50, smoke: 0x6a7a34, life: [0.4, 0.5], heat: 0.45, heatEnd: 0.7 }),
    hoguera(2, { at: 0.18, ring: 0.3, size: [2, 2.6], life: [0.45, 0.65], rise: [0.8, 1.6] }),
  ],
  bursts: [
    burbujas(8, { ring: 0.4, converge: true, life: [0.12, 0.16], size: [0.2, 0.34] }),
    { ...destello(0xf4ffb0, 1.1), at: 0.1 },
    llamas(9, { plain: true, at: 0.1, rise: [3.4, 6.8], ring: 0.45, size: [0.8, 1.4], color: 0xd8f05a, colorEnd: 0xff6a18, stretch: 0.8 }),
    llamas(7, { plain: true, at: 0.2, rise: [2.2, 4.4], ring: 0.45, size: [0.8, 1.3] }),
    humo(0x5a6238, 0x14160c, 5, { plain: true, at: 0.24, rise: [1.8, 3.4], size: [0.7, 1.3] }),
  ],
  shake: [0.06, 0.1],
};

/** Superconducción, hielo + rayo: el arco corre por dentro del bloque. */
EFFECTS['rx.superconduccion'] = {
  bursts: [
    destello(0xe8f8ff, 0.9, 1.8, 0.12),
    chasquido(6, { colorEnd: 0x58e0ff }),
    chasquido(5, { at: 0.08, colorEnd: 0x58e0ff }),
    chasquido(4, { at: 0.17, colorEnd: 0x58e0ff }),
    esquirlas(9, { at: 0.04, ring: 0.6, size: [0.24, 0.46], speed: [0.1, 0.4], rise: [1.6, 2.8], gravity: 0.3, drag: 4, spin: [-1, 1], life: [0.5, 0.85] }),
  ],
  shake: [0.05, 0.1],
};

/** Gangrena, hielo + veneno: se cristaliza lo podrido. Agujas negras y verdes. */
EFFECTS['rx.gangrena'] = {
  bursts: [
    esquirlas(9, {
      ring: 0.6,
      size: [0.24, 0.46],
      speed: [0.2, 0.7],
      rise: [1.1, 2.2],
      gravity: 0.2,
      drag: 4,
      spin: [-1.2, 1.2],
      color: 0xb8e88a,
      colorEnd: 0x2c4a22,
      intensity: 1.1,
      life: [0.5, 0.9],
    }),
    humo(0xa9b68c, 0x10140c, 7, { rise: [0.3, 1], size: [0.6, 1], alpha: 0.75, life: [0.8, 1.3] }),
    burbujas(5),
  ],
};

/** Corrosión, rayo + veneno: el arco lleva el veneno puesto. */
EFFECTS['rx.corrosion'] = {
  bursts: [
    chasquido(6, { color: 0xf0ffc4, colorEnd: 0x7cc832 }),
    chasquido(4, { at: 0.09, color: 0xf0ffc4, colorEnd: 0x7cc832 }),
    burbujas(6, { speed: [0.5, 1.4], rise: [0.9, 2.2] }),
    humo(0x93a66a, 0x1d2412, 2),
  ],
};

// ── Hojas del Sudario, teñidas por el elemento que llevan ────────────────────

const filo = (color: number, colorEnd: number): BurstSpec => ({
  count: 1,
  layer: SPRITE.shard,
  y: 1.15,
  size: [0.78, 0.78],
  sizeEnd: 0.92,
  life: [0.22, 0.22],
  color,
  colorEnd,
  intensity: 1.6,
  intensityEnd: 0.35,
  spin: [-6, 6],
  decay: 1.4,
});

EFFECTS['draft.blade.fuego'] = {
  bursts: [
    filo(0xffd08a, 0xff5a18),
    llamas(1, { ring: 0, ringJitter: 0.15, y: 1, yJitter: 0.2, size: [0.4, 0.55], life: [0.22, 0.34] }),
  ],
};
EFFECTS['draft.blade.hielo'] = {
  bursts: [
    filo(0xf0fbff, 0x6ab6e4),
    esquirlas(1, { ring: 0, y: 1.1, yJitter: 0.1, speed: [0, 0.5], rise: [0, 0.3], size: [0.1, 0.17], life: [0.3, 0.45] }),
  ],
};
EFFECTS['draft.blade.rayo'] = {
  bursts: [filo(0xfff8bc, 0xe0c826), chasquido(1, { ring: 0, ringJitter: 0.2, y: 1, yJitter: 0.3, size: [0.34, 0.55] })],
};
EFFECTS['draft.blade.veneno'] = {
  bursts: [
    filo(0xdcf5a0, 0x5c8f22),
    humo(0x93a66a, 0x1d2412, 1, { ring: 0, y: 1, yJitter: 0.2, size: [0.28, 0.4], life: [0.3, 0.45], rise: [0, 0.3], alpha: 0.5 }),
  ],
};

// ── Acentos de un aura ───────────────────────────────────────────────────────
//
// Encima del aura de la reliquia, uno por elemento fundido. Se repiten cada
// medio segundo y viven uno: `sustain` hace que la suma sea constante. Todo
// ocurre en el BORDE, que es donde el aura no tiene ya nada dibujado, y por
// eso cuatro a la vez se siguen leyendo.

EFFECTS['acento.fuego'] = {
  films: [hoguera(9, { ring: 0.94, ringJitter: 0.08, size: [1.4, 1.9], life: [0.6, 0.85], front: 0 })],
  bursts: [llamas(9, { plain: true, ring: 0.94, ringJitter: 0.08, y: 0.05, yJitter: 0.15, size: [0.5, 0.85], rise: [0.9, 1.8], life: [0.5, 0.85] })],
};
EFFECTS['acento.hielo'] = {
  ground: [
    {
      shape: GSHAPE.crystal,
      color: 0x7fd4ff,
      intensity: 0.85,
      life: 1,
      size: 1,
      alpha: sustain(0.28),
      p0: 0.9,
      p1: 0.09,
      p2: 0.5,
      yaw: 0,
    },
  ],
  bursts: [
    esquirlas(5, {
      ring: 0.92,
      ringJitter: 0.1,
      y: 0.05,
      yJitter: 0.1,
      speed: [0, 0.05],
      rise: [0.25, 0.7],
      gravity: 0,
      spin: [-0.5, 0.5],
      size: [0.18, 0.34],
      life: [0.7, 1.1],
      intensity: 1.1,
    }),
  ],
};
EFFECTS['acento.rayo'] = {
  bursts: [0, 0.13, 0.27, 0.39].map((at) =>
    chasquido(3, { at, ring: 0.93, ringJitter: 0.1, y: 0.15, yJitter: 0.4, size: [0.7, 1.2] }),
  ),
};
EFFECTS['acento.veneno'] = {
  bursts: [
    humo(0x8d9c6a, 0x161a0f, 7, {
      ring: 0.85,
      ringJitter: 0.25,
      y: 0.05,
      yJitter: 0.2,
      rise: [0.15, 0.5],
      size: [0.6, 1],
      life: [0.9, 1.4],
      alpha: 0.5,
    }),
    burbujas(4, { ring: 0.85, ringJitter: 0.25, y: 0.1, yJitter: 0.3 }),
  ],
};

// ── Reliquias ────────────────────────────────────────────────────────────────

/** Campanario: una nota de bronce que se abre hasta donde alcanza. */
EFFECTS['relic.campana'] = {
  ground: [
    {
      shape: GSHAPE.ring,
      color: 0xe0a85a,
      intensity: 0.95,
      life: 0.75,
      size: 1,
      alpha: pop(0.1, 1.4, 0.6),
      p0: out(0.05, 0.97),
      p1: (t) => 0.02 + 0.09 * (1 - t),
      p2: 1,
    },
    {
      shape: GSHAPE.ring,
      color: 0xffd9a0,
      intensity: 0.85,
      life: 0.8,
      at: 0.16,
      size: 1,
      alpha: pop(0.1, 1.6, 0.36),
      p0: out(0.05, 0.94),
      p1: (t) => 0.015 + 0.05 * (1 - t),
      p2: 1,
    },
  ],
  bursts: [
    {
      count: 14,
      layer: SPRITE.dust,
      blend: BLEND_SOFT,
      ring: 0.1,
      y: 0.2,
      yJitter: 0.4,
      speed: [8, 13],
      rise: [0.2, 0.9],
      size: [0.6, 1.1],
      sizeEnd: 2,
      life: [0.45, 0.75],
      color: 0xc8a878,
      colorEnd: 0x8a7354,
      intensity: 0.9,
      intensityEnd: 0.4,
      drag: 2.2,
      alpha: 0.4,
      decay: 1,
    },
  ],
};

/** Clavo de gravedad: lo que tira de un cuerpo es un hueco, no una luz. */
EFFECTS['relic.clavo'] = {
  bursts: [
    {
      count: 10,
      layer: SPRITE.streak,
      ring: 0.95,
      ringJitter: 0.3,
      y: 0.6,
      yJitter: 0.8,
      converge: true,
      size: [0.16, 0.28],
      sizeEnd: 0.4,
      life: [0.18, 0.28],
      color: 0xd9b8ff,
      colorEnd: 0x6a34b8,
      intensity: 1.4,
      stretch: 1.8,
    },
    humo(0x4a3868, 0x100a1c, 3, { life: [0.4, 0.6], alpha: 0.6 }),
  ],
};

EFFECTS['relic.singularidad'] = {
  ground: [
    {
      shape: GSHAPE.spiral,
      color: 0x9a5cf0,
      intensity: 0.85,
      life: 0.8,
      size: 1,
      alpha: pop(0.25, 1.5, 0.5),
      // Brazos, vueltas y fuerza: tres brazos que se cierran.
      p0: 3,
      p1: lin(5, 14),
      p2: 0.9,
      spin: 5,
    },
  ],
  bursts: [
    {
      count: 26,
      layer: SPRITE.streak,
      ring: 1.4,
      ringJitter: 0.7,
      y: 0.4,
      yJitter: 1.4,
      converge: true,
      swirl: [2.5, 5],
      size: [0.2, 0.36],
      sizeEnd: 0.4,
      life: [0.3, 0.46],
      color: 0xe0c4ff,
      colorEnd: 0x6a34b8,
      intensity: 1.5,
      stretch: 2,
    },
    { ...destello(0xd9b0ff, 1.1), at: 0.34 },
    humo(0x4a3868, 0x100a1c, 6, { at: 0.3, speed: [1, 2.6] }),
  ],
  shake: [{ intensity: 0.3, duration: 0.22, at: 0.34 }],
};

/** Fuelle de ánimas: algo se levanta del suelo. */
EFFECTS['relic.animas'] = {
  bursts: [
    humo(0x9fd8c8, 0x1c3a38, 6, { ring: 0.35, y: 0.05, yJitter: 0.2, rise: [1.4, 2.8], life: [0.6, 1] }),
    {
      count: 7,
      layer: SPRITE.spark,
      ring: 0.35,
      ringJitter: 0.3,
      y: 0.05,
      yJitter: 0.2,
      rise: [2, 4],
      swirl: [1, 2.4],
      size: [0.12, 0.22],
      sizeEnd: 0.3,
      life: [0.5, 0.85],
      color: 0xc8ffee,
      colorEnd: 0x2c8a78,
      intensity: 1.3,
      intensityEnd: 0.1,
      stretch: 1,
    },
  ],
};

/** Luto: del que cae sale una sombra que alcanza a los de al lado. */
EFFECTS['draft.luto'] = {
  films: [estallido(1, { size: [2.1, 2.5], life: [0.5, 0.65], fire: 0xb892ff, smoke: 0x4a3860, heat: 0.6, heatEnd: 0.6, front: 0.4 })],
  bursts: [
    humo(0x8a6ab0, 0x140c20, 6, { plain: true, ring: 0.1, y: 0.3, speed: [2.6, 5.2], rise: [0.3, 1], drag: 3, size: [0.5, 0.85], life: [0.4, 0.7] }),
    {
      count: 5,
      layer: SPRITE.streak,
      ring: 0.1,
      y: 0.7,
      yJitter: 0.4,
      speed: [4, 7.5],
      size: [0.16, 0.26],
      sizeEnd: 0.4,
      life: [0.16, 0.28],
      color: 0xd8b8ff,
      colorEnd: 0x5a2c96,
      intensity: 1.2,
      stretch: 1.8,
      drag: 2,
    },
  ],
};

/** Espejo roto: la copia sale de entre cristales. */
EFFECTS['draft.espejo'] = {
  bursts: [
    esquirlas(9, {
      ring: 0.7,
      ringJitter: 0.2,
      converge: true,
      gravity: 0,
      rise: [0, 0.4],
      life: [0.16, 0.24],
      color: 0xffffff,
      colorEnd: 0xb8a8ff,
      size: [0.2, 0.38],
    }),
    { ...destello(0xe8e0ff, 1, 1.5, 0.14), at: 0.18 },
    esquirlas(8, { at: 0.18, speed: [2, 4.6], color: 0xf4f0ff, colorEnd: 0x8f7ae0, size: [0.12, 0.26] }),
  ],
};

/** Una evolución: lo que la partida entera estaba esperando. */
EFFECTS['draft.evolucion'] = {
  ground: [
    {
      shape: GSHAPE.starburst,
      color: 0xffcf72,
      intensity: 0.95,
      life: 1.1,
      size: 1.1,
      alpha: pop(0.14, 1.6, 0.6),
      // Radios, lo finos que son, y la luz del centro.
      p0: 14,
      p1: 9,
      p2: 0.35,
      spin: 0.5,
    },
  ],
  bursts: [
    destello(0xfff2cc, 1.1, 1.8, 0.24),
    {
      count: 30,
      layer: SPRITE.streak,
      ring: 0.45,
      ringJitter: 0.25,
      y: 0,
      yJitter: 0.6,
      rise: [5, 11],
      swirl: [1.5, 3.5],
      size: [0.18, 0.34],
      sizeEnd: 0.3,
      life: [0.5, 1],
      color: 0xfff0c4,
      colorEnd: 0xd8902c,
      intensity: 1.5,
      intensityEnd: 0.05,
      stretch: 2.4,
      drag: 1.2,
    },
    ascuas(16, { ring: 0.5, rise: [1.2, 3.4], life: [1, 1.9], color: 0xffe2a4, colorEnd: 0xa8661c }),
  ],
  shake: [{ intensity: 0.25, duration: 0.3 }],
};

// ── Aire ─────────────────────────────────────────────────────────────────────

/**
 * Paso del viento. Se llamaba así y era una bocanada de polvo verde.
 *
 * Aire es lo único que no se ve, así que se dibuja lo que arrastra: arcos que
 * giran y una racha rasante. Sin anillo en el suelo: nada cae ahí.
 */
EFFECTS['impact.dash'] = {
  bursts: [
    corrientes(7),
    corrientes(5, { at: 0.07, y: 0.7, yJitter: 1.2, size: [0.5, 0.95] }),
    {
      count: 8,
      layer: SPRITE.streak,
      ring: 0.4,
      ringJitter: 0.5,
      y: 0.2,
      yJitter: 1.1,
      speed: [2.6, 5.4],
      swirl: [2, 4],
      size: [0.14, 0.24],
      sizeEnd: 0.4,
      life: [0.16, 0.3],
      color: 0xf0fff6,
      colorEnd: 0x9fd6c0,
      intensity: 0.95,
      stretch: 2.8,
      drag: 2.4,
      alpha: 0.7,
    },
    {
      count: 5,
      layer: SPRITE.dust,
      blend: BLEND_SOFT,
      ring: 0.35,
      y: 0.15,
      yJitter: 0.3,
      speed: [1.4, 3.2],
      swirl: [1.4, 2.6],
      size: [0.5, 0.9],
      sizeEnd: 1.9,
      life: [0.35, 0.6],
      color: 0x9fb597,
      intensity: 0.5,
      intensityEnd: 0.16,
      drag: 3,
      alpha: 0.32,
    },
  ],
};

/** La trampa que salta: cuerdas tensas hacia el centro, no un golpe de maza. */
EFFECTS['talon.red'] = {
  ground: [
    {
      shape: GSHAPE.glow,
      color: 0x24341c,
      intensity: 0.9,
      life: 1.8,
      size: 1,
      alpha: (t) => 0.34 * (1 - t),
      p0: 1.6,
      soft: true,
      decalLayer: DECAL.grain,
    },
  ],
  bursts: [
    {
      count: 14,
      layer: SPRITE.streak,
      ring: 1,
      ringJitter: 0.1,
      y: 0.1,
      yJitter: 0.4,
      converge: true,
      rise: [1.2, 2.4],
      size: [0.18, 0.3],
      sizeEnd: 0.6,
      life: [0.16, 0.22],
      color: 0xe8f4c8,
      colorEnd: 0x7c9a54,
      intensity: 1.3,
      stretch: 3,
    },
    {
      count: 9,
      layer: SPRITE.dust,
      blend: BLEND_SOFT,
      at: 0.14,
      ring: 0.4,
      ringJitter: 0.4,
      y: 0.15,
      speed: [1, 2.6],
      rise: [0.6, 1.8],
      size: [0.6, 1.1],
      sizeEnd: 2,
      life: [0.4, 0.75],
      color: 0xa89c78,
      intensity: 0.8,
      intensityEnd: 0.3,
      drag: 2.6,
      alpha: 0.45,
      decay: 1,
    },
  ],
};

// ── Haces y proyectiles ──────────────────────────────────────────────────────

/** El salto de una descarga. Menos codos que el rayo de la Oráculo: van varios. */
BEAMS['beam.arco'] = {
  ...BEAMS['beam.lightning']!,
  widthFrom: 0.1,
  widthTo: 0.06,
  sparkRate: 0,
  jagged: 4,
  jitter: 0.13,
  color: 0xecd324,
  coreColor: 0xfffbc4,
  intensity: 1.2,
};
BEAMS['beam.arcoFrio'] = { ...BEAMS['beam.arco']!, color: 0x4fd8f0, coreColor: 0xe8ffff };
BEAMS['beam.veneno'] = {
  ...BEAMS['beam.arco']!,
  color: 0x7cc832,
  coreColor: 0xe6ffb0,
  intensity: 1.25,
  widthFrom: 0.13,
};
/** Tensa y oscura, y más ancha en el cuerpo del que tira. */
BEAMS['beam.gravedad'] = {
  color: 0x7a3ad0,
  coreColor: 0xd9b8ff,
  intensity: 1.05,
  widthFrom: 0.07,
  widthTo: 0.24,
  scroll: -6,
  sparkRate: 0,
  sparkColor: 0xd9b8ff,
  height: 0.9,
};

PROJECTILES['shot.hoja'] = {
  layer: SPRITE.shard,
  color: 0xffeec4,
  colorTrail: 0xffcf72,
  intensity: 1.7,
  size: 0.72,
  stretch: 0.6,
  speed: 30,
  arc: 0,
  trailStep: 0.3,
  trailLife: [0.1, 0.18],
  trailSize: [0.2, 0.32],
  trailJitter: 0.04,
  trailLayer: SPRITE.streak,
  impact: 'hit.pierce',
  spin: 18,
};

// ── Cartas y reliquias del 24-12-2026 ────────────────────────────────────────
//
// Las que actúan solas. Cada una se tiene que reconocer sin leer nada: una
// bola que vuela y revienta, una lanza que atraviesa, un frasco que se rompe,
// un disco que va y vuelve, una estrella que cae, un puñetazo.

PROJECTILES['shot.bola'] = {
  layer: SPRITE.flare,
  color: 0xffe2a0,
  colorTrail: 0xff7a22,
  intensity: 1.7,
  size: 1.05,
  stretch: 0.5,
  speed: 22,
  arc: 1.1,
  trailStep: 0.2,
  trailLife: [0.24, 0.46],
  trailSize: [0.42, 0.72],
  trailJitter: 0.14,
  trailLayer: SPRITE.flame,
  impact: 'toque.fuego',
  halo: { size: 2, color: 0xff5a18, intensity: 0.9, layer: SPRITE.smoke, stretch: 0.5 },
};

/** Bola de fuego: revienta donde llega. Más corta que Infierno, y más baja. */
EFFECTS['card.bola'] = {
  films: [
    estallido(1, { size: [2.8, 3.2], life: [0.65, 0.8], front: 0.6, alpha: 0.9 }),
    fogonazo(4, { at: 0.04, ring: 0.4, speed: [1, 2.4], drag: 2 }),
  ],
  bursts: [
    destello(0xffe0a8, 1.3, 1.7, 0.14),
    llamas(12, {
      plain: true,
      ring: 0.12,
      speed: [3, 6.4],
      rise: [1.8, 4],
      y: 0.2,
      yJitter: 0.5,
      size: [0.7, 1.2],
      life: [0.24, 0.44],
      drag: 3.4,
      stretch: 0.4,
    }),
    ascuas(9, { ring: 0.12, speed: [2.4, 5.6], rise: [1.6, 4.4], drag: 1.6 }),
    humo(0x4a3528, 0x120d0a, 3, { plain: true, at: 0.1, speed: [1, 2.4], size: [0.7, 1.2], alpha: 0.45 }),
  ],
};

/** Estela de ascuas: fuego bajo, de verdad en el suelo. Se repite por tramo. */
EFFECTS['card.estela'] = {
  films: [hoguera(2, { ring: 0.4, ringJitter: 0.6, size: [1.4, 2], life: [0.6, 0.85], front: 0.2 })],
  bursts: [
    llamas(6, { plain: true, ring: 0.42, ringJitter: 0.6, y: 0, yJitter: 0.1, size: [0.6, 1.05], rise: [0.7, 1.5], life: [0.55, 0.85] }),
    ascuas(1, { ring: 0.4, y: 0.1, yJitter: 0.2, rise: [1, 2.2] }),
  ],
};

PROJECTILES['shot.lanza'] = {
  layer: SPRITE.shard,
  color: 0xeafaff,
  colorTrail: 0x7cc8f4,
  intensity: 1.55,
  size: 1.15,
  stretch: 3.2,
  speed: 34,
  arc: 0,
  trailStep: 0.24,
  trailLife: [0.22, 0.42],
  trailSize: [0.2, 0.38],
  trailJitter: 0.18,
  trailLayer: SPRITE.shard,
  impact: 'toque.hielo',
  halo: { size: 1.7, color: 0x3f9ede, intensity: 0.7, layer: SPRITE.streak, stretch: 3 },
};

/**
 * Coraza de hielo: placas de pie alrededor del cuerpo, casi quietas.
 *
 * Se repite cada medio segundo y vive uno, como los acentos: lo que se ve es
 * que siguen ahí, no que aparecen.
 */
EFFECTS['card.coraza'] = {
  bursts: [
    esquirlas(7, {
      ring: 0.78,
      ringJitter: 0.08,
      y: 0.55,
      yJitter: 0.9,
      speed: [0, 0.02],
      rise: [0, 0.06],
      swirl: [0.5, 0.8],
      gravity: 0,
      spin: [-0.15, 0.15],
      size: [0.62, 0.92],
      sizeEnd: 1,
      life: [0.75, 1],
      fadeIn: 0.3,
      intensity: 1.15,
      intensityEnd: 0.8,
      alpha: 0.85,
    }),
  ],
};
/** Y cuando sube: las placas llegan desde fuera y se cierran. */
EFFECTS['card.coraza.sube'] = {
  bursts: [
    esquirlas(12, { ring: 1.7, ringJitter: 0.4, converge: true, gravity: 0, rise: [0, 0.3], life: [0.2, 0.3], size: [0.3, 0.5] }),
    { ...destello(0xdff6ff, 1, 1.3, 0.14), at: 0.22 },
  ],
};
/** Rota: revienta en frío, a los cuatro metros que alcanza. */
EFFECTS['card.coraza.rota'] = {
  bursts: [
    destello(0xe8f9ff, 1.4, 1.5, 0.14),
    esquirlas(22, { ring: 0.2, speed: [6, 12], size: [0.26, 0.52], life: [0.35, 0.6] }),
    esquirlas(10, { ring: 0.2, layer: SPRITE.streak, speed: [8, 14], rise: [0.3, 1.6], stretch: 2.4, life: [0.16, 0.28], gravity: -3 }),
    humo(0xeaf7ff, 0xa9cce0, 6, { ring: 0.2, speed: [4, 7.5], rise: [0.1, 0.5], y: 0.2, alpha: 0.4, drag: 3 }),
  ],
  shake: [0.08, 0.12],
};

PROJECTILES['shot.frasco'] = {
  layer: SPRITE.bubble,
  color: 0xd4f58a,
  colorTrail: 0x7fae3a,
  intensity: 1.3,
  size: 0.72,
  stretch: 0.2,
  speed: 15,
  arc: 3.2,
  trailStep: 0.4,
  trailLife: [0.24, 0.42],
  trailSize: [0.14, 0.26],
  trailJitter: 0.12,
  trailLayer: SPRITE.bubble,
  impact: 'toque.veneno',
  spin: 9,
  halo: { size: 1.1, color: 0x4e7a1e, intensity: 0.7, layer: SPRITE.smoke, stretch: 0.2 },
};

/** El frasco se rompe: cristal que salta y líquido que se abre. */
EFFECTS['card.frasco'] = {
  bursts: [
    esquirlas(7, { ring: 0.05, speed: [1.6, 4], size: [0.1, 0.2], color: 0xeaffd0, colorEnd: 0x6f9a4a }),
    burbujas(14, { ring: 0.15, ringJitter: 0.2, y: 0.1, yJitter: 0.3, speed: [2.4, 6], rise: [1, 3], drag: 2.4 }),
    humo(0x9cb070, 0x1d2412, 6, { ring: 0.15, y: 0.1, yJitter: 0.2, speed: [2, 4.6], rise: [0.2, 0.8], drag: 3 }),
  ],
  // El charco es esto: una mancha, y no un círculo de magia. Dura lo que dura
  // la regla, cuatro segundos.
  residue: { layer: DECAL.puddle, color: 0x6fa030, size: 1.08, life: 4.2, alpha: 0.62, at: 0.05 },
};
/** El charco mientras dura: hierve. La mancha ya la dejó el frasco. */
EFFECTS['card.charco'] = {
  bursts: [
    burbujas(6, { ring: 0.5, ringJitter: 0.8, y: 0.03, yJitter: 0.1, rise: [0.3, 0.9], size: [0.2, 0.42] }),
    humo(0x8d9c6a, 0x161a0f, 2, { ring: 0.5, ringJitter: 0.7, y: 0.05, yJitter: 0.1, rise: [0.1, 0.4], alpha: 0.35, life: [0.8, 1.2] }),
  ],
};

/** Dosis letal: el veneno sale de golpe y se lleva algo con él. */
EFFECTS['card.letal'] = {
  bursts: [
    { ...destello(0xc8f070, 0.9, 1.5, 0.12) },
    humo(0x6f8a3a, 0x0c0f07, 6, { ring: 0.25, rise: [2.2, 4], size: [0.5, 0.95], alpha: 0.75, life: [0.6, 1] }),
    burbujas(8, { ring: 0.3, rise: [2, 4.4], size: [0.16, 0.34] }),
  ],
};

/** Golpe doble: el segundo tajo, cruzado con el primero. */
EFFECTS['card.doble'] = {
  bursts: [
    {
      ...filo(0xffffff, 0xffb84a),
      // Dos tajos cruzados: lo que alarga la hoja es su propia velocidad.
      count: 3,
      ring: 0.35,
      y: 1.1,
      yJitter: 0.4,
      speed: [2, 4],
      rise: [-2.5, 2.5],
      stretch: 3.4,
      size: [0.42, 0.52],
      sizeEnd: 1.2,
      life: [0.16, 0.22],
      drag: 6,
    },
    {
      count: 6,
      layer: SPRITE.streak,
      ring: 0.05,
      y: 0.95,
      yJitter: 0.3,
      speed: [4.5, 8],
      rise: [1, 3.4],
      size: [0.3, 0.46],
      sizeEnd: 0.4,
      life: [0.14, 0.22],
      color: 0xffffff,
      colorEnd: 0xffc46a,
      intensity: 1.5,
      stretch: 2.6,
      drag: 3,
    },
    destello(0xfff0d0, 0.7, 1.4, 0.09),
  ],
};

/** Disco solar: sale de la mano. */
EFFECTS['relic.disco'] = {
  bursts: [
    destello(0xffe6a4, 0.9, 1.4, 0.12),
    ascuas(5, { ring: 0.2, y: 0.9, yJitter: 0.3, speed: [1.6, 3.4], rise: [0.4, 1.4], life: [0.25, 0.45], colorEnd: 0xb87818 }),
  ],
};
/**
 * El disco, en el punto en que está ahora mismo. Una muestra por tic, igual
 * que las hojas del Sudario: el ojo las junta en una sola cosa que pasa.
 */
EFFECTS['relic.disco.vuela'] = {
  bursts: [
    {
      count: 1,
      layer: SPRITE.disc,
      blend: BLEND_SOFT,
      y: 1,
      size: [1.15, 1.15],
      sizeEnd: 0.94,
      life: [0.09, 0.09],
      color: 0xffc95a,
      colorEnd: 0xff9a20,
      intensity: 1.2,
      intensityEnd: 0.95,
      spin: [22, 22],
      decay: 0.6,
    },
    {
      count: 1,
      layer: SPRITE.flare,
      y: 1,
      size: [1.2, 1.2],
      sizeEnd: 0.4,
      life: [0.24, 0.24],
      color: 0xffc860,
      colorEnd: 0xc86a10,
      intensity: 0.8,
      intensityEnd: 0.1,
      alpha: 0.6,
    },
    ascuas(1, { ring: 0.4, y: 0.95, yJitter: 0.15, speed: [0.1, 0.6], rise: [-0.2, 0.5], life: [0.25, 0.42], colorEnd: 0xa8661c }),
  ],
};

PROJECTILES['shot.estrella'] = {
  layer: SPRITE.flare,
  color: 0xfffbe6,
  colorTrail: 0xffd67a,
  intensity: 2,
  size: 1.7,
  stretch: 1.6,
  speed: 40,
  arc: 0,
  trailStep: 0.3,
  trailLife: [0.3, 0.6],
  trailSize: [0.3, 0.7],
  trailJitter: 0.18,
  trailLayer: SPRITE.spark,
  impact: 'hit.holy',
  halo: { size: 3, color: 0xffb84a, intensity: 0.8, layer: SPRITE.flare, stretch: 1.2 },
};
/** Y cae al suelo, así que aquí sí hay suelo: un estallido de puntas. */
EFFECTS['relic.estrella'] = {
  ground: [
    {
      shape: GSHAPE.starburst,
      color: 0xffd98a,
      intensity: 0.95,
      life: 0.6,
      size: 1,
      alpha: pop(0.08, 1.8, 0.62),
      p0: 10,
      p1: 7,
      p2: 0.4,
    },
  ],
  bursts: [
    destello(0xfff6d8, 1.9, 1.9, 0.18),
    {
      count: 16,
      layer: SPRITE.streak,
      ring: 0.08,
      y: 0.3,
      yJitter: 0.4,
      speed: [5, 11],
      rise: [2, 7],
      size: [0.2, 0.36],
      sizeEnd: 0.3,
      life: [0.22, 0.42],
      color: 0xfff4cc,
      colorEnd: 0xe09a2c,
      intensity: 1.5,
      stretch: 2.4,
      drag: 2,
    },
    ascuas(10, { ring: 0.3, speed: [1, 3], rise: [1.5, 4], life: [0.6, 1.1], color: 0xffeebb, colorEnd: 0xa8661c }),
  ],
  shake: [0.14, 0.16],
};

/**
 * Puño de gigante: el aire que se va hacia atrás, y el polvo con él. Sin anillo
 * en el suelo: el puñetazo le da a los cuerpos.
 */
EFFECTS['relic.puno'] = {
  bursts: [
    destello(0xfff0d8, 1.7, 1.7, 0.12),
    {
      // El puño: cae desde arriba y se clava. Apenas se estira, que es lo que
      // lo tiene mirando hacia donde va.
      count: 1,
      layer: SPRITE.fist,
      blend: BLEND_SOFT,
      y: 3.1,
      rise: [-16, -16],
      drag: 9,
      stretch: 0.02,
      size: [1.35, 1.35],
      sizeEnd: 1.1,
      life: [0.42, 0.42],
      color: 0xffc886,
      colorEnd: 0xe88a3a,
      intensity: 1.15,
      intensityEnd: 0.95,
      alpha: 0.95,
      decay: 0.4,
    },
    {
      count: 22,
      layer: SPRITE.streak,
      ring: 0.1,
      y: 0.7,
      yJitter: 0.9,
      speed: [9, 16],
      rise: [0, 1.6],
      size: [0.34, 0.62],
      sizeEnd: 0.4,
      life: [0.16, 0.28],
      color: 0xffffff,
      colorEnd: 0xffb060,
      intensity: 1.5,
      stretch: 2.6,
      drag: 3,
    },
    {
      count: 16,
      layer: SPRITE.dust,
      blend: BLEND_SOFT,
      ring: 0.2,
      y: 0.15,
      yJitter: 0.3,
      speed: [5, 10],
      rise: [0.4, 1.4],
      size: [0.7, 1.2],
      sizeEnd: 2,
      life: [0.4, 0.7],
      color: 0xb8a084,
      colorEnd: 0x7a6a54,
      intensity: 0.8,
      intensityEnd: 0.4,
      drag: 3,
      alpha: 0.5,
    },
  ],
  shake: [0.16, 0.16],
};

/** Moneda del barquero: la partida no se acaba aquí. Tiene que pararte. */
EFFECTS['relic.moneda'] = {
  bursts: [
    destello(0xfff2cc, 2, 1.9, 0.3),
    {
      count: 26,
      layer: SPRITE.streak,
      ring: 0.4,
      ringJitter: 0.25,
      y: 0,
      yJitter: 0.5,
      rise: [6, 12],
      swirl: [2, 4],
      size: [0.2, 0.36],
      sizeEnd: 0.3,
      life: [0.5, 0.95],
      color: 0xfff0c4,
      colorEnd: 0xc88a2c,
      intensity: 1.5,
      stretch: 2.4,
      drag: 1.2,
    },
    ascuas(18, { ring: 0.6, rise: [1.4, 4], life: [0.9, 1.7], color: 0xffe2a4, colorEnd: 0xa8661c }),
    humo(0x6f8a9a, 0x141c22, 6, { at: 0.05, ring: 0.7, y: 0.1, rise: [0.2, 0.9], alpha: 0.45 }),
  ],
  shake: [{ intensity: 0.35, duration: 0.3 }],
};
EFFECTS['card.coraza.sube']!.bursts!.push(humo(0xeaf7ff, 0xa9cce0, 3, { at: 0.2, y: 0.1, yJitter: 0.4, rise: [0.1, 0.4], alpha: 0.3 }));
