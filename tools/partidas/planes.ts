/**
 * Las maneras de elegir cartas que se miden, y lo que compra cada héroe.
 *
 * Un plan no es una lista cerrada de cartas: es lo que una persona tiene en la
 * cabeza cuando le ponen tres en la mesa. «Voy a fuego» significa que coge
 * fuego si sale, y si no sale coge lo que mejor le pinta. Por eso cada carta
 * recibe una nota --- lo que vale de por sí, lo que vale para este héroe, lo
 * que vale para el plan --- y se coge la más alta, con un poco de duda encima.
 */

import { draftCard, ELEMENT_CARD, type Element } from '@/gameplay';

export type HeroKey = 'bulwark' | 'oracle' | 'talon' | 'vesper';

/** Lo que vale una carta para cualquiera, de 0 a 50. Sentido común, no cuentas. */
const DE_POR_SI: Record<string, number> = {
  // números
  sed: 26, ecoSangre: 22, tuetano: 8, pasoCeniza: 18, manoFirme: 24, cadencia: 30,
  verboRapido: 12, pasoLargo: 14, corteza: 20, salmuera: 14, rescoldoVital: 16,
  vistaLarga: 18, vigor: 26, filoAncestral: 32,
  // reglas
  heridaAbierta: 22, segundaIntencion: 20, luto: 26, resuello: 22, peaje: 20, ojoVado: 24,
  inercia: 12, castigo: 26, avalancha: 30, tregua: 14, frenesi: 26, golpeDoble: 26,
  // reliquias
  sudario: 38, yunque: 34, brasa: 36, cosecha: 34, fuelle: 28, espejo: 26, clavo: 20,
  campanario: 28, disco: 34, estrella: 38, puno: 28, moneda: 30,
};

/** Cartas que sólo lucen si se pega con el arma, y cartas que sólo lucen lanzando. */
const DE_GOLPE = new Set([
  'sed', 'manoFirme', 'heridaAbierta', 'golpeDoble', 'frenesi', 'segundaIntencion', 'yunque', 'puno',
  'vistaLarga', 'rayo.estatica', 'hielo.invierno',
]);
const DE_HECHIZO = new Set([
  'ecoSangre', 'cadencia', 'verboRapido', 'espejo', 'rayo.sobrecarga', 'rayo.conductor', 'avalancha',
]);
const DE_AGUANTE = new Set([
  'vigor', 'corteza', 'salmuera', 'rescoldoVital', 'resuello', 'moneda', 'tregua', 'peaje', 'tuetano',
  'pasoCeniza', 'hielo.coraza', 'sed', 'ecoSangre', 'veneno.necrosis', 'brasa', 'campanario',
]);

export interface Plan {
  id: string;
  nombre: string;
  elementos: Element[];
  /** Puntos de más para una familia, o para una carta suelta. */
  mas: (id: string, familia: string) => number;
  alAzar?: boolean;
}

const nada = (): number => 0;

export const PLANES: Record<string, Plan> = {
  fuego: { id: 'fuego', nombre: 'Fuego', elementos: ['fuego'], mas: nada },
  hielo: { id: 'hielo', nombre: 'Hielo', elementos: ['hielo'], mas: nada },
  rayo: { id: 'rayo', nombre: 'Rayo', elementos: ['rayo'], mas: nada },
  veneno: { id: 'veneno', nombre: 'Veneno', elementos: ['veneno'], mas: nada },
  /** El del dueño en la oleada 49: Sudario, Yunque y Brasa, cada uno con sus dos evoluciones. */
  fuegorayo: { id: 'fuegorayo', nombre: 'Fuego y rayo', elementos: ['fuego', 'rayo'], mas: nada },
  mezcla: {
    id: 'mezcla',
    nombre: 'Fuego y hielo, con reacciones',
    elementos: ['fuego', 'hielo'],
    mas: (_id, familia) => (familia === 'reaccion' ? 30 : 0),
  },
  reliquias: {
    id: 'reliquias',
    nombre: 'Reliquias',
    elementos: [],
    mas: (_id, familia) => (familia === 'reliquia' ? 60 : 0),
  },
  golpe: {
    id: 'golpe',
    nombre: 'Golpes y críticos',
    elementos: [],
    mas: (id) => (DE_GOLPE.has(id) || id === 'filoAncestral' || id === 'castigo' ? 55 : 0),
  },
  hechizo: {
    id: 'hechizo',
    nombre: 'Habilidades',
    elementos: [],
    mas: (id) => (DE_HECHIZO.has(id) || id === 'filoAncestral' || id === 'castigo' ? 55 : 0),
  },
  aguante: {
    id: 'aguante',
    nombre: 'Aguante',
    elementos: [],
    mas: (id) => (DE_AGUANTE.has(id) ? 55 : 0),
  },
  azar: { id: 'azar', nombre: 'Al azar', elementos: [], mas: nada, alAzar: true },
};

