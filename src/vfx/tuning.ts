/**
 * Cuánta partícula se dibuja. Owner: VFX.
 *
 * Solo toca el VOLUMEN --- chispas, humo, ascuas --- y nunca lo que informa:
 * los círculos de aviso, los radios, los orbes de carga y los haces se dibujan
 * siempre enteros. Menos adorno, la misma partida.
 */
export const effectTuning = {
  /** Lo que ha elegido el jugador en Opciones. 1 completos, 0,45 reducidos. */
  user: 1,
};

/** Lo que aguanta cada calidad gráfica, encima de lo que elija el jugador. */
export const TIER_DENSITY: Record<string, number> = { low: 0.6, medium: 0.85, high: 1, ultra: 1 };

/**
 * Efectos que además suenan. El identificador del sonido es el del efecto: ver
 * la tabla de `audio/sounds.ts`. Los que no están aquí son mudos a propósito
 * --- son estados que se redibujan, o los pone la habilidad que los lanza.
 */
export const HEARD_EFFECTS: ReadonlySet<string> = new Set([
  'elem.fuego',
  'elem.veneno',
  'elem.fuego.infierno',
  'elem.hielo.sello',
  'elem.hielo.carambano',
  'elem.rayo.descarga',
  'impact.rayoCae',
  'rx.combustion',
  'rx.vapor',
  'rx.fulgor',
  'rx.superconduccion',
  'rx.gangrena',
  'rx.corrosion',
  'relic.campana',
  'relic.singularidad',
  'relic.clavo',
  'relic.animas',
  'relic.disco',
  'relic.estrella',
  'relic.puno',
  'relic.moneda',
  'card.bola',
  'card.frasco',
  'card.coraza.sube',
  'card.coraza.rota',
  'card.letal',
  'card.doble',
  'draft.evolucion',
]);

export const REDUCED_DENSITY = 0.45;
