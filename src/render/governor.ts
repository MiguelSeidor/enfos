/**
 * Cuándo bajar la calidad gráfica y cuándo devolverla.
 *
 * Lo que el jugador elige en Opciones es un techo. Si el equipo no llega a 45
 * imágenes por segundo se baja un escalón, y cuando vuelve a sobrar se sube.
 * Aquí sólo está la decisión, sin nada de three ni del navegador, para poder
 * probarla: `tests/calidad.test.js`.
 */

export type QualityTier = 'low' | 'medium' | 'high' | 'ultra';

export const TIERS: readonly QualityTier[] = ['low', 'medium', 'high', 'ultra'];

export function isTier(value: unknown): value is QualityTier {
  return typeof value === 'string' && (TIERS as readonly string[]).includes(value);
}

export interface Rung {
  readonly tier: QualityTier;
  /**
   * Parte de la resolución que se dibuja.
   *
   * Por debajo de `low` no queda nada que apagar, así que lo único que alivia a
   * un equipo que sigue sin llegar es dibujar menos píxeles. La interfaz no lo
   * nota: va aparte.
   */
  readonly scale: number;
}

export const LADDER: readonly Rung[] = [
  { tier: 'low', scale: 0.5 },
  { tier: 'low', scale: 0.6 },
  { tier: 'low', scale: 0.7 },
  { tier: 'low', scale: 0.85 },
  { tier: 'low', scale: 1 },
  { tier: 'medium', scale: 1 },
  { tier: 'high', scale: 1 },
  { tier: 'ultra', scale: 1 },
];

const rungOf = (tier: QualityTier): number =>
  LADDER.findIndex((r) => r.tier === tier && r.scale === 1);

/** Imágenes que se miran antes de decidir. */
const WINDOW = 90;
/**
 * Segundos que bastan para decidir aunque no haya tantas. A diez imágenes por
 * segundo, reunir noventa eran nueve segundos de tirones por cada escalón.
 */
const WINDOW_SECONDS = 2;
const WINDOW_LEAST = 12;
/** Cuántos escalones se bajan de golpe según lo lejos que se esté de llegar. */
const VERY_SLOW = 1 / 22;
const CRAWLING = 1 / 12;
/**
 * Segundos que se ignoran tras un cambio: al cambiar se recompilan sombreadores
 * y ese tirón no dice nada del nivel nuevo.
 */
const SETTLE = 1.5;
/** Por debajo de 45 por segundo la imagen no compensa el tirón. */
const SLOW = 1 / 45;
/**
 * Para subir hace falta que sobre de verdad, no ir justo: 1/58 es una imagen
 * que acaba pronto y espera a la pantalla.
 */
const FAST = 1 / 58;
/**
 * Un escalón que falló queda vetado, y cada vez más tiempo. Sin esto se
 * bombea: abajo sobra, sube, se ahoga y vuelve a bajar.
 */
const PENALTY_FIRST = 30;
const PENALTY_MAX = 180;
/**
 * Lo mínimo que tiene que mejorar la imagen para dar por bueno haber bajado.
 *
 * Hay equipos a los que el navegador deja en 30 por segundo (ahorro de
 * energía), y oleadas en las que lo lento es la partida y no el dibujo. Ahí
 * bajar la calidad la estropea sin ganar nada, así que se devuelve.
 */
const HELPED = 0.92;
/** Cuántos escalones se prueban antes de decidir que bajar no sirve. */
const TRIES = 2;
/** Segundos sin volver a intentarlo cuando bajar no sirvió. */
const REST = 120;

export class QualityGovernor {
  /** Apagado, la calidad se queda en la elegida pase lo que pase. */
  enabled = true;

  private ceiling: number;
  private at: number;
  private readonly deltas: number[] = [];
  private gathered = 0;
  private sinceChange = 0;
  private clock = 0;
  private restUntil = 0;
  private readonly blockedUntil: number[] = LADDER.map(() => 0);
  private readonly penalty: number[] = LADDER.map(() => PENALTY_FIRST / 2);
  /** De dónde se empezó a bajar y cuánto tardaba allí cada imagen. */
  private fall: { from: number; median: number } | null = null;

  constructor(tier: QualityTier) {
    this.ceiling = this.at = rungOf(tier);
  }

  get rung(): Rung {
    return LADDER[this.at]!;
  }

  get requested(): QualityTier {
    return LADDER[this.ceiling]!.tier;
  }

  /** El jugador ha elegido: se empieza de cero desde ahí. */
  choose(tier: QualityTier): Rung {
    this.ceiling = this.at = rungOf(tier);
    this.blockedUntil.fill(0);
    this.penalty.fill(PENALTY_FIRST / 2);
    this.fall = null;
    this.restUntil = 0;
    this.settle();
    return this.rung;
  }

  /** Una imagen más. Devuelve el escalón nuevo si toca cambiar. */
  step(dt: number): Rung | null {
    this.clock += dt;
    this.sinceChange += dt;
    if (!this.enabled || dt <= 0 || this.sinceChange < SETTLE) {
      this.deltas.length = 0;
      this.gathered = 0;
      return null;
    }
    this.deltas.push(dt);
    this.gathered += dt;
    const enough = this.gathered >= WINDOW_SECONDS && this.deltas.length >= WINDOW_LEAST;
    if (this.deltas.length < WINDOW && !enough) return null;
    const sorted = [...this.deltas].sort((a, b) => a - b);
    const median = sorted[sorted.length >> 1]!;
    this.deltas.length = 0;
    this.gathered = 0;
    return this.decide(median);
  }

  private decide(median: number): Rung | null {
    if (median > SLOW) {
      if (this.clock < this.restUntil) return null;
      if (this.fall && median > this.fall.median * HELPED) {
        const tried = this.fall.from - this.at;
        if (tried >= TRIES || this.at === 0) {
          this.restUntil = this.clock + REST;
          const back = this.fall.from;
          this.fall = null;
          return this.move(back);
        }
      } else {
        // Bajar sirvió, pero aún no basta: lo siguiente se compara con esto.
        this.fall = null;
      }
      if (this.at === 0) return null;
      this.penalty[this.at] = Math.min(PENALTY_MAX, this.penalty[this.at]! * 2);
      this.blockedUntil[this.at] = this.clock + this.penalty[this.at]!;
      this.fall ??= { from: this.at, median };
      const drop = median > CRAWLING ? 3 : median > VERY_SLOW ? 2 : 1;
      return this.move(Math.max(0, this.at - drop));
    }
    this.fall = null;
    const next = this.at + 1;
    if (median < FAST && next <= this.ceiling && this.blockedUntil[next]! <= this.clock) {
      return this.move(next);
    }
    return null;
  }

  private move(to: number): Rung {
    this.at = to;
    this.settle();
    return this.rung;
  }

  private settle(): void {
    this.sinceChange = 0;
    this.deltas.length = 0;
    this.gathered = 0;
  }
}
