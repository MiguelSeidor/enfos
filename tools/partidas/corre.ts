/**
 * Una tanda de partidas en un proceso. Lo llama `tools/partidas.mjs`, que
 * reparte las tandas entre los núcleos del ordenador.
 *
 * Recibe por la entrada un JSON con la lista de partidas y escribe una línea
 * de JSON por cada una.
 */

import { readFileSync } from 'node:fs';
import { WAVES_TOTAL } from '@/gameplay';
import { abrePartida } from './motor';
import { Jugador, MANOS, type Ajustes } from './jugador';
import { PLANES } from './planes';

export interface Encargo {
  heroe: string;
  plan: string;
  mano: string;
  semilla: number;
  puesto?: string;
  hasta?: number;
  traza?: [number, number];
  ajustes?: Ajustes;
  sinfin?: boolean;
}

export interface Resultado extends Encargo {
  oleada: number;
  gana: boolean;
  vidas: number;
  colados: number;
  nivel: number;
  minutos: number;
  segundosReales: number;
  stats: Record<string, number>;
  cuenta: Jugador['cuenta'];
  evoluciones: string[];
  mano: string;
}

/** Con `sinfin` se para aquí: quien deja pasar a cinco veces doce ya ha perdido de sobra. */
const DE_SOBRA = 60;

async function una(e: Encargo, overlay: never): Promise<Resultado> {
  const t0 = performance.now();
  const p = await abrePartida(e.heroe, e.semilla, overlay);
  const plan = PLANES[e.plan];
  const mano = MANOS[e.mano];
  if (!plan || !mano) throw new Error(`no existe el plan ${e.plan} o la mano ${e.mano}`);
  const j = new Jugador(p, plan, mano, e.semilla, e.puesto ?? 'mixto', e.ajustes);
  j.traza = e.traza ?? null;
  const m = p.engine.ctx.match;
  const hasta = e.hasta ?? WAVES_TOTAL;
  // Sesenta oleadas son unas dos horas de juego; a las cuatro, algo se ha atascado.
  const limite = 30 * 3600 * 4;
  const nucleo = m.cores[0]!;
  const vidas = nucleo.lives;
  // Las vidas de prestado: nada en el juego las mira salvo el final de partida.
  const prestadas = e.sinfin ? 1000 : 0;
  nucleo.lives += prestadas;
  let cae = 0;
  while (m.phase !== 'victory' && m.phase !== 'defeat' && p.engine.tick < limite && m.wave <= hasta) {
    j.juega();
    p.engine.stepHeadless(1);
    const van = vidas + prestadas - nucleo.lives;
    if (van >= vidas && cae === 0) cae = m.wave;
    if (van >= DE_SOBRA) break;
  }
  const colados = vidas + prestadas - nucleo.lives;
  j.cuenta.vidasPorOleada = j.cuenta.vidasPorOleada.map((v) => Math.max(0, v - prestadas));
  const s = p.hero.stats;
  return {
    ...e,
    oleada: cae || m.wave,
    gana: m.phase === 'victory' && colados < vidas,
    vidas: Math.max(0, vidas - colados),
    colados,
    nivel: p.hero.level,
    minutos: Math.round((p.engine.tick / 30 / 60) * 10) / 10,
    segundosReales: Math.round((performance.now() - t0) / 100) / 10,
    stats: {
      vida: Math.round(s.maxHealth),
      dano: Math.round(s.attackDamage),
      cadencia: Math.round(s.attackSpeed * 100) / 100,
      poder: Math.round(s.spellPower),
      armadura: Math.round(s.armor),
      robo: Math.round(s.lifesteal * 1000) / 10,
      vampirismo: Math.round(s.spellVamp * 1000) / 10,
      enfriamiento: Math.round(s.cooldownReduction * 100),
      critico: Math.round(s.critChance * 100),
      oro: Math.round(p.hero.gold),
      influencia: Math.round(p.hero.influence),
    },
    cuenta: j.cuenta,
    evoluciones: p.g.draft.evolutionsOf(p.hero.id).map((x) => x.id),
  };
}

const entrada = JSON.parse(readFileSync(0, 'utf8')) as { mapa: string; encargos: Encargo[] };
const overlay = JSON.parse(readFileSync(entrada.mapa, 'utf8')) as never;
for (const e of entrada.encargos) {
  const r = await una(e, overlay);
  process.stdout.write(`${JSON.stringify(r)}\n`);
}