/** Héroes que viven del arma. Los otros dos, de sus habilidades. */
export const PEGA: Record<HeroKey, boolean> = { bulwark: true, talon: true, oracle: false, vesper: false };

/** La nota de una carta. `rango` es el que ya se tiene. */
export function nota(
  plan: Plan,
  heroe: HeroKey,
  id: string,
  rango: number,
  completaEvolucion: boolean,
  duda: number,
): number {
  if (plan.alAzar) return duda;
  const carta = draftCard(id);
  if (!carta) return -1;
  let n = DE_POR_SI[id] ?? 20;
  if (PEGA[heroe] ? DE_GOLPE.has(id) : DE_HECHIZO.has(id)) n += 12;
  if (PEGA[heroe] ? DE_HECHIZO.has(id) : DE_GOLPE.has(id)) n -= 10;
  // Seguir con lo empezado: cualquiera ve que «Fuego II» es mejor que empezar otra cosa.
  if (rango > 0) n += 10;
  if (completaEvolucion) n += 35;
  if (carta.family === 'elemento') {
    const suyo = carta.element !== undefined && plan.elementos.includes(carta.element);
    if (suyo) n += id === ELEMENT_CARD[carta.element!] ? 75 : 55;
    else if (plan.elementos.length > 0) n -= 12;
  }
  n += plan.mas(id, carta.family);
  return n + duda * 9;
}

export interface Compras {
  /** El orden en que se compra el equipo. Los libros intercalados cuentan como uno. */
  equipo: string[];
  /** De cada cuántos tratados o puntos, uno va a vitalidad aunque no apriete nada. */
  unoDeVida: number;
  /** Y a concentración. 0 es nunca. */
  unoDeMana: number;
  /** De qué viven sus habilidades: 1 todo del daño de ataque, 0 todo del poder de hechizo. */
  habilidadDeAtaque: number;
  /** Lleva poción de maná además de la de vida. */
  bebeMana: boolean;
}

export const COMPRAS: Record<HeroKey, Compras> = {
  talon: {
    equipo: [
      'item.hunterGloves', 'item.whetstone', 'item.duelistEdge', 'item.ironPlate',
      'item.lifedrinker', 'book.power', 'book.reach', 'item.swiftBoots', 'book.reach', 'item.crownOfHours',
      'item.titansHeart', 'item.wardingSigil',
    ],
    unoDeVida: 0,
    unoDeMana: 0,
    habilidadDeAtaque: 1,
    bebeMana: false,
  },
  bulwark: {
    equipo: [
      'item.ironPlate', 'item.whetstone', 'item.hunterGloves', 'item.lifedrinker', 'book.power', 'item.titansHeart',
      'item.crownOfHours', 'item.wardingSigil', 'item.duelistEdge', 'item.swiftBoots',
    ],
    unoDeVida: 4,
    unoDeMana: 0,
    habilidadDeAtaque: 0.75,
    bebeMana: false,
  },
  oracle: {
    equipo: [
      'item.runeFocus', 'item.ironPlate', 'book.power', 'item.crownOfHours', 'item.swiftBoots',
      'book.power', 'item.titansHeart', 'item.wardingSigil', 'item.hunterGloves',
    ],
    unoDeVida: 6,
    unoDeMana: 6,
    habilidadDeAtaque: 0,
    bebeMana: true,
  },
  vesper: {
    equipo: [
      'item.runeFocus', 'item.ironPlate', 'book.power', 'item.crownOfHours', 'item.titansHeart',
      'book.power', 'item.wardingSigil', 'item.hunterGloves', 'item.swiftBoots',
    ],
    unoDeVida: 6,
    unoDeMana: 8,
    habilidadDeAtaque: 0.2,
    bebeMana: true,
  },
};
