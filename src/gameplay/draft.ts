/**
 * The draft: roguelike cards between waves. Owner: GAMEPLAY. Module order 260.
 *
 * ## What this is for
 *
 * Before it, every run of Núcleo Eterno was the same run. The hero's only
 * growth was four attributes, every point of which is a number getting bigger,
 * and a shop whose stock never changes. Wave 21 looked exactly like wave 9 with
 * larger numbers on both sides, which is the specific failure the owner
 * reported: not that it was too hard, but that it was always the same.
 *
 * The fix is not more numbers. Forty cards of "+5 % of something" would hand
 * the player twelve decisions they never feel. What a run needs is a
 * **threshold** -- the moment the screen changes character and the player
 * understands their build has started. Randomness is how that is delivered; it
 * is not the thing itself.
 *
 * So three layers, and they are different in kind, not in size:
 *
 *  - CARTAS: numbers and small rules. Many, stackable, individually modest.
 *  - RELIQUIAS: a source of damage that acts on its own, without the player
 *    pressing anything. Four slots. Each one is a build seed.
 *  - EVOLUCIONES: a maxed relic plus a specific card fuse into something else.
 *    Not offered -- they happen. Seven of them, so there are seven endings.
 *
 * ## Why the hold is not the engine's pause
 *
 * `engine.setPaused` stops `fixedUpdate`, and the player's pick is a command
 * that runs in `fixedUpdate`. A paused engine would therefore never run the
 * pick that unpauses it: the game would deadlock on its own menu. Online it is
 * worse -- `sendCommand` drops everything during a net pause.
 *
 * So the hold is simulation state (`holdWorld` in `units.ts`), re-asserted
 * every tick while any hero has an offer open. Every client computes it from
 * state every client has; the pick travels the ordinary command road; nothing
 * about it is special-cased for solo play.
 *
 * ## Why the offer is derived and not rolled
 *
 * `protocol.ts` is server-paced lockstep: the server orders commands and never
 * simulates. Three cards rolled from `ctx.rng` would be fine -- that stream is
 * shared -- but each hero needs its OWN three, and pulling four heroes' offers
 * from one stream makes the result depend on the order the heroes level up in.
 * So each offer is a pure function of `seed`, the hero's id and which draft
 * this is. Same three cards on every machine, different three for each player,
 * and no shared stream to perturb.
 */

import type {
  EntityId,
  GameContext,
  GameModule,
  HeroState,
  StatModifier,
  TeamId,
  UnitState,
  Vec2,
} from '@/core/contracts';
import { DamageType, Faction } from '@/core/contracts';
import {
  CombatKey,
  TerrainKey,
  UnitKey,
  VfxKey,
  type CombatService,
  type TerrainService,
  type UnitService,
} from '@/core/services';
import { SIM_STEP } from '@/core/engine';
import { createRng, hashString } from '@/core/rng';
import { cos, hypot, sin } from '@/core/detmath';
import type { IconId } from '@/ui/icons';
import { isHostileTo } from './combat';
import { strideToward } from './footing';
import { holdWorld, runtimeOf } from './units';

// ─────────────────────────────────────────────────────────────────────────────
// Catalogue
// ─────────────────────────────────────────────────────────────────────────────

/**
 * What a card is, for the reserve's rules rather than for the player.
 *
 * `stat` is a number the engine already computes; `regla` changes how combat
 * behaves; `reliquia` acts on its own; `elemento` and `reaccion` are the tree.
 * The family exists so the reserve can refuse to offer three of the same
 * thing at once -- three stat cards in a row is the fastest way to make a
 * draft stop mattering.
 */
/**
 * Cuántos cuerpos cuentan, como mucho, para Invierno y Necrosis.
 *
 * Las dos pagan "por cada enemigo que…" y en el tramo final hay trescientos en
 * el campo: sin este número, Necrosis III curaba la barra entera cada segundo
 * y nada podía matar al héroe. Va ESCRITO en las dos cartas, que es la única
 * forma honesta de poner un tope: el número que se lee es el que se recibe.
 */
const CROWD_COUNTED = 10;

export type DraftFamily = 'stat' | 'regla' | 'reliquia' | 'elemento' | 'reaccion';

/**
 * What a node needs before the reserve may offer it.
 *
 * Added 2026-12-08 with the card tree (docs/ARBOL_DE_CARTAS.md). A card with no
 * `requires` is a **gate**: it is offerable from the first draft and never
 * stops being offerable while it has a rank left. That is not a convenience,
 * it is the owner's rule, and the whole anti-lockout guarantee rests on it:
 *
 *   "No puedes quedarte encerrado o sin camino. Siempre se puede abrir otro
 *    camino desde el inicio."
 *
 * There are 34 gates (the four element cards plus the thirty of the common
 * trunk) against ~47 drafts in a sixty-wave run, so the pool cannot run dry
 * before the run ends -- asserted in tests/arbol.test.js rather than assumed.
 */
export type DraftRequirement =
  /** `card` at `rank` or better. */
  | { kind: 'rank'; card: string; rank: number }
  /** `card` at its own last rank, whatever that is. */
  | { kind: 'max'; card: string }
  | { kind: 'all'; of: DraftRequirement[] }
  | { kind: 'any'; of: DraftRequirement[] }
  /** `count` DIFFERENT element cards, each at `rank` or better. */
  | { kind: 'elements'; count: number; rank: number };

export interface DraftCard {
  id: string;
  name: string;
  /** One line, written for the rank the player is about to take. */
  describe(rank: number): string;
  icon: IconId;
  family: DraftFamily;
  maxRank: number;
  /*
   * 2026-12-07: `favours?: Record<string, number>` lived here -- a weight
   * multiplier per hero, from 0.6 to 1.9, so a Talon saw the Yunque three
   * times as often as a Bulwark did. The owner removed it, as a design call
   * and not a balance one, in his own words:
   *
   *   "Todos los heroes tienen que tener acceso a todas las cartas/reliquias.
   *    Si tengo que jugar una partida con Talon con cartas/reliquias que solo
   *    favorecen a Oracle... asi sea. Esa es la gracia del juego, que consigas
   *    pasartelo en cualquier circunstancia y que consigas sinergias raras."
   *
   * The reserve is now flat: every card is equally likely on every hero's
   * table, and the only things that bend the odds are the two rules in
   * `weightOf`, which are about the BUILD and not about the hero.
   *
   * This also retires the `ojoVado` brake of section 13, which was measured
   * and did work (Talon fell from 29.8 to 24.2 without it). The hero is
   * expected to come back up; the fix for that goes in his own numbers, not in
   * a card he is quietly steered away from.
   */
  /** Stat modifiers granted per rank. Applied cumulatively, one set per rank. */
  modifiers?: StatModifier[];
  /** What the player must already hold. Absent means a gate -- see above. */
  requires?: DraftRequirement;
  /** Which element branch this node belongs to. Only on `elemento` cards. */
  element?: Element;
}

const at = (card: string, rank: number): DraftRequirement => ({ kind: 'rank', card, rank });
const maxed = (card: string): DraftRequirement => ({ kind: 'max', card });
const allOf = (...of: DraftRequirement[]): DraftRequirement => ({ kind: 'all', of });
const anyOf = (...of: DraftRequirement[]): DraftRequirement => ({ kind: 'any', of });

/**
 * Whether `req` is satisfied by a set of held ranks.
 *
 * `maxRankOf` is passed in rather than read from `BY_ID` so the same function
 * answers for the planner in src/ui, which holds its own copy of the
 * catalogue. One rule, two callers, no second implementation to drift.
 */
export function requirementMet(
  req: DraftRequirement | undefined,
  ranks: Map<string, number>,
  maxRankOf: (id: string) => number,
): boolean {
  if (!req) return true;
  switch (req.kind) {
    case 'rank':
      return (ranks.get(req.card) ?? 0) >= req.rank;
    case 'max': {
      const top = maxRankOf(req.card);
      return top > 0 && (ranks.get(req.card) ?? 0) >= top;
    }
    case 'all':
      return req.of.every((r) => requirementMet(r, ranks, maxRankOf));
    case 'any':
      return req.of.some((r) => requirementMet(r, ranks, maxRankOf));
    case 'elements': {
      let n = 0;
      for (const id of Object.values(ELEMENT_CARD)) {
        if ((ranks.get(id) ?? 0) >= req.rank) n++;
      }
      return n >= req.count;
    }
  }
}

/** The requirement in words, for the locked node's tooltip. */
export function requirementText(req: DraftRequirement | undefined): string {
  if (!req) return '';
  switch (req.kind) {
    case 'rank':
      return `${BY_ID.get(req.card)?.name ?? req.card} ${ROMAN[req.rank]}`;
    case 'max': {
      const card = BY_ID.get(req.card);
      return `${card?.name ?? req.card} ${ROMAN[card?.maxRank ?? 3]}`;
    }
    case 'all':
      return req.of.map((r) => wrap(r, requirementText(r))).join(' y ');
    case 'any':
      return req.of.map((r) => wrap(r, requirementText(r))).join(' o ');
    case 'elements':
      return `${req.count} elementos distintos a ${ROMAN[req.rank]}`;
  }
}

/**
 * De qué cartas cuelga un nodo. Las aristas del árbol, en bruto.
 *
 * `requirementMet` contesta sí o no y `requirementText` lo pone en palabras;
 * esto da lo tercero que hacía falta y no existía: **qué cartas** hay al otro
 * lado de la condición. Sin esto, el Simulador no puede dibujar una sola
 * línea entre dos nodos --- tendría que leerse el `requires` por su cuenta, y
 * entonces habría dos copias de la forma del árbol, que es exactamente lo que
 * `requirementMet` existe para evitar.
 *
 * Un requisito de `elements` ("tres elementos distintos a II") cuelga de las
 * cuatro cartas de elemento, porque cualquiera de ellas sirve.
 */
export function requirementCards(req: DraftRequirement | undefined): string[] {
  if (!req) return [];
  switch (req.kind) {
    case 'rank':
      return [req.card];
    case 'max':
      return [req.card];
    case 'all':
    case 'any':
      return [...new Set(req.of.flatMap((r) => requirementCards(r)))];
    case 'elements':
      return Object.values(ELEMENT_CARD);
  }
}

/** Parentheses only where they change the reading. */
function wrap(req: DraftRequirement, text: string): string {
  return req.kind === 'all' || req.kind === 'any' ? `(${text})` : text;
}

/** `relic` at full rank plus `card` at `cardRank` becomes something else. */
export interface DraftEvolution {
  id: string;
  name: string;
  description: string;
  relic: string;
  card: string;
  cardRank: number;
}

/** Ranks are shown as numerals, because "IIII" is not one. */
const ROMAN = ['', 'I', 'II', 'III', 'IV', 'V'];

/**
 * El daño de una carta, dicho siempre igual. Los mismos dos números entran en
 * `cardDamage`: `base` puntos más `pct` por ciento de daño y de poder.
 */
const hits = (base: number, pct: number): string => `Daño: ${base} + ${pct} % de tu ataque y tu poder`;

/** Los números de las cartas que atacan solas: [puntos, tanto por ciento] por rango. */
const CARD_HIT = {
  bola: [[0, 0], [20, 30], [30, 40], [40, 50]],
  lanza: [[0, 0], [15, 20], [22, 30], [30, 40]],
  orbe: [[0, 0], [10, 12], [10, 12], [10, 12]],
  sobrecarga: [[0, 0], [15, 20], [20, 25], [25, 30]],
  disco: [[0, 0], [15, 25], [20, 30], [25, 35]],
  estrella: [[0, 0], [40, 50], [55, 65], [70, 80]],
  puno: [[0, 0], [25, 30], [35, 40], [45, 50]],
} as const satisfies Record<string, readonly (readonly [number, number])[]>;

const says = (key: keyof typeof CARD_HIT, rank: number): string => {
  const [base, pct] = CARD_HIT[key][rank] ?? [0, 0];
  return hits(base, pct);
};

const mod = (stat: StatModifier['stat'], op: StatModifier['op'], value: number, id: string): StatModifier => ({
  stat,
  op,
  value,
  sourceId: `draft.${id}`,
});

/**
 * The seven stat cards.
 *
 * `StatBlock` has ten fields that no attribute, item or ability has ever
 * written to: lifesteal, spellVamp, tenacity, evasion, critChance,
 * critMultiplier, cooldownReduction, castSpeed. The combat module has always
 * computed them. These are the cheapest content in the project -- the
 * arithmetic was finished years before there was a way to hand it to a player.
 */
const STAT_CARDS: DraftCard[] = [
  {
    id: 'sed',
    name: 'Sed',
    // Down twice now: 6 % a rank, then 4 %, now 2 %.
    //
    // Lifesteal is a percentage of a number with no ceiling, which makes it
    // the one stat card that grows with everything else the run buys. With the
    // card maxed and the Bebedor in the bag the hero healed 284.000 points a
    // second off a health bar of 20.780 -- the whole bar, thirteen times a
    // second -- and across twelve measured runs with four heroes he did not
    // die once.
    //
    // Lowering it does not end that, and the arithmetic says so plainly:
    // against 890.000 damage a second even one per cent heals a full bar every
    // two seconds. What it does buy is the middle of the match, waves ten to
    // thirty-five, where the hero's damage and his health pool are still the
    // same order of magnitude and halving the drain is the difference between
    // out-healing a wave and having to back off from it. That is where the
    // game is actually played, so that is where the number was spent.
    //
    // And halved again, with every other drain in the draft, on the owner's
    // instruction. The paragraph above already says why this stat is the one
    // that never stops scaling; the half is the same argument applied once
    // more, and it is applied to the WHOLE table at once so no single card
    // becomes the obvious drain.
    //
    // Y ahora una cuarta parte de aquello, otra vez por decisión del dueño y
    // otra vez sobre la tabla entera: *"el Bebedor de vida ya da con un 6 %
    // suficiente robo de vida"*. Ésa es la vara de medir --- el objeto da 6 %
    // por 2.400 de oro, y la carta a rango 5 daba 5 % gratis, o sea que una
    // carta del reparto valía casi lo mismo que el objeto más caro que vende
    // el drenaje. A 1,25 % con los cinco rangos, la carta es un complemento
    // del objeto y ya no lo sustituye.
    //
    // El número impreso lleva coma decimal y sale de una lista, no de una
    // cuenta: 0,25 × 2 son 0,50, y "+0,50 %" en una carta se lee como un
    // error. Lo que pone la carta es exactamente lo que recibe el jugador.
    describe: (r) => `+${['', '0,25', '0,5', '0,75', '1', '1,25'][r]} % de robo de vida con tus ataques`,
    icon: 'heart',
    family: 'stat',
    maxRank: 5,
    modifiers: [mod('lifesteal', 'flat', 0.0025, 'sed')],
  },
  {
    id: 'ecoSangre',
    name: 'Eco de sangre',
    // Halved with the rest of the drains. Spell vampirism is the caster's
    // version of `Sed` and it compounds the same way -- off spell power, which
    // the shop sells without a ceiling.
    //
    // Y a una cuarta parte con el resto de los drenajes. Es la versión del
    // lanzador de `Sed` y se recorta con ella por lo mismo: si sólo se recorta
    // una de las dos, la otra pasa a ser el drenaje evidente y el reparto
    // vuelve a tener una carta obligatoria.
    describe: (r) => `+${r} % de vampirismo de hechizo`,
    icon: 'spark',
    family: 'stat',
    maxRank: 5,
    modifiers: [mod('spellVamp', 'flat', 0.01, 'ecoSangre')],
  },
  {
    id: 'tuetano',
    name: 'Tuétano',
    describe: (r) => `+${8 * r} % de tenacidad: los aturdimientos duran menos`,
    icon: 'shield',
    family: 'stat',
    maxRank: 4,
    modifiers: [mod('tenacity', 'flat', 0.08, 'tuetano')],
  },
  {
    id: 'pasoCeniza',
    name: 'Paso de ceniza',
    describe: (r) => `+${7 * r} % de evasión`,
    icon: 'boot',
    family: 'stat',
    maxRank: 4,
    modifiers: [mod('evasion', 'flat', 0.07, 'pasoCeniza')],
  },
  {
    id: 'manoFirme',
    name: 'Mano firme',
    // A sixth of what it was, at the owner's numbers: 1/5, 2/10, 3/15, 4/20,
    // 5/25 across the five ranks.
    //
    // 6 % crit and 15 % crit damage on the FIRST rank was the outlier of the
    // whole table. Three ranks reached 18 % and 45 %, which is more than the
    // marksman's own kit grants him, and crit is the one stat that multiplies
    // everything else he buys -- attack speed, damage, lifesteal and the bleed
    // on `Herida abierta`, which triggers on crits and so was being paid twice.
    describe: (r) => `+${r} % de probabilidad crítica y +${5 * r} % de daño crítico`,
    icon: 'sword',
    family: 'stat',
    maxRank: 5,
    modifiers: [
      mod('critChance', 'flat', 0.01, 'manoFirme'),
      mod('critMultiplier', 'flat', 0.05, 'manoFirme'),
    ],
  },
  {
    id: 'cadencia',
    name: 'Cadencia',
    describe: (r) => `+${8 * r} % de reducción de enfriamiento`,
    icon: 'bolt',
    family: 'stat',
    maxRank: 5,
    modifiers: [mod('cooldownReduction', 'flat', 0.08, 'cadencia')],
  },
  {
    id: 'verboRapido',
    name: 'Verbo rápido',
    describe: (r) => `+${12 * r} % de velocidad de lanzamiento`,
    icon: 'spark',
    family: 'stat',
    maxRank: 4,
    modifiers: [mod('castSpeed', 'flat', 0.12, 'verboRapido')],
  },
  {
    id: 'pasoLargo',
    name: 'Paso largo',
    // The one stat no attribute, item or ability grants. In a lane defence,
    // where you stand decides more than what you hit for, and until now the
    // player could not buy a single centimetre of that decision.
    describe: (r) => `+${6 * r} % de velocidad de movimiento`,
    icon: 'boot',
    family: 'stat',
    maxRank: 4,
    modifiers: [mod('moveSpeed', 'pct', 0.06, 'pasoLargo')],
  },
];

/** The six rule cards. These change how combat behaves, not what it adds up to. */
/* The four elemental ones live below, after the relics' header, in ELEMENT_CARDS. */
const RULE_CARDS: DraftCard[] = [
  {
    id: 'heridaAbierta',
    name: 'Herida abierta',
    describe: (r) => `Tus críticos sangran: ${[0, 30, 45, 60][r]} % del golpe durante 3 s`,
    icon: 'sword',
    family: 'regla',
    maxRank: 3,
  },
  {
    id: 'segundaIntencion',
    name: 'Segunda intención',
    // 10/20/30, from 40/65/90. The opener fires once per body and every body
    // in a wave is intact when it arrives, so this is not a burst bonus -- it
    // is a flat multiplier on the first hit of every creep in the game, and
    // +90 % of it was most of a second attack.
    describe: (r) => `+${[0, 10, 20, 30][r]} % de daño al primer golpe contra un enemigo intacto`,
    icon: 'arrow',
    family: 'regla',
    maxRank: 3,
  },
  {
    id: 'luto',
    name: 'Luto',
    describe: (r) =>
      // 5/10/15 %, from 20/32/45. A fraction of MAX health ignores armour,
      // health and the wave it is in, so it was the one card that got better
      // as the creeps got bigger: 45 % of a superelite's bar, chained off
      // every death in a pack, was clearing waves on its own.
      //
      // Y con 5/10/15 lo seguía haciendo. El tanto por ciento era de la vida
      // de cada ALCANZADO, así que un esqueleto de un golpe le quitaba a un
      // bastión lo mismo que otro bastión: tres cuartas partes del daño a los
      // tanques salían de aquí. En quinientas partidas simuladas, con ella
      // ganaba casi todo el mundo y sin ella casi nadie, jugara como jugara
      // (docs/DIFICULTAD.md). Ahora es de la vida del que MUERE: un montón de
      // iguales sigue reventando en cadena y la morralla ya no tumba gigantes.
      `Cada enemigo que muere estalla: los que estén a ${['', '3', '3,6', '4,2'][r]} m reciben el ${[0, 5, 10, 15][r]} % de la vida máxima del muerto`,
    icon: 'flame',
    family: 'regla',
    maxRank: 3,
  },
  {
    id: 'resuello',
    name: 'Resuello',
    // Halved with the rest of the healing. The cooldown is untouched: what
    // makes this card a safety net rather than a sustain engine is how rarely
    // it fires, and that part was never the problem.
    describe: (r) =>
      `Al bajar del 30 % de vida te curas el ${[0, 7.5, 11, 15][r]} % (cada ${[0, 25, 20, 16][r]} s)`,
    icon: 'heal',
    family: 'regla',
    maxRank: 3,
  },
  {
    id: 'peaje',
    name: 'Peaje',
    describe: (r) => `Quien te golpea pierde el ${[0, 4, 6.5, 9][r]} % de su vida máxima`,
    icon: 'shield-bash',
    family: 'regla',
    maxRank: 3,
  },
  {
    id: 'ojoVado',
    name: 'Ojo del vado',
    // Halved, from 10 % a rank to 5 %.
    //
    // This card is not a stat, it is a multiplier on every OTHER purchase the
    // run will make, and that is what the first balance pass missed. A measured
    // turret run bought 43 `Tratado de destreza` by wave 27; Ojo del vado paid
    // for a share of those, each of which bought attack speed, which bought
    // faster kills, which bought more gold. Nothing else in the draft feeds
    // back into itself like this, so nothing else deserved the cut as much.
    describe: (r) => `+${5 * r} % de oro por cada baja`,
    icon: 'eye',
    family: 'regla',
    maxRank: 3,
    // Rarer on the hero it compounds hardest for, and ONLY there.
    //
    // The owner played a Talon run that was decided by the eighteenth wave:
    // two ranks of this card, turret planted, untouchable. Measuring the six
    // seeds showed it was not one run -- the wave this card arrived on was
    // 4, 5, 13, 13, 8 and 4, so HALF of his runs held it before the fifth
    // wave, and the two that got it last are the two that died before the
    // twenty-third.
    //
    // The reserve is the honest place to fix that, because the offer odds are
    // the one thing the player never reads. The number on the card is not:
    // `describe` has no hero, so a per-hero coefficient would print a lie to
    // somebody. Cutting the coefficient was measured anyway and came out
    // inside the noise (45.3 against 47.2 over six seeds), so the global
    // number stayed at 5 % and the other three heroes are untouched.
    //
    // 0.65 and not 0.5: half measured him to no victories at all, and every
    // hero being able to win a solo game is the standing goal. At 0.65 the
    // arrival waves become 4, 18, 13, 30, 8, 31 -- one run in six instead of
    // three -- and he goes from 40.3 waves with a floor of 17 to 49.5 with a
    // floor of 40. The erratic hero became the consistent one.
    //
    // Why a nerf RAISED his mean, which is the part worth remembering: this
    // card is a bet, not a bonus. At wave 4 it pays nothing for several waves
    // while `Mano firme` in the same slot pays at once. The runs that died at
    // 17 and 22 were killed by buying the bet; the runs that survived cashed
    // it into a trivial game. A card that converts early power into late power
    // is a machine for producing bimodal runs, and rarity is the brake.
    //
    // 2026-12-07: taken off and measured, because after the owner's cuts the
    // gold log showed the two runs that got furthest were the two holding
    // three ranks of it, and the two that died on wave 17 had never seen it.
    // That read is wrong and the retry says so -- with the brake off he fell
    // from a mean of 29.8 to 24.2 and from one victory to none. The same log
    // for Bulwark, who has no coefficient here, settles it: his best run took
    // the card never, and the run that took all three ranks on waves 3, 8 and
    // 13 died on 23. The card correlates with a snowballing run because it is
    // bought BY one, not because it causes one. The brake stays.
  },
];

/**
 * The eight relics.
 *
 * Each is a source of damage the player does not press. That is the whole
 * distinction: an ability is a decision, a relic is a consequence of standing
 * somewhere. The hero already has four decisions bound to QWER, and a fifth
 * would be a worse game, not a bigger one.
 */
const RELICS: DraftCard[] = [
  {
    id: 'sudario',
    name: 'Sudario de hojas',
    describe: (r) =>
      `${[0, 1, 2, 3, 5][r]} ${r === 1 ? 'hoja orbita' : 'hojas orbitan'} a tu alrededor y cortan al pasar`,
    icon: 'sword',
    family: 'reliquia',
    maxRank: 4,
  },
  {
    id: 'yunque',
    name: 'Yunque del cielo',
    describe: (r) =>
      `Cada ${[0, 5, 4, 3][r]} ataques cae un rayo${r >= 3 ? ', que salta a 2 enemigos más' : ''}`,
    icon: 'bolt',
    family: 'reliquia',
    maxRank: 3,
  },
  {
    id: 'brasa',
    name: 'Brasa del vado',
    describe: (r) => `Quemas a todo lo que esté a ${[0, 3, 3.6, 4.2, 5][r]} m de ti`,
    icon: 'flame',
    family: 'reliquia',
    maxRank: 4,
  },
  {
    id: 'cosecha',
    name: 'Cosecha de hueso',
    describe: (r) =>
      `Cada baja te da +${['', '1', '1,5', '2'][r]} % de daño hasta el final de la oleada (máx. ${[0, 25, 40, 60][r]} %)`,
    icon: 'crest',
    family: 'reliquia',
    maxRank: 3,
  },
  {
    id: 'fuelle',
    name: 'Fuelle de ánimas',
    describe: (r) => `Cada 12 s levantas un esqueleto aliado (máximo ${[0, 2, 3, 4][r]})`,
    icon: 'anchor-shout',
    family: 'reliquia',
    maxRank: 3,
  },
  {
    id: 'espejo',
    name: 'Espejo roto',
    describe: (r) => `Tus hechizos tienen un ${[0, 25, 35, 45][r]} % de repetirse a media potencia`,
    icon: 'frost',
    family: 'reliquia',
    maxRank: 3,
  },
  {
    id: 'clavo',
    name: 'Clavo de gravedad',
    describe: (r) => `Cada ${[0, 8, 6, 4.5][r]} s arrastras hacia ti al enemigo más lejano a 14 m`,
    icon: 'net',
    family: 'reliquia',
    maxRank: 3,
  },
  {
    id: 'campanario',
    name: 'Campanario',
    describe: (r) =>
      `Cada ${[0, 15, 12, 9][r]} s, una onda a 8 m frena un 40 % a los enemigos y los deja casi sin armadura durante 4 s`,
    icon: 'unbroken',
    family: 'reliquia',
    maxRank: 3,
  },
  // Las cuatro del 24 de diciembre de 2026. El dueño quitó las ocho cartas de
  // Kit --- "ni son atractivas ni se entienden bien" --- y pidió en su lugar
  // más de lo demás. La vara para todas: se entiende leyendo una frase y se ve
  // en pantalla sin que nadie lo explique.
  {
    id: 'disco',
    name: 'Disco solar',
    describe: (r) =>
      `Cada ${[0, 5, 4, 3][r]} s lanzas un disco a 10 m que corta a la ida y a la vuelta. ${says('disco', r)}`,
    icon: 'disc',
    family: 'reliquia',
    maxRank: 3,
  },
  {
    id: 'estrella',
    name: 'Estrella caída',
    describe: (r) =>
      `Cada ${['', '9', '7,5', '6'][r]} s cae una estrella donde haya más enemigos y los aturde 0,5 s. ${says('estrella', r)}`,
    icon: 'star',
    family: 'reliquia',
    maxRank: 3,
  },
  {
    id: 'puno',
    name: 'Puño de gigante',
    describe: (r) =>
      `Cada ${[0, 7, 6, 5][r]} ataques, un puño gigante echa 3 m hacia atrás a tu objetivo y a los que lo rodean. ${says('puno', r)}`,
    icon: 'fist',
    family: 'reliquia',
    maxRank: 3,
  },
  {
    id: 'moneda',
    name: 'Moneda del barquero',
    describe: (r) =>
      `Si un golpe te va a matar, sigues en pie con el ${[0, 20, 35, 50][r]} % de tu vida. Se recarga en ${[0, 120, 100, 80][r]} s`,
    icon: 'coin',
    family: 'reliquia',
    maxRank: 3,
  },
];

/**
 * The four elements.
 *
 * Asked for by the owner: "tiene que haber cartas/reliquias asociados al
 * fuego, hielo, rayo, veneno. Todo tipo de combinaciones y efectos que se te
 * puedan ocurrir."
 *
 * ## What an element is
 *
 * A charge the hero's damage leaves on a body, not damage of its own. Each
 * card applies its element on every instance of damage the hero deals that
 * did not come from the draft itself -- auto-attacks and abilities both, so
 * the Oracle gets the same access to them as Talon does. Charges stack, decay
 * on their own clock, and are read once every half second by `tickElements`.
 *
 * ## Why they are worth having
 *
 * Not for the damage. At the fifty-ninth wave a Talon hits for ten thousand a
 * swing fifty-six times a second; nothing printed below competes with that,
 * and nothing below is meant to. They are worth having because of the table
 * underneath: a body carrying two different elements REACTS, and the six
 * reactions are the only effects in the draft that a player builds by holding
 * two unrelated cards rather than by ranking one up. That is the "sinergias
 * raras" the owner asked the reserve to make possible.
 *
 * See `REACTIONS` for the table and `react` for what each one does.
 */
const ELEMENT_CARDS: DraftCard[] = [
  {
    id: 'yesca',
    name: 'Yesca',
    describe: (r) =>
      // Los números de `elementPower`, no una "fuerza 2x" que no dice de qué.
      `Tus golpes prenden 4 s: quema ${[0, 6, 9, 12][r]} por segundo más el ${[0, 10, 15, 20][r]} % de tu daño y tu poder. Acumula hasta 3`,
    icon: 'flame',
    family: 'elemento',
    element: 'fuego',
    maxRank: 3,
  },
  {
    id: 'escarcha',
    name: 'Escarcha',
    // The one element that is not damage. Its number is a slow per stack and
    // the fourth stack roots, which is why its ceiling is four and not three:
    // a card whose payoff is on the last stack needs the last stack to be
    // reachable inside the three seconds the charge lives.
    describe: (r) =>
      `Tus golpes congelan: -${[0, 6, 9, 12][r]} % de velocidad por acumulación (máx. 4), y la cuarta inmoviliza 0,75 s`,
    icon: 'frost',
    family: 'elemento',
    element: 'hielo',
    maxRank: 3,
  },
  {
    id: 'chispa',
    name: 'Chispa',
    describe: (r) =>
      `Tus golpes cargan al enemigo; a la tercera descarga sobre él y salta a 2 más${['', '', '. Pega un 50 % más que a rango 1', '. Pega el doble que a rango 1'][r]}`,
    icon: 'bolt',
    family: 'elemento',
    element: 'rayo',
    maxRank: 3,
  },
  {
    id: 'savia',
    name: 'Savia negra',
    // Pure damage, and the only element that ignores armour. It is also the
    // weakest per stack and the slowest to pay, which is the trade: five
    // stacks over five seconds against fire's three over four.
    describe: (r) =>
      `Tus golpes envenenan 5 s: ${[0, 4, 6, 8][r]} de daño puro por segundo más el ${[0, 10, 15, 20][r]} % de tu daño y tu poder. Acumula hasta 5`,
    icon: 'venom',
    family: 'elemento',
    element: 'veneno',
    maxRank: 3,
  },
];

/**
 * The four elemental branches, twenty nodes.
 *
 * Shape, per branch: the element card is the gate, two nodes hang off it at
 * rank 2, one node hangs off each of those, and the capstone needs the gate
 * maxed plus either of the two deep nodes. Twelve ranks up one side, eighteen
 * for the whole branch, against ~47 choices in a sixty-wave run -- which is
 * the whole point: see docs/ARBOL_DE_CARTAS.md section 3.
 *
 * Where the design document gave a per-rank number, it is the number here.
 * Where it gave none -- Pira's radius, Carámbano's damage -- the comment on
 * that card says so and says what I chose.
 */
const FIRE_NODES: DraftCard[] = [
  {
    id: 'fuego.pavesa',
    name: 'Pavesa',
    describe: (r) =>
      r === 1
        ? '+1 acumulación máxima de fuego (de 3 a 4)'
        : `+${r} acumulaciones máximas de fuego (de 3 a ${3 + r})`,
    icon: 'flame',
    family: 'elemento',
    element: 'fuego',
    maxRank: 3,
    requires: at('yesca', 2),
  },
  {
    id: 'fuego.tizon',
    name: 'Tizón',
    describe: (r) => `La quema dura ${['', '1,5', '3', '4,5'][r]} s más (de 4 s a ${['', '5,5', '7', '8,5'][r]} s)`,
    icon: 'flame',
    family: 'elemento',
    element: 'fuego',
    maxRank: 3,
    requires: at('yesca', 2),
  },
  {
    id: 'fuego.horno',
    name: 'Horno',
    describe: (r) => `Lo que arde recibe +${[0, 6, 9, 12][r]} % de todo el daño que le hagas`,
    icon: 'flame',
    family: 'elemento',
    element: 'fuego',
    maxRank: 3,
    requires: at('fuego.pavesa', 2),
  },
  {
    id: 'fuego.hoguera',
    // "Pira" in the design document, renamed: `Pira` is already the Brasa's
    // Sed evolution, and two different things with one name on the same shelf
    // is a bug in the interface whatever the engine does. Same for Ventisca
    // (the Campanario's ice evolution) and Miasma (the Espejo's poison one).
    name: 'Hoguera',
    // The document gives no radius. 3 / 4 / 5 m, which puts rank 1 at the
    // Brasa's own aura and rank 3 just inside Fulgor's burst.
    describe: (r) =>
      `Al morir ardiendo prende a los enemigos a ${[0, 3, 4, 5][r]} m con la mitad de sus acumulaciones`,
    icon: 'flame',
    family: 'elemento',
    element: 'fuego',
    maxRank: 3,
    requires: at('fuego.tizon', 2),
  },
  {
    id: 'fuego.infierno',
    name: 'Infierno',
    describe: (r) =>
      `Al llegar a la acumulación máxima el fuego estalla: reparte de golpe el ${[0, 50, 75, 100][r]} % de la quema que quedaba, a 3 m`,
    icon: 'flame',
    family: 'elemento',
    element: 'fuego',
    maxRank: 3,
    requires: allOf(maxed('yesca'), anyOf(at('fuego.horno', 2), at('fuego.hoguera', 2))),
  },
  {
    id: 'fuego.bola',
    name: 'Bola de fuego',
    describe: (r) =>
      `Cada ${[0, 5, 4, 3][r]} s lanzas una bola de fuego que estalla y prende a los enemigos a 2,5 m. ${says('bola', r)}`,
    icon: 'meteor',
    family: 'elemento',
    element: 'fuego',
    maxRank: 3,
    requires: at('yesca', 1),
  },
  {
    id: 'fuego.estela',
    name: 'Estela de ascuas',
    describe: (r) => `Al andar dejas fuego detrás de ti durante ${[0, 2, 3, 4][r]} s: prende a quien lo pise`,
    icon: 'boot',
    family: 'elemento',
    element: 'fuego',
    maxRank: 3,
    requires: at('yesca', 2),
  },
];

const ICE_NODES: DraftCard[] = [
  {
    id: 'hielo.cepo',
    // "Ventisca" in the document; see the note on Hoguera.
    name: 'Cepo',
    // El tanto por ciento es del 25-12-2026. El hielo sólo frenaba, y a un
    // tanque frenarlo no lo mata: ir a hielo ganaba una de cada cuatro.
    describe: (r) =>
      `Quien queda inmovilizado pierde el ${[0, 2, 3, 4][r]} % de su vida máxima y sigue quieto ${['', '1', '1,25', '1,5'][r]} s, en vez de 0,75`,
    icon: 'frost',
    family: 'elemento',
    element: 'hielo',
    maxRank: 3,
    requires: at('escarcha', 2),
  },
  {
    id: 'hielo.rompehielos',
    name: 'Rompehielos',
    describe: (r) => `Haces +${[0, 10, 15, 20][r]} % de daño a lo que lleve hielo encima`,
    icon: 'frost',
    family: 'elemento',
    element: 'hielo',
    maxRank: 3,
    requires: at('escarcha', 2),
  },
  {
    id: 'hielo.carambano',
    name: 'Carámbano',
    // The document gives no damage. Ice is the one element whose power is a
    // fraction of move speed and not a number of points, so the shard cannot
    // be a share of the charge like Infierno's is -- it has to be computed
    // from the hero, and it is, in `shardDamage`.
    describe: (r) =>
      `Al acabar el inmovilizado estalla en esquirlas a 3 m: ${[0, 12, 18, 24][r]} de daño más el ${[0, 30, 45, 60][r]} % de tu daño y tu poder, y dejan hielo`,
    icon: 'frost',
    family: 'elemento',
    element: 'hielo',
    maxRank: 3,
    requires: at('hielo.cepo', 2),
  },
  {
    id: 'hielo.permafrost',
    name: 'Permafrost',
    describe: (r) => `Las acumulaciones de hielo tardan ${[0, 1, 2, 3][r]} s más en caducar (de 3 s a ${3 + [0, 1, 2, 3][r]} s)`,
    icon: 'frost',
    family: 'elemento',
    element: 'hielo',
    maxRank: 3,
    requires: at('hielo.rompehielos', 2),
  },
  {
    id: 'hielo.invierno',
    name: 'Invierno',
    describe: (r) =>
      `Cada enemigo inmovilizado te da +${[0, 3, 4, 5][r]} % de velocidad de ataque mientras lo esté (cuentan hasta ${CROWD_COUNTED})`,
    icon: 'frost',
    family: 'elemento',
    element: 'hielo',
    maxRank: 3,
    requires: allOf(maxed('escarcha'), anyOf(at('hielo.carambano', 2), at('hielo.permafrost', 2))),
  },
  {
    id: 'hielo.lanza',
    name: 'Lanza de hielo',
    describe: (r) =>
      `Cada ${[0, 6, 5, 4][r]} s una lanza atraviesa a todos en 12 m y les pone ${r} de hielo. ${says('lanza', r)}`,
    icon: 'lance',
    family: 'elemento',
    element: 'hielo',
    maxRank: 3,
    requires: at('escarcha', 1),
  },
  {
    id: 'hielo.coraza',
    name: 'Coraza de hielo',
    describe: (r) =>
      `Cada ${[0, 14, 12, 10][r]} s te cubre una coraza que aguanta el ${[0, 8, 12, 16][r]} % de tu vida. Al romperse congela a los enemigos a 4 m`,
    icon: 'shield',
    family: 'elemento',
    element: 'hielo',
    maxRank: 3,
    requires: at('escarcha', 2),
  },
];

const BOLT_NODES: DraftCard[] = [
  {
    id: 'rayo.arco',
    name: 'Arco',
    describe: (r) =>
      r === 1
        ? 'La descarga salta a 1 enemigo más (de 2 a 3)'
        : `La descarga salta a ${r} enemigos más (de 2 a ${2 + r})`,
    icon: 'bolt',
    family: 'elemento',
    element: 'rayo',
    maxRank: 3,
    requires: at('chispa', 2),
  },
  {
    id: 'rayo.estatica',
    name: 'Estática',
    // Reworded from the document, which said "cada acumulación de rayo activa",
    // with no bound: forty charged creeps at three stacks each would have been
    // +960 % attack speed. Scoped to the most-charged body, so the ceiling is
    // three stacks and the card tops out at +24 %.
    describe: (r) =>
      `Cada acumulación de rayo sobre el enemigo más cargado te da +${[0, 4, 6, 8][r]} % de velocidad de ataque`,
    icon: 'bolt',
    family: 'elemento',
    element: 'rayo',
    maxRank: 3,
    requires: at('chispa', 2),
  },
  {
    id: 'rayo.relampago',
    name: 'Relámpago',
    describe: (r) =>
      r === 1
        ? 'Cada salto de la descarga deja 1 acumulación de rayo en quien toca'
        : `Cada salto de la descarga deja ${r} acumulaciones de rayo en quien toca`,
    icon: 'bolt',
    family: 'elemento',
    element: 'rayo',
    maxRank: 3,
    requires: at('rayo.arco', 2),
  },
  {
    id: 'rayo.conductor',
    name: 'Conductor',
    describe: (r) => `-${[0, 10, 15, 20][r]} % de enfriamiento mientras tengas un enemigo cargado de rayo`,
    icon: 'bolt',
    family: 'elemento',
    element: 'rayo',
    maxRank: 3,
    requires: at('rayo.estatica', 2),
  },
  {
    id: 'rayo.tormenta',
    name: 'Tormenta',
    describe: (r) => `La descarga deja de saltar: golpea a todo lo que haya a ${[0, 4, 5, 6][r]} m`,
    icon: 'bolt',
    family: 'elemento',
    element: 'rayo',
    maxRank: 3,
    requires: allOf(maxed('chispa'), anyOf(at('rayo.relampago', 2), at('rayo.conductor', 2))),
  },
  {
    id: 'rayo.orbes',
    name: 'Orbes de tormenta',
    describe: (r) =>
      `${r === 1 ? 'Un orbe gira a tu alrededor y dispara' : `${r} orbes giran a tu alrededor y cada uno dispara`} un rayo cada 2 s a un enemigo a 9 m. ${says('orbe', r)}`,
    icon: 'orbs',
    family: 'elemento',
    element: 'rayo',
    maxRank: 3,
    requires: at('chispa', 1),
  },
  {
    id: 'rayo.sobrecarga',
    name: 'Sobrecarga',
    describe: (r) =>
      `Al usar una habilidad cae un rayo sobre los ${[0, 2, 3, 4][r]} enemigos más cercanos. ${says('sobrecarga', r)}`,
    icon: 'bolt',
    family: 'elemento',
    element: 'rayo',
    maxRank: 3,
    requires: at('chispa', 2),
  },
];

const POISON_NODES: DraftCard[] = [
  {
    id: 'veneno.pudricion',
    name: 'Pudrición',
    describe: (r) =>
      r === 1
        ? '+1 acumulación máxima de veneno (de 5 a 6)'
        : `+${r} acumulaciones máximas de veneno (de 5 a ${5 + r})`,
    icon: 'venom',
    family: 'elemento',
    element: 'veneno',
    maxRank: 3,
    requires: at('savia', 2),
  },
  {
    id: 'veneno.esporas',
    // "Miasma" in the document; see the note on Hoguera.
    name: 'Esporas',
    describe: (r) => `Al morir envenenado contagia a ${r + 1} enemigos a 4 m`,
    icon: 'venom',
    family: 'elemento',
    element: 'veneno',
    maxRank: 3,
    requires: at('savia', 2),
  },
  {
    id: 'veneno.virulencia',
    name: 'Virulencia',
    // Rewritten, and the reason matters. The document said "-25/35/50 % de
    // curación recibida", and nothing in this game heals a creep: no creep
    // has healthRegen, no creep ability mends, and the only `applyHeal` calls
    // on the enemy side do not exist. The card would have printed a number the
    // player never receives, which is the one thing the project forbids.
    // Armour instead, because poison is the element that ignores it and this
    // hands the rest of the build what the poison already enjoys.
    describe: (r) => `El envenenado pierde ${[0, 3, 4, 5][r]} % de armadura por cada acumulación de veneno`,
    icon: 'venom',
    family: 'elemento',
    element: 'veneno',
    maxRank: 3,
    requires: at('veneno.pudricion', 2),
  },
  {
    id: 'veneno.plaga',
    name: 'Plaga',
    describe: (r) => `El contagio hereda el ${[0, 60, 80, 100][r]} % de las acumulaciones en vez de la mitad`,
    icon: 'venom',
    family: 'elemento',
    element: 'veneno',
    maxRank: 3,
    requires: at('veneno.esporas', 2),
  },
  {
    id: 'veneno.necrosis',
    name: 'Necrosis',
    describe: (r) =>
      `Cada enemigo envenenado en el campo te cura el ${['', '0,2', '0,3', '0,4'][r]} % de tu vida máxima por segundo (cuentan hasta ${CROWD_COUNTED})`,
    icon: 'venom',
    family: 'elemento',
    element: 'veneno',
    maxRank: 3,
    requires: allOf(maxed('savia'), anyOf(at('veneno.virulencia', 2), at('veneno.plaga', 2))),
  },
  {
    id: 'veneno.frasco',
    name: 'Frasco de ponzoña',
    describe: (r) =>
      `Cada ${[0, 7, 6, 5][r]} s lanzas un frasco que deja un charco de 3 m durante 4 s: envenena a quien lo pise`,
    icon: 'flask',
    family: 'elemento',
    element: 'veneno',
    maxRank: 3,
    requires: at('savia', 1),
  },
  {
    id: 'veneno.letal',
    name: 'Dosis letal',
    describe: (r) =>
      `Quien lleve 3 acumulaciones de veneno o más muere en el acto al bajar del ${[0, 6, 9, 12][r]} % de vida`,
    icon: 'skull',
    family: 'elemento',
    element: 'veneno',
    maxRank: 3,
    requires: at('savia', 2),
  },
];

/**
 * The reaction zone, thirteen nodes.
 *
 * Every pair node asks for **both** of its elements at rank 2, which is the
 * dependency the owner was after: it rewards building sideways instead of
 * upwards, and it finally puts the six reactions -- built, finished, and until
 * now supported by no card at all -- into a build on purpose.
 *
 * Three of these are reworded from the design document, and each says why on
 * itself: Fulgor cegador, Cadena fría and Lentitud contagiosa all described an
 * effect the base reaction does not have.
 */
const REACTION_NODES: DraftCard[] = [
  {
    id: 'rx.vaporDenso',
    name: 'Vapor denso',
    describe: (r) => `El vapor quita el ${[0, 35, 45, 55][r]} % de armadura en vez del 25 %`,
    icon: 'frost',
    family: 'reaccion',
    maxRank: 3,
    requires: allOf(at('yesca', 2), at('escarcha', 2)),
  },
  {
    id: 'rx.hervor',
    name: 'Hervor',
    describe: (r) => `El vapor escalda a ${[0, 5, 6, 7][r]} m en vez de a 3,5 m`,
    icon: 'flame',
    family: 'reaccion',
    maxRank: 3,
    requires: allOf(at('yesca', 2), at('escarcha', 2)),
  },
  {
    id: 'rx.fulgorCegador',
    name: 'Fulgor cegador',
    // Reworded. The document said the blinded "fallan el 15/25/35 % de sus
    // ataques", and the engine has no attacker-side miss: `evasion` is the
    // defender's dodge and nothing else rolls. Same job, written as what the
    // engine actually does to them.
    describe: (r) => `Los alcanzados por el fulgor quedan deslumbrados: -${[0, 15, 25, 35][r]} % de daño durante 3 s`,
    icon: 'eye',
    family: 'reaccion',
    maxRank: 3,
    requires: allOf(at('yesca', 2), at('chispa', 2)),
  },
  {
    id: 'rx.ecoFulgor',
    name: 'Eco de fulgor',
    describe: (r) => `El fulgor se repite 1 s después, al ${[0, 30, 45, 60][r]} % de potencia`,
    icon: 'spark',
    family: 'reaccion',
    maxRank: 3,
    requires: allOf(at('yesca', 2), at('chispa', 2)),
  },
  {
    id: 'rx.cargaHueca',
    name: 'Carga hueca',
    describe: (r) => `La combustión cuenta las acumulaciones de veneno x${['', '1,5', '1,75', '2'][r]}`,
    icon: 'net',
    family: 'reaccion',
    maxRank: 3,
    requires: allOf(at('yesca', 2), at('savia', 2)),
  },
  {
    id: 'rx.rescoldo',
    name: 'Rescoldo',
    describe: (r) =>
      r === 1
        ? 'La combustión deja fuego en el suelo 4 s: 1 acumulación a quien lo pise'
        : `La combustión deja fuego en el suelo 4 s: ${r} acumulaciones a quien lo pise`,
    icon: 'flame',
    family: 'reaccion',
    maxRank: 3,
    requires: allOf(at('yesca', 2), at('savia', 2)),
  },
  {
    id: 'rx.cadenaFria',
    name: 'Cadena fría',
    // Reworded. The document said "la conducción alcanza a +2/3/4 enemigos",
    // but the base superconduction reaches nobody -- it hits the one body and
    // drives its frost to the stop. So this card is what CREATES the chain.
    describe: (r) => `La superconducción salta a ${[0, 2, 3, 4][r]} enemigos a 6 m`,
    icon: 'bolt',
    family: 'reaccion',
    maxRank: 3,
    requires: allOf(at('escarcha', 2), at('chispa', 2)),
  },
  {
    id: 'rx.heladaConducida',
    name: 'Helada conducida',
    describe: (r) =>
      r === 1
        ? 'Los alcanzados por la superconducción quedan con 1 acumulación de hielo'
        : `Los alcanzados por la superconducción quedan con ${r} acumulaciones de hielo`,
    icon: 'frost',
    family: 'reaccion',
    maxRank: 3,
    requires: allOf(at('escarcha', 2), at('chispa', 2)),
  },
  {
    id: 'rx.huesoQuebrado',
    name: 'Hueso quebrado',
    describe: (r) => `La gangrena quita el ${[0, 15, 20, 25][r]} % de armadura mientras le dure el veneno`,
    icon: 'shield',
    family: 'reaccion',
    maxRank: 3,
    requires: allOf(at('escarcha', 2), at('savia', 2)),
  },
  {
    id: 'rx.lentitudContagiosa',
    name: 'Lentitud contagiosa',
    // Reworded. The document said "la ralentización se extiende", but gangrene
    // SPENDS the frost -- after it there is no slow left to extend. So the
    // card leaves one behind, at the slow a single ice stack is worth.
    describe: (r) => `La gangrena deja una ralentización del 25 % a ${[0, 2, 3, 4][r]} m durante 3 s`,
    icon: 'boot',
    family: 'reaccion',
    maxRank: 3,
    requires: allOf(at('escarcha', 2), at('savia', 2)),
  },
  {
    id: 'rx.lineaLarga',
    name: 'Línea larga',
    describe: (r) => `La corrosión alcanza ${[0, 4, 6, 8][r]} m más (de 7 m a ${7 + [0, 4, 6, 8][r]} m)`,
    icon: 'arrow',
    family: 'reaccion',
    maxRank: 3,
    requires: allOf(at('chispa', 2), at('savia', 2)),
  },
  {
    id: 'rx.acido',
    name: 'Ácido',
    // The base corrosion already copies the whole stack across, so this is a
    // FLOOR and not a replacement: it is what makes a one-stack poison worth
    // spreading.
    describe: (r) => `El veneno transmitido nunca empieza con menos de ${[0, 2, 3, 4][r]} acumulaciones`,
    icon: 'net',
    family: 'reaccion',
    maxRank: 3,
    requires: allOf(at('chispa', 2), at('savia', 2)),
  },
  {
    id: 'rx.catalisis',
    name: 'Catálisis',
    // The node that makes the whole zone worth building. At rank 3 the wait
    // between reactions on one body falls from a second and a half to eight
    // tenths, which is the difference between a reaction being an occasional
    // event and being the engine of the build.
    describe: (r) =>
      `-${['', '0,3', '0,5', '0,7'][r]} s de espera entre reacciones (de 1,5 s a ${['', '1,2', '1', '0,8'][r]} s)`,
    icon: 'unbroken',
    family: 'reaccion',
    maxRank: 3,
    requires: { kind: 'elements', count: 2, rank: 2 },
  },
  {
    id: 'rx.detonante',
    name: 'Detonante',
    // Las otras dos reacciones no pegan: Gangrena y Corrosión mueven veneno.
    // Por eso la carta nombra las cuatro que sí, en vez de decir "todas".
    describe: (r) => `Vapor, Fulgor, Combustión y Superconducción hacen un ${[0, 15, 25, 35][r]} % más de daño`,
    icon: 'spark',
    family: 'reaccion',
    maxRank: 3,
    requires: { kind: 'elements', count: 2, rank: 2 },
  },
];

/**
 * The four attributes the engine computed and no card ever bought.
 *
 * `armor`, `magicResist`, `healthRegen` and `attackRange` are all read every
 * tick by combat; until now the only way to move them was the shop. Note that
 * `magicResist` is a fraction and not a number of points, which is why
 * Salmuera is written as a percentage.
 */
const TRUNK_STATS: DraftCard[] = [
  {
    id: 'corteza',
    name: 'Corteza',
    describe: (r) => `+${4 * r} de armadura`,
    icon: 'shield',
    family: 'stat',
    maxRank: 4,
    modifiers: [mod('armor', 'flat', 4, 'corteza')],
  },
  {
    id: 'salmuera',
    name: 'Salmuera',
    describe: (r) => `+${4 * r} % de resistencia mágica`,
    icon: 'shield-bash',
    family: 'stat',
    maxRank: 4,
    modifiers: [mod('magicResist', 'flat', 0.04, 'salmuera')],
  },
  {
    id: 'rescoldoVital',
    name: 'Rescoldo vital',
    // Era +1,5 puntos por segundo y por rango: con quinientos de vida se nota
    // y con treinta mil no es nada. El 0,3 % de quinientos es ese mismo punto y
    // medio, y crece con el héroe. Lo paga `tickVital`.
    describe: (r) => `Recuperas el ${['', '0,3', '0,6', '0,9', '1,2'][r]} % de tu vida máxima cada segundo`,
    icon: 'heart',
    family: 'stat',
    maxRank: 4,
  },
  {
    id: 'vistaLarga',
    name: 'Vista larga',
    // The "hasta el tope" is not padding. `REACH_CAP` in combat.ts holds
    // attackRange to +60 % over the hero's base, and this card feeds the same
    // pool as `book.reach` and the `reach` attribute, so a hero already at the
    // ceiling gets nothing from it. Printing +16 % without saying so would be
    // the same lie as Cadencia promising cooldown that nothing read: the number
    // on the card has to be the number the player gets, or the card has to say
    // where it stops.
    describe: (r) => `+${4 * r} % de alcance de ataque (hasta el tope de alcance)`,
    icon: 'eye',
    family: 'stat',
    maxRank: 4,
    modifiers: [mod('attackRange', 'pct', 0.04, 'vistaLarga')],
  },
  {
    id: 'vigor',
    name: 'Vigor',
    describe: (r) => `+${5 * r} % de vida máxima`,
    icon: 'heart',
    family: 'stat',
    maxRank: 4,
    modifiers: [mod('maxHealth', 'pct', 0.05, 'vigor')],
  },
  {
    id: 'filoAncestral',
    name: 'Filo ancestral',
    describe: (r) => `+${4 * r} % de daño de ataque y de poder de hechizo`,
    icon: 'sword',
    family: 'stat',
    maxRank: 4,
    modifiers: [
      mod('attackDamage', 'pct', 0.04, 'filoAncestral'),
      mod('spellPower', 'pct', 0.04, 'filoAncestral'),
    ],
  },
];

/** Four more rules. No dependencies: these are trunk, like the six above. */
const TRUNK_RULES: DraftCard[] = [
  {
    id: 'inercia',
    name: 'Inercia',
    describe: (r) => `Tras una baja, +${[0, 15, 22, 30][r]} % de velocidad de movimiento durante 2 s`,
    icon: 'boot',
    family: 'regla',
    maxRank: 3,
  },
  {
    id: 'castigo',
    name: 'Castigo',
    describe: (r) => `+${[0, 12, 18, 25][r]} % de daño contra enemigos por debajo del 30 % de vida`,
    icon: 'fist',
    family: 'regla',
    maxRank: 3,
  },
  {
    id: 'avalancha',
    name: 'Avalancha',
    describe: (r) =>
      `Tu daño en área sube un ${[0, 4, 6, 8][r]} % por cada enemigo alcanzado, hasta 5 (máx. +${[0, 20, 30, 40][r]} %)`,
    icon: 'arrow-rain',
    family: 'regla',
    maxRank: 3,
  },
  {
    id: 'tregua',
    name: 'Tregua',
    describe: (r) => `Al limpiar una oleada te curas el ${[0, 8, 12, 16][r]} % de tu vida máxima`,
    icon: 'heal',
    family: 'regla',
    maxRank: 3,
  },
  {
    id: 'frenesi',
    name: 'Frenesí',
    describe: (r) =>
      `Cada enemigo que matas te da +${[0, 3, 4, 5][r]} % de velocidad de ataque durante 4 s. Se acumula hasta 10 veces`,
    icon: 'claws',
    family: 'regla',
    maxRank: 3,
  },
  {
    id: 'golpeDoble',
    name: 'Golpe doble',
    describe: (r) => `Tus ataques tienen un ${[0, 8, 12, 16][r]} % de golpear dos veces`,
    icon: 'twin',
    family: 'regla',
    maxRank: 3,
  },
];

export const DRAFT_CARDS: DraftCard[] = [
  ...STAT_CARDS,
  ...TRUNK_STATS,
  ...RULE_CARDS,
  ...TRUNK_RULES,
  ...ELEMENT_CARDS,
  ...FIRE_NODES,
  ...ICE_NODES,
  ...BOLT_NODES,
  ...POISON_NODES,
  ...REACTION_NODES,
  ...RELICS,
];

const BY_ID = new Map(DRAFT_CARDS.map((c) => [c.id, c]));

export function draftCard(id: string): DraftCard | undefined {
  return BY_ID.get(id);
}

/** 0 for an id that is not a card, which is what `requirementMet` expects. */
const maxRankOf = (id: string): number => BY_ID.get(id)?.maxRank ?? 0;

/** Ranks are read this often. */
const rk = (d: HeroDraft, id: string): number => d.ranks.get(id) ?? 0;

/**
 * The fifty-nine evolutions: eleven named, forty-eight elemental (see
 * `ELEMENTAL_EVOLUTIONS` just below).
 *
 * Not offered as cards. A player who has taken a relic to its last rank and
 * put two ranks into the card beside it has already made the decision; asking
 * them to make it a third time with a card draw would only be a chance to be
 * denied it. They happen the moment both conditions are true, and the draft
 * screen says which card would do it -- see `completesEvolution`.
 */
// ───────────────────────────────────────────────────────────────────────────
// Elements
// ───────────────────────────────────────────────────────────────────────────
//
// The vocabulary lives up here, above the evolution catalogue, because the
// catalogue is built from it at module load: thirty-two of the evolutions
// are generated by walking ELEMENTS. Move this block back down and the
// module throws on import -- and TypeScript will not warn you, because the
// read happens inside the arrow function handed to flatMap.

export type Element = 'fuego' | 'hielo' | 'rayo' | 'veneno';

export const ELEMENTS: Element[] = ['fuego', 'hielo', 'rayo', 'veneno'];

/** Which card applies which element. Read by the planner in src/ui. */
export const ELEMENT_CARD: Record<Element, string> = {
  fuego: 'yesca',
  hielo: 'escarcha',
  rayo: 'chispa',
  veneno: 'savia',
};

/**
 * Every relic, crossed with every element.
 *
 * The owner asked for this in one line: *"Me faltan evoluciones. Que pasa si
 * mezclamos Brasa del vado y chispa? o Brasa del vado y Savia Negra? Hay que
 * rellenar todas las evoluciones posibles."*
 *
 * The first pass had four of these -- one element per relic, picked by taste
 * -- which left twenty-eight holes a player could walk into and find nothing.
 * The table below has no holes: eight relics times four elements, thirty-two
 * rows, and every pair of a maxed relic and an element card at rank II fuses
 * into something.
 *
 * ## Why they are all the same shape
 *
 * Each one makes a source of damage the player does NOT press start applying
 * an element. That is deliberate and it is the whole design:
 *
 *  - A relic is already a consequence of standing somewhere. Giving it a
 *    second number would make it a bigger relic; giving it an element makes it
 *    a different one, because elements REACT and numbers do not.
 *  - The variety comes from the relic, not from the evolution. The Sudario
 *    applies its element four times a second to whatever is touching the hero;
 *    the Campanario applies it to eight metres of lane once every nine
 *    seconds. Those are not the same card even when the sentence is.
 *  - And thirty-two bespoke effects would be thirty-two things to balance,
 *    thirty-two things to break, and thirty-two lies waiting to be written on
 *    a card. One mechanism, named thirty-two ways, is honest at every row.
 *
 * A relic can hold several of these at once: a maxed Brasa on a hero holding
 * all four element cards at rank II burns, freezes, charges and poisons
 * everything in its ring, which is a reaction every one and a half seconds on
 * every body in it. That is a very narrow build and it should be allowed to
 * be exactly that good.
 */
const RELIC_ELEMENT_NAMES: Record<string, Record<Element, string>> = {
  sudario: { fuego: 'Sudario de ascuas', hielo: 'Sudario de agujas', rayo: 'Sudario de chispas', veneno: 'Sudario de ortigas' },
  yunque: { fuego: 'Yunque al rojo', hielo: 'Yunque de granizo', rayo: 'Pararrayos', veneno: 'Yunque corroído' },
  brasa: { fuego: 'Incendio', hielo: 'Vaho del vado', rayo: 'Brasa estática', veneno: 'Brasa pútrida' },
  cosecha: { fuego: 'Cosecha de ceniza', hielo: 'Cosecha de escarcha', rayo: 'Cosecha de ámbar', veneno: 'Cosecha de esporas' },
  fuelle: { fuego: 'Fuelle de pira', hielo: 'Fuelle de helada', rayo: 'Fuelle de tormenta', veneno: 'Fuelle de miasma' },
  espejo: { fuego: 'Espejo de llamas', hielo: 'Espejo de aguanieve', rayo: 'Espejo de relámpago', veneno: 'Miasma' },
  clavo: { fuego: 'Clavo candente', hielo: 'Clavo de hielo', rayo: 'Clavo imantado', veneno: 'Clavo séptico' },
  campanario: { fuego: 'Campanario de rescoldo', hielo: 'Ventisca', rayo: 'Campanario de truenos', veneno: 'Campanario de peste' },
  disco: { fuego: 'Disco ardiente', hielo: 'Disco de escarcha', rayo: 'Disco voltaico', veneno: 'Disco ponzoñoso' },
  estrella: { fuego: 'Estrella en llamas', hielo: 'Cometa', rayo: 'Estrella fulgurante', veneno: 'Estrella podrida' },
  puno: { fuego: 'Puño candente', hielo: 'Puño glacial', rayo: 'Puño del trueno', veneno: 'Puño gangrenado' },
  moneda: { fuego: 'Moneda de brasas', hielo: 'Moneda helada', rayo: 'Moneda cargada', veneno: 'Moneda maldita' },
};

/** What each relic does with the element it has been given. */
const RELIC_ELEMENT_VERB: Record<string, string> = {
  sudario: 'Cada corte de las hojas aplica',
  yunque: 'Cada rayo del Yunque, y cada salto suyo, aplica',
  brasa: 'El aura de la Brasa aplica a todo lo que quema',
  cosecha: 'Cada baja cercana deja, en todo lo que haya a 4 m,',
  fuelle: 'Cada golpe de tus esqueletos aplica',
  espejo: 'Cada copia del Espejo deja dos acumulaciones, a 6 m de ti, de',
  clavo: 'El Clavo aplica a lo que arrastra',
  campanario: 'La onda del Campanario aplica a todo lo que alcanza',
  disco: 'El disco, a la ida y a la vuelta, aplica',
  estrella: 'La estrella aplica a todo lo que aplasta',
  puno: 'El puñetazo aplica a todos los que empuja',
  moneda: 'Al salvarte, la moneda deja a todo lo que haya a 6 m dos acumulaciones de',
};

const ELEMENT_NOUN: Record<Element, string> = {
  fuego: 'fuego',
  hielo: 'hielo',
  rayo: 'rayo',
  veneno: 'veneno',
};

/** `evo.<reliquia>.<elemento>`. Also the key `relicElements` looks up. */
export const elementalEvoId = (relic: string, element: Element): string => `evo.${relic}.${element}`;

/** The twelve relics' ids, in catalogue order. */
const RELIC_IDS = [
  'sudario',
  'yunque',
  'brasa',
  'cosecha',
  'fuelle',
  'espejo',
  'clavo',
  'campanario',
  'disco',
  'estrella',
  'puno',
  'moneda',
] as const;

const ELEMENTAL_EVOLUTIONS: DraftEvolution[] = RELIC_IDS.flatMap((relic) =>
  ELEMENTS.map((element) => ({
    id: elementalEvoId(relic, element),
    name: RELIC_ELEMENT_NAMES[relic]![element],
    description: `${RELIC_ELEMENT_VERB[relic]} ${ELEMENT_NOUN[element]}.`,
    relic,
    card: ELEMENT_CARD[element],
    cardRank: 2,
  })),
);

export const EVOLUTIONS: DraftEvolution[] = [
  ...ELEMENTAL_EVOLUTIONS,
  {
    id: 'molino',
    name: 'Molino de alba',
    description:
      'Siete hojas, más grandes y más rápidas, y cada crítico lanza una hacia fuera: se clava en el primer enemigo a 9 m.',
    relic: 'sudario',
    card: 'manoFirme',
    cardRank: 2,
  },
  {
    id: 'tormenta',
    name: 'Tormenta anclada',
    description: 'El rayo deja de contar ataques: cae solo, cada 1,5 s, sobre el enemigo con más vida.',
    relic: 'yunque',
    card: 'cadencia',
    cardRank: 2,
  },
  {
    id: 'pira',
    name: 'Pira',
    // 5 %, from 35 %. The aura burns everything in a ring twice a second, so
    // the fraction is multiplied by a body count the player controls by
    // standing still: a third of that, in a pack of twenty, was a hero who
    // could not be killed by the thing he was standing in.
    //
    // Y a 1,25 %, un cuarto, con el resto de los drenajes del reparto. Esto
    // tambien es robo de vida aunque no use la estadistica: cura una fraccion
    // del dano que haces, que es exactamente lo que hace `Sed`.
    description: 'El aura te cura el 1,25 % de todo lo que quema.',
    relic: 'brasa',
    card: 'sed',
    cardRank: 2,
  },
  {
    id: 'siega',
    name: 'Siega',
    description: 'Cada baja estalla: el 14 % de la vida máxima del muerto a los que estén a 2,8 m. Y el tope de daño se dobla.',
    relic: 'cosecha',
    card: 'luto',
    cardRank: 2,
  },
  {
    id: 'osario',
    name: 'Osario',
    description: 'Tus esqueletos estallan al morir, y puedes tener ocho.',
    relic: 'fuelle',
    card: 'peaje',
    cardRank: 2,
  },
  {
    id: 'salaEspejos',
    name: 'Sala de espejos',
    description: 'La copia sale a potencia completa, y hay un 15 % de una tercera.',
    relic: 'espejo',
    card: 'verboRapido',
    cardRank: 2,
  },
  {
    id: 'singularidad',
    name: 'Singularidad',
    description: 'En vez de arrastrar a uno, arrastra a todos los de 14 m a un punto y los deja quietos 1,5 s.',
    relic: 'clavo',
    card: 'campanario',
    cardRank: 2,
  },
  {
    id: 'eclipse',
    name: 'Eclipse',
    description: 'Lanzas tres discos en abanico en vez de uno, y llegan a 14 m.',
    relic: 'disco',
    card: 'vistaLarga',
    cardRank: 2,
  },
  {
    id: 'lluviaEstrellas',
    name: 'Lluvia de estrellas',
    description: 'Caen tres estrellas en vez de una.',
    relic: 'estrella',
    card: 'avalancha',
    cardRank: 2,
  },
  {
    id: 'titan',
    name: 'Puño de titán',
    description: 'El puñetazo pega el doble y deja aturdidos 1 s a todos los que empuja.',
    relic: 'puno',
    card: 'castigo',
    cardRank: 2,
  },
  {
    id: 'obolo',
    name: 'Óbolo eterno',
    description: 'Al salvarte, además te cubre una coraza que aguanta el 60 % de tu vida máxima.',
    relic: 'moneda',
    card: 'resuello',
    cardRank: 2,
  },
];

// ─────────────────────────────────────────────────────────────────────────────
// Tuning
// ─────────────────────────────────────────────────────────────────────────────

/**
 * The wave is the clock, not the level, and that was measured rather than
 * chosen.
 *
 * The first build drafted every third level, which read well on paper and was
 * wrong by an order of magnitude: `xpToNext` is 90 x level on a rising curve,
 * so a hero who clears fifteen waves arrives at level five. Three levels
 * between drafts would have given the player ONE choice in a run that goes to
 * wave twenty-one -- a roguelike with a single card in it.
 *
 * Waves also put the draft exactly where it costs nothing. The intermission
 * between waves is already dead time, and the hold stops its timer, so reading
 * three cards takes the player nothing they were using.
 *
 * And the moment is the END of that intermission, not the clear that began it.
 * A clear is per team -- in a 1v1 one side can be standing in an empty lane
 * while the other is still fighting -- so a draft on the clear would stop one
 * player's world over the other player's wave. The countdown to the next wave
 * is the single number both sides share.
 *
 * Which also means the relic draft is the one before wave 5, 10, 15: the
 * player is handed the big decision on the threshold of the harder wave, not
 * as a souvenir of the easier one.
 *
 * Attribute points are untouched: they still land every level. Two clocks, two
 * kinds of decision -- the small one on the level, the large one on the wave.
 */
export const RELIC_DRAFT_EVERY_WAVES = 5;
/** Relics a hero may hold. See `roll` for why there is a cap at all. */
export const RELIC_SLOTS = 4;
/** Cards on the table. Three is the number every roguelike settled on. */
export const OFFER_SIZE = 3;
const NO_DYES: Element[] = [];

/** Seconds the Clavo takes to bring a body in. Long enough to be SEEN pulled. */
const HAUL_SECONDS = 0.35;

/** The hold releases itself this many ticks after the last assertion. */
const HOLD_LEAD = 2;

// Halved on the owner's instruction, coefficients included: the blades are a
// ring that bites every 0.55 s per body, with no aim and no cooldown to
// manage, and in a pack they were out-damaging the hero's own attacks.
const BLADE_DAMAGE = 13;
const BLADE_PERIOD = 0.55;
const EMBER_PERIOD = 0.5;
/**
 * Cuanto de la carga sale en la descarga de Chispa. 2026-12-08.
 *
 * Instruccion del dueno, y su regla en sus palabras: *"el dano secundario que
 * no sea dano directo mio no puede quitar tanto... si de un ataque directo
 * quito 500 que de fuego se quite 50, no mas de eso"*. O sea, un diezmo.
 *
 * Esto no es un numero elegido a ojo. `tools/yunque-check.mjs` jugo una
 * partida con su mano puesta y conto cada instancia de dano que sale del
 * heroe: su mayor golpe fue 65 y la descarga pegaba 52, o sea ocho decimos de
 * un golpe en vez de uno. De ahi el octavo: 52/8 = 6,5 sobre 65 es justo el
 * diez por ciento que pidio.
 *
 * Va AQUI y no en `elementPower` a proposito. Bajar la potencia de la carga
 * habria arrastrado con ella a Fulgor, a Superconduccion y a Estatica, que
 * leen `power` directamente --- y de las tres cosas que le ponian numeros
 * grandes en pantalla el dueno eligio recortar esta y solo esta. Un recorte
 * que se lleva por delante lo que no se pidio no es el recorte que se pidio.
 */
const BOLT_RELEASE = 0.125;

const ANVIL_DAMAGE = 70;
const BELLOWS_PERIOD = 12;
const BELLOWS_LIFE = 45;
/** Metros a los que la baja de otro héroe cuenta como propia. */
const HARVEST_WINDOW = 6;
const MOURN_WINDOW = 12;

/** Metros por segundo del Disco solar. Más que cualquier héroe: siempre vuelve. */
const DISC_SPEED = 14;
/** Lo que tarda el puñetazo en llevarse a un cuerpo sus tres metros. */
const SHOVE_SECONDS = 0.28;
const SHOVE_METRES = 3;
/** Hasta cuántas bajas cuenta Frenesí. Va escrito en la carta. */
const FRENZY_MOST = 10;
const FRENZY_SECONDS = 4;

// ─────────────────────────────────────────────────────────────────────────────
// Runtime
// ─────────────────────────────────────────────────────────────────────────────

/** Three cards waiting on a decision. */
export interface DraftOffer {
  /** Which draft this is for this hero, counting from 1. Seeds the roll. */
  index: number;
  cards: string[];
  /** True when this offer only holds relics -- the wave-milestone draft. */
  relicsOnly: boolean;
  /** Tic en que se elige sola. Sólo con más gente en la partida. */
  until?: number;
}

/**
 * Segundos para elegir cuando hay alguien más esperando.
 *
 * Jugando solo no hay prisa y no la va a haber: el mundo espera lo que haga
 * falta. Pero en línea la espera es de todos, y quien se iba a por un café, o
 * quien no quería perder, dejaba la partida parada para siempre con sólo no
 * tocar ninguna carta. Pasado esto se queda con la primera.
 */
export const DRAFT_SECONDS_ONLINE = 45;

/** Seconds a charge survives without being refreshed. */
const ELEMENT_LIFE: Record<Element, number> = { fuego: 4, hielo: 3, rayo: 5, veneno: 5 };

/** How deep each element stacks. See the note on `escarcha` for why ice is 4. */
const ELEMENT_MAX: Record<Element, number> = { fuego: 3, hielo: 4, rayo: 3, veneno: 5 };

/** All charges are read on one clock, twice a second, like the Brasa's aura. */
const ELEMENT_PERIOD = 0.5;

/**
 * Interruptor de medición, SOLO para `tools/congelacion-check.mjs --sinArreglo`.
 *
 * Puesto a `true` vuelve a correr las descargas de rayo dentro del recorrido
 * del mapa de cargas, que es lo que colgaba la pestaña. Existe para poder
 * poner un número al "antes" y al "después" en vez de fiarme de la memoria.
 * En una partida de verdad siempre vale `false`.
 */
const MEDIR_SIN_ARREGLO =
  typeof window !== 'undefined' &&
  (window as unknown as { __SIN_ARREGLO__?: boolean }).__SIN_ARREGLO__ === true;

/**
 * Seconds before the same body may react again.
 *
 * Without it, a hero holding two element cards reacts on every swing, which at
 * fifty-six swings a second is not a synergy -- it is a strobe. A second and a
 * half is long enough that the player sees each one land.
 */
const REACTION_COOLDOWN = 1.5;

/**
 * The six reactions. Every unordered pair of the four elements has one, so the
 * table is complete: there is no combination a player can build that does
 * nothing.
 *
 *   fuego + hielo   Vapor           armadura abajo en area
 *   fuego + rayo    Fulgor          estallido en area
 *   fuego + veneno  Combustion      el veneno restante detona entero
 *   hielo + rayo    Superconduccion golpe fuerte e inmoviliza
 *   hielo + veneno  Gangrena        el veneno dobla fuerza y duracion
 *   rayo  + veneno  Corrosion       el veneno salta a los vecinos
 *
 * The key is the two element names sorted and joined, so `fuego|hielo` is the
 * same row whichever order they arrived in.
 */
const REACTIONS: Record<string, string> = {
  'fuego|hielo': 'Vapor',
  'fuego|rayo': 'Fulgor',
  'fuego|veneno': 'Combustión',
  'hielo|rayo': 'Superconducción',
  'hielo|veneno': 'Gangrena',
  'rayo|veneno': 'Corrosión',
};

const reactionKey = (a: Element, b: Element): string => (a < b ? `${a}|${b}` : `${b}|${a}`);

/**
 * The same six rows, written for a human.
 *
 * Kept beside `REACTIONS` rather than in the interface so the two cannot
 * drift: a planner that promised a reaction the engine does not have would be
 * worse than a planner with no table at all.
 */
export const REACTION_TABLE: { a: Element; b: Element; name: string; text: string }[] = [
  {
    a: 'fuego',
    b: 'hielo',
    name: 'Vapor',
    text: 'El vapor escalda a 3,5 m y deja a todos los de dentro con un 25 % menos de armadura durante 4 s.',
  },
  {
    a: 'fuego',
    b: 'rayo',
    name: 'Fulgor',
    text: 'Todo lo que había en el cuerpo estalla hacia fuera, en 4,5 m, como daño de fuego.',
  },
  {
    a: 'fuego',
    b: 'veneno',
    name: 'Combustión',
    text: 'El veneno que le quedaba por sufrir se lo lleva de golpe, como daño puro.',
  },
  {
    a: 'hielo',
    b: 'rayo',
    name: 'Superconducción',
    text: 'Un golpe fuerte de arcano, y el frío salta a su última acumulación: queda inmóvil 1 s.',
  },
  {
    a: 'hielo',
    b: 'veneno',
    name: 'Gangrena',
    text: 'El frío ralentiza también al veneno: dobla su fuerza y dobla lo que le queda de vida.',
  },
  {
    a: 'rayo',
    b: 'veneno',
    name: 'Corrosión',
    text: 'La carga lleva el veneno consigo: se copia, con sus acumulaciones, a 3 enemigos a 7 m.',
  },
];

/** One element sitting on one body. */
interface Charge {
  stacks: number;
  /** Seconds left before it falls off. Refreshed by every new application. */
  left: number;
  /**
   * What one stack is worth per second (fuego, veneno), per discharge (rayo),
   * or as a fraction of move speed (hielo). Frozen at application time from
   * the hero who applied it, so a charge does not get stronger because the
   * hero bought a book while it was burning.
   */
  power: number;
  /** Who gets the credit, the gold and the lifesteal. */
  heroId: EntityId;
  /**
   * Hielo only: whether the seal effect has already played for this freeze.
   *
   * The fourth stack is an event — slowed becomes stopped — so it gets an
   * effect of its own rather than another tick of the growing one. Without
   * this flag every further hit on a sealed body would replay it and the root
   * would strobe.
   */
  sealed?: boolean;
  /**
   * Rayo only: this charge was laid by a jump of somebody's discharge.
   *
   * Relámpago's cascade guard. A jump-born charge still discharges, but its
   * own discharge seeds nothing, so the chain is two deep and not infinite.
   * Cleared by every ordinary application -- see `addCharge`.
   */
  fromJump?: boolean;
  /**
   * Veneno only: Gangrena has already doubled this poison.
   *
   * A flag and not `power *= 2`, which is what it was: the cold comes back
   * every second and a half and each return doubled the ALREADY doubled
   * number, so on a body that lived long enough the poison went x2, x4, x8…
   * The card says it doubles. It doubles, once.
   */
  gangrene?: boolean;
}

/** What one stack is really worth, Gangrena included. */
const strengthOf = (c: Charge): number => c.power * (c.gangrene ? 2 : 1);

/** Everything one hero has drafted, plus the clocks its relics run on. */
interface HeroDraft {
  ranks: Map<string, number>;
  evolved: Set<string>;
  drafts: number;
  offer: DraftOffer | null;
  /** Orbital blade phase, radians. */
  bladePhase: number;
  bladeTimer: number;
  anvilHits: number;
  anvilTimer: number;
  emberTimer: number;
  nailTimer: number;
  bellTimer: number;
  bellowsTimer: number;
  /** Ids of the skeletons this hero has raised and that may still be alive. */
  risen: EntityId[];
  /** Stacking damage from Cosecha, as a fraction. Reset at each wave start. */
  harvest: number;
  /** Tick Resuello may fire again. */
  breathAt: number;
  /** Units already hit by a blade, and the tick they may be hit again. */
  bladeHits: Map<EntityId, number>;
  /** Units this hero has already struck once while they were untouched. */
  opened: Set<EntityId>;
  /** Segundos que le faltan a cada carta que actúa sola. Ver `ready`. */
  clocks: Record<string, number>;
  /** Ataques desde el último puñetazo. */
  punchHits: number;
  /** Bajas que lleva Frenesí, y el tic en que se pierden. */
  frenzy: number;
  frenzyUntil: number;
  /** Dónde cayó la última ascua de la Estela. */
  trailAt: Vec2 | null;
  /** Lo que Ojo del vado debe y todavía no llega a una moneda entera. */
  coins: number;
  /** Se ha ido de la partida: ya no se le reparten cartas ni se le espera. */
  gone: boolean;
}

/** A deferred effect. Nothing fires inside an event listener -- see `queue`. */
type Deferred =
  | { kind: 'bleed'; heroId: EntityId; targetId: EntityId; amount: number; left: number }
  | { kind: 'toll'; heroId: EntityId; targetId: EntityId; fraction: number }
  /** Un cuerpo que estalla: `amount` puntos, o `fraction` de la vida de cada alcanzado. */
  | { kind: 'mourn'; heroId: EntityId; pos: Vec2; radius: number; amount?: number; fraction?: number }
  | { kind: 'opening'; heroId: EntityId; targetId: EntityId; amount: number }
  | { kind: 'anvil'; heroId: EntityId; targetId: EntityId }
  | { kind: 'echo'; heroId: EntityId; index: number; scale: number }
  | { kind: 'react'; heroId: EntityId; targetId: EntityId; a: Element; b: Element }
  /** One extra number on one body. Horno, Rompehielos, Castigo, Avalancha. */
  | {
      kind: 'extra';
      heroId: EntityId;
      targetId: EntityId;
      amount: number;
      type: DamageType;
      sourceId: string;
      /** Quita exactamente eso, sin resistencias. Cepo. */
      exact?: boolean;
    }
  /** One number on everything in a circle. Infierno, Carámbano, Tormenta... */
  | {
      kind: 'burst';
      heroId: EntityId;
      pos: Vec2;
      radius: number;
      amount: number;
      type: DamageType;
      sourceId: string;
      fxId: string;
    }
  /** Element on everything in a circle. Hoguera, Esporas, Rescoldo. */
  | {
      kind: 'ignite';
      heroId: EntityId;
      pos: Vec2;
      radius: number;
      element: Element;
      power: number;
      stacks: number;
      /** Bodies this must skip: the one that died, or the one that reacted. */
      except: EntityId | null;
      /** How many bodies at most. Esporas counts; Rescoldo does not. */
      limit: number;
      /** The poison being passed on had been doubled by Gangrena. */
      gangrene?: boolean;
    }
  /** Bola de fuego y Estrella caída: algo llega a un punto y le pasa a todo el círculo. */
  | {
      kind: 'blast';
      heroId: EntityId;
      pos: Vec2;
      radius: number;
      amount: number;
      type: DamageType;
      sourceId: string;
      fxId: string;
      element?: Element;
      relic?: string;
      stun?: number;
    }
  /** Un golpe sobre un cuerpo, con su carga. Lanza, Orbes, Sobrecarga. */
  | {
      kind: 'spike';
      heroId: EntityId;
      targetId: EntityId;
      amount: number;
      type: DamageType;
      sourceId: string;
      fxId: string;
      fxScale: number;
      element: Element;
      stacks: number;
    }
  /** Frasco de ponzoña: el cristal se rompe y queda el charco. */
  | { kind: 'puddle'; heroId: EntityId; pos: Vec2 }
  /** Coraza de hielo: se ha roto encima del héroe. */
  | { kind: 'shatter'; heroId: EntityId }
  | { kind: 'punch'; heroId: EntityId; targetId: EntityId }
  | { kind: 'coin'; heroId: EntityId }
  /** Golpe doble: el mismo número otra vez, sin pasar de nuevo por la armadura. */
  | { kind: 'twin'; heroId: EntityId; targetId: EntityId; amount: number }
  /** Molino de alba: one blade leaves the ring towards where it just cut. */
  | { kind: 'fling'; heroId: EntityId; pos: Vec2 }
  /** Eco de fulgor: the same reaction again, weaker. */
  | { kind: 'fulgor'; heroId: EntityId; pos: Vec2; radius: number; amount: number };

function emptyDraft(): HeroDraft {
  return {
    ranks: new Map(),
    evolved: new Set(),
    drafts: 0,
    offer: null,
    bladePhase: 0,
    bladeTimer: 0,
    anvilHits: 0,
    anvilTimer: 0,
    emberTimer: 0,
    nailTimer: 0,
    bellTimer: 0,
    bellowsTimer: 0,
    risen: [],
    harvest: 0,
    breathAt: 0,
    bladeHits: new Map(),
    opened: new Set(),
    clocks: {},
    punchHits: 0,
    frenzy: 0,
    frenzyUntil: 0,
    trailAt: null,
    coins: 0,
    gone: false,
  };
}

/** What the HUD needs to draw one held card. Pure view data. */
/**
 * Los elementos de una carta, para pintarla: uno si es de una rama, dos si es
 * de una reacción (los de las cartas que pide), ninguno si no va de esto.
 */
export function cardElements(id: string): Element[] {
  const card = BY_ID.get(id);
  if (!card) return [];
  if (card.element) return [card.element];
  if (card.family !== 'reaccion') return [];
  const found = new Set<Element>();
  const walk = (need: DraftRequirement | undefined): void => {
    if (!need) return;
    if (need.kind === 'all') need.of.forEach(walk);
    else if (need.kind === 'rank' || need.kind === 'max') {
      const el = BY_ID.get(need.card)?.element;
      if (el) found.add(el);
    }
  };
  walk(card.requires);
  return found.size === 2 ? [...found] : [];
}

export interface DraftHolding {
  id: string;
  name: string;
  rank: number;
  maxRank: number;
  family: DraftFamily;
  icon: IconId;
  text: string;
}

export class DraftModule implements GameModule {
  readonly id = 'draft';
  /**
   * 260: after commands (250), so a pick booked for this tick is applied
   * before anything reads the result, and before movement (300), so the hold
   * this module asserts is already in force when the creeps would have walked.
   */
  readonly order = 260;

  private ctx!: GameContext;
  private combat!: CombatService;
  private units!: UnitService;
  private readonly state = new Map<EntityId, HeroDraft>();
  /**
   * Work handed over from an event listener to the next tick.
   *
   * A listener that called `applyDamage` would re-enter `unit:damage` from
   * inside its own handler, and a bleed that bleeds is an infinite loop that
   * ends in a stack overflow rather than a wrong number. Everything the events
   * decide is queued here and spent at the top of `fixedUpdate`.
   */
  private queue: Deferred[] = [];
  /** Waves already paid, so a wave cannot be drafted twice. */
  private servedWaves = new Set<number>();
  /**
   * Elemental charges, by body and then by element.
   *
   * Part of the snapshot since 2026-12-24. It was left out because "the
   * creeps will be dead before any save is reloaded", and that forgot who
   * reloads: a player rejoining an online match restores a tick from a moment
   * ago, with the creeps alive and the slow already written on them -- and
   * nobody left holding the charge that would have taken it off.
   */
  private charges = new Map<EntityId, Map<Element, Charge>>();
  /** Tick each body may react again. See REACTION_COOLDOWN. */
  private reactionAt = new Map<EntityId, number>();
  /** Seconds until the next elemental read. One clock for every charge. */
  private elementTimer = 0;
  /** Bodies whose armour Vapor has stripped, and the tick it comes back. */
  private vaporUntil = new Map<EntityId, number>();
  /**
   * Reactions already announced once.
   *
   * Each of the six gets ONE banner, the first time it ever happens. A player
   * who builds fire and ice together has to be told what the thing that just
   * went off was called; being told it four hundred more times is noise.
   */
  private seenReactions = new Set<string>();
  /**
   * Modifiers this module wrote with a clock on them, and the tick each comes
   * off.
   *
   * One list for every card that buffs or debuffs for N seconds -- Inercia,
   * Fulgor cegador, Hueso quebrado, Lentitud contagiosa, Conductor -- because
   * five separate maps would be five places to forget the cleanup, and the
   * Vapor's own `vaporUntil` above is the proof: it needed its own loop at the
   * top of `tickElements` and it is the only one that has one.
   */
  private timed: { unitId: EntityId; sourceId: string; untilTick: number }[] = [];
  /** Work waiting for a tick to come round. Eco de fulgor is the only user. */
  private later: { atTick: number; job: Deferred }[] = [];
  /**
   * What is lying on the ground: whose, where, how deep, and until when.
   *
   * Rescoldo's fires, the Estela's embers and the Frasco's puddle. `trail` is
   * the Estela: its patches overlap, and a body standing on three of them is
   * standing on one fire.
   */
  private embers: {
    heroId: EntityId;
    pos: Vec2;
    radius: number;
    untilTick: number;
    stacks: number;
    element?: Element;
    fxId?: string;
    trail?: boolean;
  }[] = [];
  /** Los discos que hay en el aire. */
  private discs: {
    heroId: EntityId;
    pos: Vec2;
    dir: Vec2;
    /** Metros que le quedan de ida. A cero, vuelve. */
    left: number;
    /** A quién ha cortado ya en este sentido. */
    cut: EntityId[];
  }[] = [];
  /** Los cuerpos que un puñetazo se está llevando ahora mismo. */
  private shoves: { unitId: EntityId; dir: Vec2; left: number; untilTick: number }[] = [];
  /** Bodies the Clavo is dragging right now. See `haul`. */
  private hauls: { unitId: EntityId; heroId: EntityId; gap: number; untilTick: number }[] = [];
  private terrain: TerrainService | undefined;

  init(ctx: GameContext): void {
    this.ctx = ctx;
    this.combat = ctx.services.get(CombatKey);
    this.units = ctx.services.get(UnitKey);
    this.terrain = ctx.services.tryGet(TerrainKey);

    ctx.bus.on('wave:imminent', ({ wave }) => {
      // Nothing has been survived before the first wave, so no cards for it.
      if (wave <= 1) return;
      // The wave module re-announces after the hold lapses, which is how the
      // wave finally starts. Without this, that second announcement would deal
      // a second hand and the match would never leave the menu.
      if (this.servedWaves.has(wave)) return;
      this.servedWaves.add(wave);
      const relicsOnly = wave % RELIC_DRAFT_EVERY_WAVES === 0;
      for (const hero of ctx.match.heroes.values()) this.open(hero.id, relicsOnly);
    });

    // Cosecha's stacks are a wave's worth of momentum, not a permanent stat.
    ctx.bus.on('wave:start', () => {
      for (const [heroId, d] of this.state) {
        if (d.harvest === 0) continue;
        d.harvest = 0;
        const hero = ctx.match.heroes.get(heroId);
        if (hero) this.writeHarvest(hero, d);
      }
    });

    // Tregua. On the clear itself and not on the next wave's start, because
    // the card says "al limpiar una oleada" and the gap between the two is
    // sixty seconds of shopping.
    ctx.bus.on('wave:clear', ({ team }) => {
      for (const [heroId, d] of this.state) {
        const rank = rk(d, 'tregua');
        if (rank === 0) continue;
        const hero = ctx.match.heroes.get(heroId);
        // A clear is per team: the rival finishing his lane is not my truce.
        if (!hero || !hero.alive || hero.team !== team) continue;
        const healed = this.combat.applyHeal(
          hero.id,
          hero.id,
          hero.stats.maxHealth * [0, 0.08, 0.12, 0.16][rank]!,
        );
        if (healed > 0) this.fx('hit.holy', hero.pos, 1.4, hero.id, hero.id);
      }
    });

    ctx.bus.on('unit:bounty', (e) => this.onBounty(e));
    ctx.bus.on('unit:damage', (e) => this.onDamage(e));
    ctx.bus.on('unit:death', (e) => this.onDeath(e));
    ctx.bus.on('hero:abilityCast', (e) => this.onCast(e));
    ctx.bus.on('unit:ward', (e) => {
      if (!e.broken) return;
      const d = this.state.get(e.targetId);
      if (d && rk(d, 'hielo.coraza') > 0) this.queue.push({ kind: 'shatter', heroId: e.targetId });
    });
  }

  // ── Read by the UI ─────────────────────────────────────────────────────────

  /** The three cards this hero is being asked to choose between, if any. */
  offerFor(heroId: EntityId): DraftOffer | null {
    return this.state.get(heroId)?.offer ?? null;
  }

  /** True while anybody still has to choose. The world is held meanwhile. */
  get blocking(): boolean {
    for (const d of this.state.values()) if (d.offer) return true;
    return false;
  }

  /** Quien ha dejado la partida no elige más, y nadie espera a que lo haga. */
  leave(heroId: EntityId): void {
    const d = this.state.get(heroId) ?? emptyDraft();
    d.gone = true;
    d.offer = null;
    this.state.set(heroId, d);
  }

  /** Al que se le acaba el tiempo con otros esperando se le da la primera carta. */
  private hurry(tick: number): void {
    for (const [heroId, d] of this.state) {
      if (d.offer?.until === undefined || tick < d.offer.until) continue;
      if (!this.pick(heroId, d.offer.cards[0]!)) d.offer = null;
    }
  }

  rankOf(heroId: EntityId, cardId: string): number {
    return this.state.get(heroId)?.ranks.get(cardId) ?? 0;
  }

  /** Everything this hero holds, relics first, for the HUD's shelf. */
  holdings(heroId: EntityId): DraftHolding[] {
    const d = this.state.get(heroId);
    if (!d) return [];
    const out: DraftHolding[] = [];
    for (const [id, rank] of d.ranks) {
      const card = BY_ID.get(id);
      if (!card || rank <= 0) continue;
      out.push({
        id,
        name: card.name,
        rank,
        maxRank: card.maxRank,
        family: card.family,
        icon: card.icon,
        text: card.describe(rank),
      });
    }
    out.sort((a, b) => (a.family === 'reliquia' ? 0 : 1) - (b.family === 'reliquia' ? 0 : 1));
    return out;
  }

  /** The evolutions this hero has already fused. */
  evolutionsOf(heroId: EntityId): DraftEvolution[] {
    const d = this.state.get(heroId);
    if (!d) return [];
    return EVOLUTIONS.filter((e) => d.evolved.has(e.id));
  }

  /**
   * The evolution taking `cardId` would complete right now, if any.
   *
   * The draft screen prints this on the card. Rule three of the reserve is
   * that a player one step from the end of their build has to FEEL the game
   * offering it; doubling the weight is half of that, and saying so is the
   * other half.
   */
  completesEvolution(heroId: EntityId, cardId: string): DraftEvolution | null {
    const d = this.state.get(heroId);
    if (!d) return null;
    for (const evo of EVOLUTIONS) {
      if (d.evolved.has(evo.id)) continue;
      const relic = BY_ID.get(evo.relic);
      if (!relic) continue;
      const relicRank = d.ranks.get(evo.relic) ?? 0;
      const cardRank = d.ranks.get(evo.card) ?? 0;
      const after = (id: string, now: number): number => (id === cardId ? now + 1 : now);
      if (after(evo.relic, relicRank) >= relic.maxRank && after(evo.card, cardRank) >= evo.cardRank) {
        // Only interesting if it is not already true without this pick.
        if (relicRank >= relic.maxRank && cardRank >= evo.cardRank) continue;
        return evo;
      }
    }
    return null;
  }

  // ── The pick ───────────────────────────────────────────────────────────────

  /**
   * Takes a card. Called from the command module and from nowhere else, so
   * solo and online travel the same road.
   */
  pick(heroId: EntityId, cardId: string): boolean {
    const d = this.state.get(heroId);
    const hero = this.ctx.match.heroes.get(heroId);
    if (!d || !hero || !d.offer) return false;
    // A card that was not on this hero's table is refused rather than granted:
    // the offer arrives over the wire in an online match.
    if (!d.offer.cards.includes(cardId)) return false;
    const card = BY_ID.get(cardId);
    if (!card) return false;

    // Una carta al maximo se rechaza, no se tope.
    //
    // Esto era `Math.min(card.maxRank, rango + 1)`, que capaba el RANGO y
    // seguia empujando los modificadores: coger una carta ya maxima dejaba el
    // rango quieto y la estadistica subiendo, o sea un numero que el jugador
    // recibe y que ninguna carta imprime. En partida normal no se alcanzaba
    // --- `roll` no ofrece lo que ya esta al maximo y `pick` rechaza lo que no
    // estaba en la mesa --- pero la unica razon de que no se viera era que
    // dos filtros de otro sitio lo tapaban. Lo salto `tools/rangos-check.mjs`
    // a la primera, que es justo para lo que esta.
    const have = d.ranks.get(cardId) ?? 0;
    if (have >= card.maxRank) return false;
    const rank = have + 1;
    d.ranks.set(cardId, rank);
    d.offer = null;

    if (card.modifiers) {
      for (const m of card.modifiers) hero.modifiers.push({ ...m });
      this.refresh(hero);
    }

    this.ctx.bus.emit('hero:talentPicked', { id: heroId, talentId: cardId, rank });
    this.ctx.bus.emit('ui:notify', {
      text: `${card.name} ${ROMAN[rank] ?? rank}`,
      severity: 'reward',
      heroId,
    });
    this.checkEvolutions(hero, d);
    return true;
  }

  /** Opens an offer for a hero that does not already have one waiting. */
  private open(heroId: EntityId, relicsOnly: boolean): void {
    const hero = this.ctx.match.heroes.get(heroId);
    if (!hero) return;
    let d = this.state.get(heroId);
    if (!d) {
      d = emptyDraft();
      this.state.set(heroId, d);
    }
    // One at a time. A hero who gains three levels at once gets three drafts,
    // one after the other, rather than three screens at once.
    if (d.offer || d.gone) return;
    d.drafts++;
    const cards = this.roll(hero, d, d.drafts, relicsOnly);
    if (cards.length === 0) {
      // Everything is maxed. Nothing to offer and nothing to hold the world
      // for -- a draft that cannot be made is not a draft.
      return;
    }
    d.offer = { index: d.drafts, cards, relicsOnly };
    if (this.ctx.match.heroes.size > 1) {
      d.offer.until = this.ctx.clock.tick + Math.round(DRAFT_SECONDS_ONLINE / SIM_STEP);
    }
  }

  /**
   * The three cards, derived rather than rolled.
   *
   * See the header: the stream is a pure function of the match seed, the
   * hero's id and which draft this is, so four players' offers cannot perturb
   * each other and every machine computes the same table.
   */
  private roll(hero: HeroState, d: HeroDraft, index: number, relicsOnly: boolean): string[] {
    const rng = createRng(hashString(`draft:${this.ctx.match.seed}:${hero.id}:${index}`));

    let pool = DRAFT_CARDS.filter((c) => (d.ranks.get(c.id) ?? 0) < c.maxRank && this.unlocked(d, c));

    // Four relic slots, and that is the rule the whole design rests on.
    //
    // Measured, not assumed: a fifteen-wave run with the cards taken at random
    // ended with twelve different things at rank one and no evolution at all.
    // A relic at rank 1 is a trickle; the interesting part of every one of
    // them is its last rank and the evolution behind it. Once four are held,
    // the reserve stops offering a fifth, so every later relic card is a step
    // deeper into a build the player already has.
    const heldRelics = RELICS.filter((r) => (d.ranks.get(r.id) ?? 0) > 0);
    if (heldRelics.length >= RELIC_SLOTS) {
      const owned = new Set(heldRelics.map((r) => r.id));
      pool = pool.filter((c) => c.family !== 'reliquia' || owned.has(c.id));
    }

    if (relicsOnly) {
      const relics = pool.filter((c) => c.family === 'reliquia');
      // Falls back to the whole pool rather than showing nothing: a player who
      // has every relic maxed should still get a card for clearing wave 20.
      if (relics.length >= OFFER_SIZE) pool = relics;
    }
    if (pool.length === 0) return [];

    const picked: string[] = [];
    const families = new Map<DraftFamily, number>();

    for (let n = 0; n < OFFER_SIZE && pool.length > 0; n++) {
      const choice = rng.weighted(pool, (c) => this.weightOf(hero, d, c, families));
      picked.push(choice.id);
      families.set(choice.family, (families.get(choice.family) ?? 0) + 1);
      pool = pool.filter((c) => c.id !== choice.id);
    }
    return picked;
  }

  /**
   * How likely a card is to appear on this hero's table.
   *
   *  - Double if it finishes an evolution. This is the rule that makes a build
   *    feel like it is arriving rather than like it was granted.
   *  - A third of the weight once two of its family are already on the table,
   *    which is what keeps three stat cards from being a draft.
   */
  /**
   * Whether the tree lets this card be offered yet.
   *
   * The gates -- every card with no `requires` -- answer true forever, which is
   * the owner's anti-lockout rule in one line: there is always another path you
   * can start from the beginning. See `DraftRequirement`.
   */
  private unlocked(d: HeroDraft, card: DraftCard): boolean {
    return requirementMet(card.requires, d.ranks, maxRankOf);
  }

  private weightOf(hero: HeroState, d: HeroDraft, card: DraftCard, families: Map<DraftFamily, number>): number {
    // Flat. See the note where `favours` used to be declared.
    let w = 1;
    if (this.completesEvolution(hero.id, card.id)) w *= 2;
    const sameFamily = families.get(card.family) ?? 0;
    if (sameFamily >= 2) w *= 0.33;
    // Anything already held is worth more than a new thing at rank 1. Four
    // relics and eight cards all at their first rank is the weakest build in
    // the game, and it is the one a flat reserve produces.
    if ((d.ranks.get(card.id) ?? 0) > 0) w *= card.family === 'reliquia' ? 1.8 : 1.35;
    return Math.max(0.02, w);
  }

  private checkEvolutions(hero: HeroState, d: HeroDraft): void {
    for (const evo of EVOLUTIONS) {
      if (d.evolved.has(evo.id)) continue;
      const relic = BY_ID.get(evo.relic);
      if (!relic) continue;
      if ((d.ranks.get(evo.relic) ?? 0) < relic.maxRank) continue;
      if ((d.ranks.get(evo.card) ?? 0) < evo.cardRank) continue;
      d.evolved.add(evo.id);
      this.ctx.bus.emit('ui:notify', { text: `¡${evo.name}!`, severity: 'reward', heroId: hero.id });
      this.ctx.bus.emit('camera:shake', {
        intensity: 0.6,
        duration: 0.5,
        team: hero.team as TeamId,
        heroId: hero.id,
      });
      this.fx('draft.evolucion', hero.pos, 3, hero.id, hero.id);
    }
  }

  // ── The tick ───────────────────────────────────────────────────────────────

  fixedUpdate(step: number, ctx: GameContext): void {
    this.runBellClears(ctx.clock.tick);
    this.runLater(ctx.clock.tick);
    this.clearTimed(ctx.clock.tick);
    this.drain();
    this.tickHauls(ctx.clock.tick);
    this.tickShoves(ctx.clock.tick);

    this.hurry(ctx.clock.tick);
    if (this.blocking) {
      // Re-asserted every tick and never cleared: see `holdWorld`. The hold is
      // the only thing standing between a wave and a player reading three
      // cards, and it has to be impossible to leave switched on.
      holdWorld(ctx.clock.tick + HOLD_LEAD);
      return;
    }

    for (const hero of ctx.match.heroes.values()) {
      const d = this.state.get(hero.id);
      if (!d || !hero.alive) continue;
      this.tickBlades(hero, d, step);
      this.tickEmber(hero, d, step);
      this.tickVital(hero, d, step);
      this.tickAnvil(hero, d, step);
      this.tickNail(hero, d, step);
      this.tickBell(hero, d, step);
      this.tickBellows(hero, d, step);
      this.tickFireball(hero, d, step);
      this.tickTrail(hero, d);
      this.tickLance(hero, d, step);
      this.tickWard(hero, d, step);
      this.tickStormOrbs(hero, d, step);
      this.tickFlask(hero, d, step);
      this.tickDisc(hero, d, step);
      this.tickStar(hero, d, step);
      this.ready(d, 'moneda', step);
    }
    this.tickDiscs(step);

    // Once for the whole match, not once per hero: a charge belongs to the
    // body that carries it, and two heroes burning the same creep burn one
    // creep.
    this.tickElements(step);
  }

  /** Spends everything the event listeners booked last tick. */
  private drain(): void {
    if (this.queue.length === 0) return;
    const work = this.queue;
    this.queue = [];
    for (const job of work) this.run(job);
  }

  private run(job: Deferred): void {
    const hero = this.ctx.match.heroes.get(job.heroId);
    if (!hero) return;
    switch (job.kind) {
      case 'bleed': {
        this.combat.applyDamage({
          targetId: job.targetId,
          sourceId: hero.id,
          amount: job.amount,
          type: DamageType.Physical,
          abilityId: 'draft.heridaAbierta',
        });
        if (job.left > 1) {
          // Three ticks a second apart, through `after`. It used to re-queue
          // itself, and the queue is spent every tick: the whole wound was
          // paid in a tenth of a second and the card says three.
          this.after(1, { ...job, left: job.left - 1 });
        }
        return;
      }
      case 'toll': {
        const target = this.ctx.match.units.get(job.targetId);
        if (!target || !target.alive) return;
        this.combat.applyDamage({
          targetId: target.id,
          sourceId: hero.id,
          amount: target.stats.maxHealth * job.fraction,
          type: DamageType.Pure,
          abilityId: 'draft.peaje',
        });
        return;
      }
      case 'mourn': {
        for (const foe of this.hostilesNear(hero, job.pos, job.radius)) {
          this.combat.applyDamage({
            targetId: foe.id,
            sourceId: hero.id,
            amount: job.amount ?? foe.stats.maxHealth * (job.fraction ?? 0),
            type: DamageType.Shadow,
            abilityId: 'draft.luto',
          });
        }
        this.fx('draft.luto', job.pos, job.radius * 0.6);
        return;
      }
      case 'fling':
        this.flingBlade(hero, job.pos);
        return;
      case 'blast': {
        // Se pinta aunque no pille a nadie: ha caído ahí de todas formas.
        this.fx(job.fxId, job.pos, job.radius, undefined, hero.id);
        const d = this.state.get(hero.id);
        if (!d) return;
        for (const foe of this.hostilesNear(hero, job.pos, job.radius)) {
          this.combat.applyDamage({
            targetId: foe.id,
            sourceId: hero.id,
            amount: job.amount,
            type: job.type,
            abilityId: job.sourceId,
          });
          if (job.stun) this.stun(foe, job.stun);
          if (job.element) this.layCard(hero, d, foe.id, job.element, 1);
          if (job.relic) this.relicElements(hero, d, foe.id, job.relic);
        }
        if (job.relic) for (const el of this.dyesOf(d, job.relic)) this.fx(`toque.${el}`, job.pos, 1);
        return;
      }
      case 'spike': {
        const target = this.ctx.match.units.get(job.targetId);
        if (!target || !target.alive) return;
        this.fx(job.fxId, target.pos, job.fxScale, target.id, hero.id);
        if (job.sourceId === 'draft.rayo.orbes') this.arc('beam.arco', hero.pos, target.pos);
        this.combat.applyDamage({
          targetId: target.id,
          sourceId: hero.id,
          amount: job.amount,
          type: job.type,
          abilityId: job.sourceId,
        });
        const d = this.state.get(hero.id);
        if (d) this.layCard(hero, d, target.id, job.element, job.stacks);
        return;
      }
      case 'puddle':
        this.fx('card.frasco', job.pos, 3, undefined, hero.id);
        this.embers.push({
          heroId: hero.id,
          pos: job.pos,
          radius: 3,
          untilTick: this.ctx.clock.tick + Math.round(4 / SIM_STEP),
          stacks: 1,
          element: 'veneno',
          fxId: 'card.charco',
        });
        return;
      case 'shatter': {
        this.fx('card.coraza.rota', hero.pos, 4, undefined, hero.id);
        const d = this.state.get(hero.id);
        if (!d) return;
        // Hasta el tope: es lo que congela, igual que la cuarta acumulación.
        const full = this.maxStacks(d, 'hielo');
        for (const foe of this.hostilesNear(hero, hero.pos, 4)) this.layCard(hero, d, foe.id, 'hielo', full);
        return;
      }
      case 'punch':
        this.punch(hero, job.targetId);
        return;
      case 'coin': {
        this.fx('relic.moneda', hero.pos, 2.4, hero.id, hero.id);
        this.ctx.bus.emit('ui:notify', { text: '¡La moneda te ha salvado!', severity: 'reward', heroId: hero.id });
        const d = this.state.get(hero.id);
        if (!d) return;
        if (d.evolved.has('obolo')) this.raiseWard(hero, hero.stats.maxHealth * 0.6);
        if (this.dyesOf(d, 'moneda').length === 0) return;
        this.accents(hero, d, 'moneda', 6);
        for (const foe of this.hostilesNear(hero, hero.pos, 6)) this.relicElements(hero, d, foe.id, 'moneda', 2);
        return;
      }
      case 'twin': {
        const target = this.ctx.match.units.get(job.targetId);
        if (!target || !target.alive) return;
        this.fx('card.doble', target.pos, 1, target.id, hero.id);
        this.combat.applyDamage({
          targetId: target.id,
          sourceId: hero.id,
          amount: job.amount,
          type: DamageType.Physical,
          trueDamage: true,
          abilityId: 'draft.golpeDoble',
        });
        return;
      }
      case 'opening':
        this.combat.applyDamage({
          targetId: job.targetId,
          sourceId: hero.id,
          amount: job.amount,
          type: DamageType.Physical,
          abilityId: 'draft.segundaIntencion',
        });
        return;
      case 'anvil':
        this.strikeAnvil(hero, job.targetId);
        return;
      case 'extra': {
        const target = this.ctx.match.units.get(job.targetId);
        if (!target || !target.alive) return;
        this.combat.applyDamage({
          targetId: target.id,
          sourceId: hero.id,
          amount: job.amount,
          type: job.type,
          abilityId: job.sourceId,
          trueDamage: job.exact,
        });
        return;
      }
      case 'burst': {
        const foes = this.hostilesNear(hero, job.pos, job.radius);
        if (foes.length === 0) return;
        this.fx(job.fxId, job.pos, job.radius, undefined, hero.id);
        for (const foe of foes) {
          this.combat.applyDamage({
            targetId: foe.id,
            sourceId: hero.id,
            amount: job.amount,
            type: job.type,
            abilityId: job.sourceId,
          });
        }
        return;
      }
      case 'ignite': {
        const d = this.state.get(hero.id);
        if (!d) return;
        let touched = 0;
        for (const foe of this.hostilesNear(hero, job.pos, job.radius)) {
          if (foe.id === job.except) continue;
          if (touched >= job.limit) break;
          touched++;
          this.addCharge(hero, foe.id, job.element, job.power, job.stacks, job.gangrene);
        }
        return;
      }
      case 'fulgor': {
        const foes = this.hostilesNear(hero, job.pos, job.radius);
        if (foes.length === 0) return;
        this.fx('rx.fulgor', job.pos, job.radius * 0.75, undefined, hero.id);
        for (const foe of foes) {
          this.combat.applyDamage({
            targetId: foe.id,
            sourceId: hero.id,
            amount: job.amount,
            type: DamageType.Fire,
            abilityId: 'draft.rx.ecoFulgor',
          });
        }
        return;
      }
      case 'echo': {
        this.fx('draft.espejo', hero.pos, 1.4);
        this.ctx.bus.emit('draft:echo', { heroId: hero.id, index: job.index, scale: job.scale });
        // The copy itself already applies whatever element CARDS the hero
        // holds, because it is a real cast and its damage is read like any
        // other. What the Espejo's evolutions add is the cloud around the
        // HERO, two stacks deep, which lands on bodies the copy never touched.
        const mirror = this.state.get(hero.id);
        if (mirror && mirror.evolved.size > 0) {
          const near = this.hostilesNear(hero, hero.pos, 6);
          if (near.length > 0) this.accents(hero, mirror, 'espejo', 6);
          for (const foe of near) this.relicElements(hero, mirror, foe.id, 'espejo', 2);
        }
        return;
      }
      case 'react':
        this.react(hero, job.targetId, job.a, job.b);
        return;
    }
  }

  // ── Elements ───────────────────────────────────────────────────────────────

  /**
   * What one stack of an element is worth, read off the hero that applies it.
   *
   * Frozen into the charge, so a body that is already burning does not burn
   * harder because the hero bought a book while it burned. Everything here
   * reads BOTH attack damage and spell power at the same weight, which is the
   * whole reason these four cards belong to every hero equally: the Oracle's
   * fire is as hot as Talon's, and it is hot for a different reason.
   */
  /**
   * ## The element engine is per hero now
   *
   * ELEMENT_MAX, ELEMENT_LIFE and REACTION_COOLDOWN used to be the whole
   * truth: one depth, one lifetime and one wait for everybody. The tree makes
   * every one of them a number the player buys -- Pavesa and Pudrición raise
   * the depth, Tizón and Permafrost the lifetime, Catálisis shortens the wait
   * -- so each is now resolved against the draft of the hero who applied the
   * charge, and the constants are what a hero with no branch gets.
   *
   * The draft is looked up from `charge.heroId` wherever the hero is not to
   * hand, which is the same id that already decides who gets the gold and the
   * lifesteal. Two heroes burning one creep still burn one creep; what differs
   * is how deep each one's own fire goes.
   */
  private maxStacks(d: HeroDraft | undefined, element: Element): number {
    const base = ELEMENT_MAX[element];
    if (!d) return base;
    if (element === 'fuego') return base + rk(d, 'fuego.pavesa');
    if (element === 'veneno') return base + rk(d, 'veneno.pudricion');
    return base;
  }

  /** How long a charge of this element survives on this hero's victims. */
  private chargeLife(d: HeroDraft | undefined, element: Element): number {
    const base = ELEMENT_LIFE[element];
    if (!d) return base;
    if (element === 'fuego') return base + [0, 1.5, 3, 4.5][rk(d, 'fuego.tizon')]!;
    if (element === 'hielo') return base + rk(d, 'hielo.permafrost');
    return base;
  }

  /** El hielo se cierra: se ve, y con Cepo se lleva su parte de vida. */
  private seal(hero: HeroState, d: HeroDraft | undefined, target: UnitState, frost: Charge): void {
    frost.sealed = true;
    this.fx('elem.hielo.sello', target.pos, 1.1);
    const runtime = runtimeOf(target.id);
    if (runtime) runtime.frozenUntil = this.ctx.clock.tick + Math.round(frost.left * 30);
    const share = d ? [0, 0.02, 0.03, 0.04][rk(d, 'hielo.cepo')]! : 0;
    if (share === 0) return;
    this.queue.push({
      kind: 'extra',
      heroId: hero.id,
      targetId: target.id,
      amount: target.stats.maxHealth * share,
      type: DamageType.Frost,
      sourceId: 'draft.hielo.cepo',
      exact: true,
    });
  }

  /** The seal's stop, in seconds. 0,75 s plus Cepo. */
  private rootSeconds(d: HeroDraft | undefined): number {
    return 0.75 + (d ? [0, 0.25, 0.5, 0.75][rk(d, 'hielo.cepo')]! : 0);
  }

  /** Seconds before this hero may react on the same body again. */
  private reactionWait(d: HeroDraft | undefined): number {
    return REACTION_COOLDOWN - (d ? [0, 0.3, 0.5, 0.7][rk(d, 'rx.catalisis')]! : 0);
  }

  /**
   * Carámbano's shard, in points.
   *
   * Ice is the one element whose `power` is a fraction of move speed rather
   * than a number of damage, so the shard cannot be a share of the charge the
   * way Infierno's burst is -- it has to be computed from the hero, here, the
   * same way `elementPower` computes the other three.
   */
  private shardDamage(hero: HeroState, rank: number): number {
    const scale = [0, 1, 1.5, 2][rank] ?? 0;
    return (12 + hero.stats.attackDamage * 0.3 + hero.stats.spellPower * 0.3) * scale;
  }

  /**
   * One modifier, written only when its value has actually moved.
   *
   * `value === 0` takes it off. The comparison is the point: Virulencia is
   * rewritten on every poison application and the three element auras on every
   * tick, and `recomputeStats` on every hero thirty times a second for a
   * number that did not change is exactly the kind of cost this project has
   * already paid once -- see the AO flag in docs/BALANCE_TORRETA.md.
   *
   * Returns true when it wrote.
   */
  private setModifier(
    unit: UnitState,
    sourceId: string,
    stat: StatModifier['stat'],
    op: StatModifier['op'],
    value: number,
  ): boolean {
    const held = unit.modifiers.find((m) => m.sourceId === sourceId);
    if (value === 0) {
      if (!held) return false;
      unit.modifiers = unit.modifiers.filter((m) => m.sourceId !== sourceId);
      this.combat.recomputeStats(unit);
      return true;
    }
    if (held && held.stat === stat && held.op === op && held.value === value) return false;
    unit.modifiers = unit.modifiers.filter((m) => m.sourceId !== sourceId);
    unit.modifiers.push({ stat, op, value, sourceId });
    this.combat.recomputeStats(unit);
    return true;
  }

  /** A modifier with a clock on it. See `timed`. */
  private writeTimed(unit: UnitState, m: StatModifier & { sourceId: string }, seconds: number): void {
    const sourceId = m.sourceId;
    unit.modifiers = unit.modifiers.filter((x) => x.sourceId !== sourceId);
    unit.modifiers.push(m);
    this.combat.recomputeStats(unit);
    const untilTick = this.ctx.clock.tick + Math.round(seconds / SIM_STEP);
    const open = this.timed.find((t) => t.unitId === unit.id && t.sourceId === sourceId);
    if (open) open.untilTick = untilTick;
    else this.timed.push({ unitId: unit.id, sourceId, untilTick });
  }

  /** Takes off every timed modifier whose clock has run out. */
  private clearTimed(tick: number): void {
    if (this.timed.length === 0) return;
    for (let i = this.timed.length - 1; i >= 0; i--) {
      const t = this.timed[i]!;
      if (t.untilTick > tick) continue;
      this.timed.splice(i, 1);
      const unit = this.ctx.match.units.get(t.unitId);
      if (!unit) continue;
      const before = unit.modifiers.length;
      unit.modifiers = unit.modifiers.filter((m) => m.sourceId !== t.sourceId);
      if (unit.modifiers.length !== before) this.combat.recomputeStats(unit);
    }
  }

  /** Books a job for `seconds` from now. */
  private after(seconds: number, job: Deferred): void {
    this.later.push({ atTick: this.ctx.clock.tick + Math.round(seconds / SIM_STEP), job });
  }

  /** Runs everything `after` booked for this tick or earlier. */
  private runLater(tick: number): void {
    if (this.later.length === 0) return;
    const due: Deferred[] = [];
    for (let i = this.later.length - 1; i >= 0; i--) {
      if (this.later[i]!.atTick > tick) continue;
      due.push(this.later[i]!.job);
      this.later.splice(i, 1);
    }
    // Pushed, not run: `run` deals damage and this is reached from the top of
    // `fixedUpdate`, which is where the queue is spent anyway.
    for (const job of due) this.queue.push(job);
  }

  private elementPower(hero: HeroState, element: Element, rank: number): number {
    const scale = [0, 1, 1.5, 2][rank] ?? 0;
    const ad = hero.stats.attackDamage;
    const sp = hero.stats.spellPower;
    switch (element) {
      case 'fuego':
        return (6 + ad * 0.1 + sp * 0.1) * scale;
      case 'veneno':
        // Era 0,06. Ir a veneno, o ir a hielo, salía peor que coger cartas al
        // azar: ninguna de las ocho partidas simuladas pasó de la 60, por tres
        // de cada cuatro al azar. Ver docs/DIFICULTAD.md.
        return (4 + ad * 0.1 + sp * 0.1) * scale;
      case 'rayo':
        return (10 + ad * 0.22 + sp * 0.22) * scale;
      case 'hielo':
        // A fraction of move speed per stack, not damage.
        return [0, 0.06, 0.09, 0.12][rank] ?? 0;
    }
  }

  /** Every element this hero holds a card for, laid on one body. */
  private charge(hero: HeroState, d: HeroDraft, targetId: EntityId, stacks = 1): void {
    for (const element of ELEMENTS) {
      const rank = d.ranks.get(ELEMENT_CARD[element]) ?? 0;
      if (rank === 0) continue;
      this.addCharge(hero, targetId, element, this.elementPower(hero, element, rank), stacks);
    }
  }

  /**
   * Whatever elements this hero's copy of `relic` has been evolved to apply.
   *
   * One call site per relic, eight in all, and every one of the thirty-two
   * elemental evolutions runs through here. The relic's own damage is
   * `draft.`-sourced, so `onHeroDealt` refuses to read it -- that refusal is
   * what stops a relic feeding itself, and it is also what makes these
   * evolutions a real addition rather than a restatement of the element card.
   */
  private relicElements(
    hero: HeroState,
    d: HeroDraft,
    targetId: EntityId,
    relic: string,
    stacks = 1,
  ): void {
    if (d.evolved.size === 0) return;
    for (const element of ELEMENTS) {
      if (!d.evolved.has(elementalEvoId(relic, element))) continue;
      // The card is at rank II or better or the evolution would not exist.
      const rank = d.ranks.get(ELEMENT_CARD[element]) ?? 2;
      this.addCharge(hero, targetId, element, this.elementPower(hero, element, rank), stacks);
    }
  }

  /**
   * Lays one stack of one element, and books the reaction if the body was
   * already carrying something else.
   *
   * Reached from `charge` for the element cards and from `relicElements` for
   * the thirty-two evolutions.
   */
  private addCharge(
    hero: HeroState,
    targetId: EntityId,
    element: Element,
    power: number,
    stacks = 1,
    gangrene = false,
  ): void {
    const target = this.ctx.match.units.get(targetId);
    if (!target || !target.alive || !isHostileTo(hero, target)) return;

    let byElement = this.charges.get(targetId);
    if (!byElement) {
      byElement = new Map();
      this.charges.set(targetId, byElement);
    }

    // The partner is chosen BEFORE the new charge lands, so a body carrying
    // nothing reacts with nothing. ELEMENTS order rather than Map order: the
    // table has to be the same on every machine in a lockstep match.
    let partner: Element | null = null;
    if (!byElement.has(element)) {
      for (const other of ELEMENTS) {
        if (other === element) continue;
        if (byElement.has(other)) {
          partner = other;
          break;
        }
      }
    }

    const d = this.state.get(hero.id);
    const ceiling = this.maxStacks(d, element);
    const existing = byElement.get(element);
    // Un cuerpo ya congelado no se vuelve a congelar encima. Cada golpe le
    // ponía otra vez el reloj a 0,75 s, así que quien pegara más deprisa que
    // eso lo tenía quieto para siempre y Carámbano, que salta al DESHELARSE,
    // no saltaba nunca. Se cumple el plazo, se rompe el hielo y se empieza.
    if (element === 'hielo' && existing?.sealed) return;
    if (existing) {
      existing.stacks = Math.min(ceiling, existing.stacks + stacks);
      // Never shortened: Gangrena leaves ten seconds and the next hit was
      // cutting them back to five.
      existing.left = Math.max(existing.left, this.chargeLife(d, element));
      if (gangrene) existing.gangrene = true;
      existing.power = Math.max(existing.power, power);
      existing.heroId = hero.id;
      // See Charge.fromJump: an ordinary application re-arms the seed.
      existing.fromJump = false;
    } else {
      byElement.set(element, {
        stacks: Math.min(ceiling, stacks),
        left: this.chargeLife(d, element),
        power,
        heroId: hero.id,
        sealed: false,
        gangrene,
      });
    }

    if (element === 'hielo') {
      const frost = byElement.get('hielo')!;
      // The last stack is a stop, and a stop is short. Without this it would
      // inherit the charge's three seconds and the card would be printing a
      // number -- 0,75 s -- that the engine does not honour.
      if (frost.stacks >= ceiling) {
        frost.left = this.rootSeconds(d);
        // Solo en la transicion. La cuarta acumulacion es un suceso --- pasa de
        // ralentizado a quieto --- y tiene que verse como tal, no como un tic
        // mas. `sealed` evita repetirlo mientras el cuerpo siga sellado.
        if (!frost.sealed) this.seal(hero, d, target, frost);
      } else {
        frost.sealed = false;
      }
      this.writeFrost(target, frost);
    }

    // Los orbes se ponen en el golpe que los pone, no en el siguiente tic de
    // medio segundo: el jugador golpea y tiene que ver aparecer la cuenta. El
    // tic luego la reafirma.
    if (element === 'rayo') this.showBolts(target.id, byElement.get('rayo')!.stacks);

    // Virulencia: the armour comes off per stack, so it is rewritten whenever
    // the stack count can have changed and taken off in `tickElements` when
    // the poison falls off.
    if (element === 'veneno') this.writeRot(target, byElement.get('veneno')!);

    // Infierno. The burst happens when the fire TOPS OUT, which is an event
    // and not a state, so it is booked here and not in the tick: the tick
    // would fire it again half a second later on a body still at its ceiling.
    if (element === 'fuego' && d) {
      const hell = rk(d, 'fuego.infierno');
      const fire = byElement.get('fuego')!;
      if (hell > 0 && fire.stacks >= ceiling) {
        const share = [0, 0.5, 0.75, 1][hell]!;
        this.queue.push({
          kind: 'burst',
          heroId: hero.id,
          pos: { x: target.pos.x, z: target.pos.z },
          radius: 3,
          amount: fire.power * fire.stacks * fire.left * share,
          type: DamageType.Fire,
          sourceId: 'draft.fuego.infierno',
          fxId: 'elem.fuego.infierno',
        });
        // Spent, like every reaction spends what it uses: the burst IS the
        // burn, handed over at once. Leaving it on the body would be paying
        // the same fire twice.
        byElement.delete('fuego');
        if (byElement.size === 0) {
          this.charges.delete(targetId);
          this.reactionAt.delete(targetId);
        }
        // The fire is gone, so there is nothing left for it to react WITH.
        // Going on booked a reaction that did nothing and burnt its cooldown.
        return;
      }
    }

    if (partner === null) return;
    const tick = this.ctx.clock.tick;
    if ((this.reactionAt.get(targetId) ?? 0) > tick) return;
    this.reactionAt.set(targetId, tick + Math.round(this.reactionWait(d) / SIM_STEP));
    // Queued, never run here: this is reached from inside a `unit:damage`
    // listener, and a reaction that deals damage would re-enter it.
    this.queue.push({ kind: 'react', heroId: hero.id, targetId, a: element, b: partner });
  }

  /**
   * The slow a frost charge is currently worth, written as one modifier.
   *
   * ## Why the last stack is `flat` and not `pct`
   *
   * `recomputeStats` sums percentages and floors the sum at -90 %, which is
   * deliberate and right: three stacking slows that reached -100 % would send
   * a creep walking backwards. But it means a pct slow can NEVER stop
   * anything, and from wave 50 `makeHasted` is adding +10 % a wave to the same
   * pool, so at wave 60 a -90 % frost on a +110 % creep nets +20 % and the
   * "immobilise" would leave it moving faster than its own base.
   *
   * A flat modifier of minus the base speed lands before the percentages and
   * takes the stat to exactly zero, and zero times anything is zero. That is a
   * real stop, at any wave, however hasted -- which is what the card says, and
   * the card has to be true.
   */
  /**
   * La cara de un estado elemental, redibujada en cada tic del reloj.
   *
   * Un estado dura segundos y el motor de efectos solo sabe de impactos, que
   * ocurren y se acaban. En vez de anadir un subsistema de efectos persistentes
   * --- con su ciclo de vida, su limpieza al morir el cuerpo y su propia forma
   * de desincronizarse de la mecanica --- cada estado se vuelve a pintar en
   * cada tic de `ELEMENT_PERIOD`. Los efectos duran mas que medio segundo, asi
   * que se solapan y el ojo lee una cosa continua.
   *
   * Lo que se pinta sale de `stacks`, no de una constante: el numero que el
   * jugador ve y el numero que el motor usa son el mismo, y por construccion no
   * pueden separarse.
   *
   * El fuego tiene la suya desde el 2026-12-24. Antes se fiaba de que la Brasa
   * pintase `burn.tick`, y quien llevaba Yesca sin la Brasa no veia arder a
   * nadie. `elem.fuego` son lenguas que lamen el cuerpo, casi todo materia y no
   * luz, asi que las dos capas juntas no suman a blanco.
   */
  private showElement(unit: UnitState, element: Element, stacks: number): void {
    // Medio segundo y un poco: el tic siguiente lo renueva antes de que caduque.
    const runtime = runtimeOf(unit.id);
    if (runtime) runtime.look = { element, until: this.ctx.clock.tick + 18 };
    if (element === 'fuego') {
      this.fx('elem.fuego', unit.pos, 0.8 + 0.12 * stacks, unit.id);
      return;
    }
    if (element === 'rayo') {
      // Una bolita por acumulacion, girando alrededor del cuerpo. No es una
      // rafaga de particulas: ver `showBolts`.
      this.showBolts(unit.id, stacks);
      return;
    }
    if (element === 'hielo') {
      // El hielo crece con las acumulaciones. El sello de la cuarta no se pinta
      // aqui: es un suceso, y se dispara una sola vez donde ocurre.
      if (stacks < ELEMENT_MAX.hielo) this.fx('elem.hielo', unit.pos, 0.8 + 0.22 * stacks);
      return;
    }
    if (element === 'veneno') {
      // El humo no cuenta acumulaciones de una en una --- cinco columnas de
      // humo sobre un cuerpo son una mancha --- pero si se espesa con ellas.
      this.fx('elem.veneno', unit.pos, 0.85 + 0.12 * stacks);
    }
  }

  /**
   * Virulencia's armour loss, as one rewritten modifier.
   *
   * Same shape as `writeFrost`: the number depends on a stack count that moves
   * every half second, so it is one modifier rewritten rather than N stacking
   * ones, and taking the poison off takes the modifier off with it.
   */
  private writeRot(unit: UnitState, charge: Charge | null): void {
    let loss = 0;
    if (charge) {
      const owner = this.state.get(charge.heroId);
      const rank = owner ? rk(owner, 'veneno.virulencia') : 0;
      if (rank > 0) loss = [0, 0.03, 0.04, 0.05][rank]! * charge.stacks;
    }
    this.setModifier(unit, 'draft.veneno.virulencia', 'armor', 'pct', -loss);
  }

  private writeFrost(unit: UnitState, charge: Charge | null): void {
    const before = unit.modifiers.length;
    unit.modifiers = unit.modifiers.filter((m) => m.sourceId !== 'draft.hielo');
    let changed = unit.modifiers.length !== before;
    if (charge) {
      if (charge.stacks >= this.maxStacks(this.state.get(charge.heroId), 'hielo')) {
        unit.modifiers.push({
          stat: 'moveSpeed',
          op: 'flat',
          value: -unit.baseStats.moveSpeed,
          sourceId: 'draft.hielo',
        });
        changed = true;
      } else {
        const fraction = charge.power * charge.stacks;
        if (fraction > 0) {
          unit.modifiers.push({ stat: 'moveSpeed', op: 'pct', value: -fraction, sourceId: 'draft.hielo' });
          changed = true;
        }
      }
    }
    if (changed) this.combat.recomputeStats(unit);
  }

  /** Everything a dead body was carrying stops existing with it. */
  private clearCharges(id: EntityId): void {
    this.charges.delete(id);
    this.reactionAt.delete(id);
    this.vaporUntil.delete(id);
  }

  /**
   * One clock for every charge in the match, read twice a second.
   *
   * Fire and poison deal their damage here. Lightning does not: it waits for
   * its third stack and then discharges, which is also read here so that the
   * discharge happens on a tick rather than inside a damage listener. Frost
   * deals nothing ever -- its whole effect is the modifier `writeFrost` keeps
   * in step with its stack count.
   */
  private tickElements(step: number): void {
    const tick = this.ctx.clock.tick;

    for (const [id, until] of this.vaporUntil) {
      if (until > tick) continue;
      this.vaporUntil.delete(id);
      const unit = this.ctx.match.units.get(id);
      if (!unit) continue;
      const before = unit.modifiers.length;
      unit.modifiers = unit.modifiers.filter((m) => m.sourceId !== 'draft.vapor');
      if (unit.modifiers.length !== before) this.combat.recomputeStats(unit);
    }

    this.elementTimer -= step;
    const bite = this.elementTimer <= 0;
    if (bite) this.elementTimer = ELEMENT_PERIOD;

    this.tickEmbers(tick, bite);

    if (this.charges.size === 0) {
      // The auras still have to be written off: a hero who held a charged
      // enemy last tick and holds none now must lose Estática's attack speed
      // and Conductor's cooldown this tick, not whenever the next creep is
      // charged. `tally` empty means every one of them is rewritten to zero.
      if (this.auraWritten) this.writeElementAuras(new Map());
      return;
    }

    /**
     * What each hero is owed by his own charges this tick.
     *
     * Estática, Invierno, Conductor and Necrosis are all "while something out
     * there is carrying your element", and the honest place to read that is
     * once over the charges rather than once per hero per card: a hero with
     * forty charged creeps is one pass either way, and this one cannot drift
     * from what the bodies actually carry.
     */
    const tally = new Map<EntityId, { bolt: number; rooted: number; charged: boolean; poisoned: number }>();
    const owed = (heroId: EntityId) => {
      let row = tally.get(heroId);
      if (!row) {
        row = { bolt: 0, rooted: 0, charged: false, poisoned: 0 };
        tally.set(heroId, row);
      }
      return row;
    };

    /**
     * Las descargas de rayo se APUNTAN aquí y se corren al final, fuera del
     * recorrido. Nunca dentro.
     *
     * Por qué: una descarga le pone carga a los vecinos, y ponerle carga a un
     * cuerpo que ya no estaba en el mapa lo mete OTRA VEZ. Un mapa de
     * JavaScript le entrega al `for...of` lo que se le añade mientras se
     * recorre, así que dos cuerpos que se carguen el uno al otro se pasan la
     * pelota sin fin DENTRO DE UN SOLO TICK: el tick no vuelve nunca, el
     * navegador no puede hacer nada y la pestaña se queda clavada --- ni
     * botones, ni recargar. Es lo que le pasó al dueño en la oleada 50 el
     * 2026-12-10 y lo que `tools/congelacion-check.mjs` reproduce y mide.
     *
     * Corriéndolas al final, lo que siembran cae en el mapa del tick
     * SIGUIENTE y cada cuerpo descarga como mucho una vez por tick.
     */
    const descargas: { charge: Charge; unit: UnitState; fromJump: boolean }[] = [];
    /** Dosis letal: los que ya no llegan al siguiente mordisco. */
    const letales: { charge: Charge; unit: UnitState }[] = [];
    /** Lo mismo, para el mordisco de medio segundo del fuego y del veneno. */
    const mordiscos: {
      charge: Charge;
      unit: UnitState;
      amount: number;
      type: DamageType;
      src: string;
    }[] = [];

    for (const [id, byElement] of this.charges) {
      const unit = this.ctx.match.units.get(id);
      if (!unit || !unit.alive) {
        this.clearCharges(id);
        continue;
      }
      for (const [element, charge] of byElement) {
        const owner = this.state.get(charge.heroId);
        charge.left -= step;
        if (charge.left <= 0) {
          byElement.delete(element);
          if (element === 'hielo') {
            // Carámbano. The shard is the END of the stop, so it goes here and
            // not where the seal is written: a body that was sealed and whose
            // frost has just run out is exactly the body the card describes.
            const shard = owner ? rk(owner, 'hielo.carambano') : 0;
            if (charge.sealed && shard > 0) {
              const hero = this.ctx.match.heroes.get(charge.heroId);
              if (hero) {
                this.queue.push({
                  kind: 'burst',
                  heroId: hero.id,
                  pos: { x: unit.pos.x, z: unit.pos.z },
                  radius: 3,
                  amount: this.shardDamage(hero, shard),
                  type: DamageType.Frost,
                  sourceId: 'draft.hielo.carambano',
                  fxId: 'elem.hielo.carambano',
                });
                this.queue.push({
                  kind: 'ignite',
                  heroId: hero.id,
                  pos: { x: unit.pos.x, z: unit.pos.z },
                  radius: 3,
                  element: 'hielo',
                  power: charge.power,
                  stacks: 1,
                  except: null,
                  limit: 99,
                });
              }
            }
            this.writeFrost(unit, null);
          }
          if (element === 'veneno') this.writeRot(unit, null);
          // Una carga de rayo que caduca sin llegar al tope se lleva sus orbes
          // con ella.
          if (element === 'rayo') this.showBolts(unit.id, 0);
          continue;
        }
        if (element === 'rayo' && charge.stacks >= this.maxStacks(owner, 'rayo')) {
          byElement.delete(element);
          if (MEDIR_SIN_ARREGLO) this.discharge(charge, unit, charge.fromJump === true);
          else descargas.push({ charge, unit, fromJump: charge.fromJump === true });
          continue;
        }

        if (element === 'rayo') {
          const row = owed(charge.heroId);
          row.charged = true;
          if (charge.stacks > row.bolt) row.bolt = charge.stacks;
        } else if (element === 'hielo') {
          if (charge.sealed) owed(charge.heroId).rooted++;
        } else if (element === 'veneno') {
          owed(charge.heroId).poisoned++;
          const lethal = owner ? rk(owner, 'veneno.letal') : 0;
          if (
            lethal > 0 &&
            charge.stacks >= 3 &&
            unit.health > 0 &&
            unit.health <= unit.stats.maxHealth * [0, 0.06, 0.09, 0.12][lethal]!
          ) {
            letales.push({ charge, unit });
          }
        }

        if (!bite) continue;
        this.showElement(unit, element, charge.stacks);
        // Igual que las descargas: el mordisco hace daño, el daño despierta a
        // las reliquias y una reliquia puede volver a cargar al cuerpo. Se
        // apunta y se cobra al final, fuera del recorrido.
        if (element === 'fuego') {
          mordiscos.push({
            charge,
            unit,
            amount: charge.power * charge.stacks * ELEMENT_PERIOD,
            type: DamageType.Fire,
            src: 'draft.fuego',
          });
        } else if (element === 'veneno') {
          mordiscos.push({
            charge,
            unit,
            amount: strengthOf(charge) * charge.stacks * ELEMENT_PERIOD,
            type: DamageType.Pure,
            src: 'draft.veneno',
          });
        }
      }
      if (byElement.size === 0) {
        // The reaction clock goes with them. It is one number per body and
        // `onDeath` clears nearly all of them, but a creep that reaches the
        // Core and is removed without dying would leave one behind for the
        // rest of the match.
        this.charges.delete(id);
        this.reactionAt.delete(id);
      }
    }

    // Ya fuera del recorrido: aquí sí puede entrar carga nueva en el mapa.
    for (const m of mordiscos) this.elementDamage(m.charge, m.unit, m.amount, m.type, m.src);
    for (const d of descargas) this.discharge(d.charge, d.unit, d.fromJump);
    for (const l of letales) {
      if (!l.unit.alive || l.unit.health <= 0) continue;
      this.fx('card.letal', l.unit.pos, 1.2);
      this.combat.applyDamage({
        targetId: l.unit.id,
        sourceId: l.charge.heroId,
        amount: l.unit.health,
        type: DamageType.Pure,
        trueDamage: true,
        abilityId: 'draft.veneno.letal',
      });
    }

    this.writeElementAuras(tally);
    if (bite) this.payNecrosis(tally);
  }

  /** True while any of the four element auras is written on any hero. */
  private auraWritten = false;

  /**
   * Estática, Invierno and Conductor, as three rewritten modifiers.
   *
   * Rewritten rather than stacked, for the same reason as the frost slow: the
   * number moves every tick, and N modifiers that each expire on their own
   * would be N chances to leave one behind on a hero who has stopped earning
   * it. A hero with no row in `tally` gets all three taken off.
   */
  private writeElementAuras(tally: Map<EntityId, { bolt: number; rooted: number; charged: boolean }>): void {
    let any = false;
    for (const [heroId, d] of this.state) {
      const hero = this.ctx.match.heroes.get(heroId);
      if (!hero) continue;
      const row = tally.get(heroId);
      const statik = rk(d, 'rayo.estatica');
      const winter = rk(d, 'hielo.invierno');
      const conduct = rk(d, 'rayo.conductor');
      if (statik === 0 && winter === 0 && conduct === 0) continue;

      const bolts = statik > 0 ? [0, 0.04, 0.06, 0.08][statik]! * (row?.bolt ?? 0) : 0;
      const frozen = winter > 0 ? [0, 0.03, 0.04, 0.05][winter]! * Math.min(CROWD_COUNTED, row?.rooted ?? 0) : 0;
      const relief = conduct > 0 && row?.charged ? [0, 0.1, 0.15, 0.2][conduct]! : 0;
      this.setModifier(hero, 'draft.rayo.estatica', 'attackSpeed', 'pct', bolts);
      this.setModifier(hero, 'draft.hielo.invierno', 'attackSpeed', 'pct', frozen);
      this.setModifier(hero, 'draft.rayo.conductor', 'cooldownReduction', 'flat', relief);
      if (bolts > 0 || frozen > 0 || relief > 0) any = true;
    }
    this.auraWritten = any;
  }

  /** Necrosis: a share of the bar per poisoned body, once per bite. */
  private payNecrosis(tally: Map<EntityId, { poisoned: number }>): void {
    for (const [heroId, row] of tally) {
      if (row.poisoned === 0) continue;
      const d = this.state.get(heroId);
      const rank = d ? rk(d, 'veneno.necrosis') : 0;
      if (rank === 0) continue;
      const hero = this.ctx.match.heroes.get(heroId);
      if (!hero || !hero.alive) continue;
      const perSecond = [0, 0.002, 0.003, 0.004][rank]!;
      this.combat.applyHeal(hero.id, hero.id, hero.stats.maxHealth * perSecond * Math.min(CROWD_COUNTED, row.poisoned) * ELEMENT_PERIOD);
    }
  }

  /**
   * Rescoldo's ground fires.
   *
   * Read on the element clock like everything else, so a body standing in one
   * is charged twice a second and not once a frame.
   */
  private tickEmbers(tick: number, bite: boolean): void {
    if (this.embers.length === 0) return;
    /** Quién ha pisado ya la Estela en este mordisco. */
    const trodden = new Set<EntityId>();
    for (let i = this.embers.length - 1; i >= 0; i--) {
      const patch = this.embers[i]!;
      if (patch.untilTick <= tick) {
        this.embers.splice(i, 1);
        continue;
      }
      if (!bite) continue;
      const hero = this.ctx.match.heroes.get(patch.heroId);
      if (!hero) continue;
      if (patch.fxId) this.fx(patch.fxId, patch.pos, patch.radius);
      else this.fx('burn.tick', patch.pos, patch.radius * 0.8);
      const d = this.state.get(hero.id);
      if (!d) continue;
      for (const foe of this.hostilesNear(hero, patch.pos, patch.radius)) {
        if (patch.trail) {
          if (trodden.has(foe.id)) continue;
          trodden.add(foe.id);
        }
        this.layCard(hero, d, foe.id, patch.element ?? 'fuego', patch.stacks);
      }
    }
  }

  /**
   * El recuento de orbes de Chispa que lleva un cuerpo. `count: 0` los apaga.
   *
   * Va por `vfx:orbs` y no por `this.fx` porque no es un efecto: es un estado
   * que vive sobre un monstruo que anda y cuyo NUMERO es la mecanica --- tres
   * orbes significa que el siguiente golpe descarga. El evento lleva escrito
   * el por que completo, y el modulo de efectos explica en `stepOrbs` por que
   * una rafaga de particulas no puede orbitar.
   *
   * Se reafirma desde tres sitios, a proposito: `addCharge` para que el orbe
   * aparezca en el golpe que lo pone, el tic de medio segundo para que siga
   * ahi, y `showBolts(id, 0)` desde la descarga, la caducidad y cualquier
   * reaccion que gaste el rayo. Si alguno se olvida, el modulo de efectos
   * suelta los orbes por su cuenta pasado un segundo largo.
   */
  private showBolts(unitId: EntityId, count: number): void {
    this.ctx.bus.emit('vfx:orbs', { unitId, count });
  }

  private elementDamage(charge: Charge, unit: UnitState, amount: number, type: DamageType, abilityId: string): void {
    this.combat.applyDamage({ targetId: unit.id, sourceId: charge.heroId, amount, type, abilityId });
  }

  /** Chispa's third stack: the body takes it, and two neighbours take half. */
  private discharge(charge: Charge, unit: UnitState, fromJump = false): void {
    const hero = this.ctx.match.heroes.get(charge.heroId);
    if (!hero) return;
    const d = this.state.get(hero.id);
    const amount = charge.power * this.maxStacks(d, 'rayo') * BOLT_RELEASE;

    // La cuenta se ha gastado: los orbes se apagan en el mismo instante en que
    // sale el arco. Antes de las dos ramas porque las dos descargan.
    this.showBolts(unit.id, 0);

    // Tormenta. The chain stops being a chain: one circle, everything in it,
    // at full power. It replaces the jumps rather than adding to them, which
    // is what the card says and why it is a capstone and not a fourth jump.
    const storm = d ? rk(d, 'rayo.tormenta') : 0;
    if (storm > 0) {
      const radius = [0, 4, 5, 6][storm]!;
      this.fx('elem.rayo.descarga', unit.pos, 1.2, unit.id, hero.id);
      this.elementDamage(charge, unit, amount, DamageType.Arcane, 'draft.rayo');
      for (const foe of this.hostilesNear(hero, unit.pos, radius)) {
        if (foe.id === unit.id) continue;
        this.fx('elem.rayo.descarga', foe.pos, 0.7, foe.id);
        this.arc('beam.arco', unit.pos, foe.pos);
        this.elementDamage(charge, foe, amount, DamageType.Arcane, 'draft.rayo');
      }
      return;
    }

    // Rayitos que envuelven el cuerpo, no una onda en el suelo.
    //
    // Era `impact.nova`: un anillo que se expande por el suelo desde un punto.
    // Esa es la gramatica de algo que ESTALLA EN EL SUELO, y la descarga no
    // ocurre en el suelo, ocurre sobre un cuerpo que lleva tres orbes
    // girando. El dueno lo señalo y tenia razon.
    this.fx('elem.rayo.descarga', unit.pos, 1.2, unit.id, hero.id);
    this.elementDamage(charge, unit, amount, DamageType.Arcane, 'draft.rayo');
    // Arco: two jumps, plus one per rank.
    const reach = 2 + (d ? rk(d, 'rayo.arco') : 0);
    // Relámpago: what each jump leaves behind. A charge BORN of a jump does
    // not seed again -- `fromJump` -- so the cascade is two deep and not
    // unbounded: at rank 3 a jump would land three stacks, discharge at once,
    // and seed three more bodies with three stacks each, for ever.
    const seed = fromJump ? 0 : d ? rk(d, 'rayo.relampago') : 0;
    let jumps = 0;
    for (const foe of this.hostilesNear(hero, unit.pos, 6)) {
      if (foe.id === unit.id || jumps >= reach) continue;
      jumps++;
      // El salto lleva la misma forma, mas pequeño: lo que llega al vecino es
      // el mismo arco, no otra cosa.
      this.fx('elem.rayo.descarga', foe.pos, 0.7, foe.id);
      this.arc('beam.arco', unit.pos, foe.pos);
      this.elementDamage(charge, foe, amount * 0.5, DamageType.Arcane, 'draft.rayo');
      // A charged jump keeps charging: the Yunque's rayo evolution is what
      // makes the chain self-sustaining, and Relámpago is the card that does
      // the same thing on purpose and deeper.
      const carry = Math.max(seed, d?.evolved.has(elementalEvoId('yunque', 'rayo')) ? 1 : 0);
      if (carry > 0) this.seedBolt(hero, foe.id, charge.power, carry);
    }
  }

  /**
   * One jump's worth of lightning, laid without letting it seed again.
   *
   * `addCharge` is what discharges a body that reaches the ceiling, and it
   * does not know where the stacks came from. So the cascade guard lives
   * here: if this seed tops the body out, the discharge is run directly with
   * `fromJump`, and `addCharge` never sees a full charge to re-enter on.
   */
  private seedBolt(hero: HeroState, targetId: EntityId, power: number, stacks: number): void {
    this.addCharge(hero, targetId, 'rayo', power, stacks);
    const charge = this.charges.get(targetId)?.get('rayo');
    // The flag, not a smaller stack: the discharge happens in `tickElements`,
    // a tick later, so the guard has to travel on the charge itself.
    // `addCharge` clears it on every ordinary application, so a body the hero
    // then hits himself is seeding again, which is right -- he swung at it.
    if (charge) charge.fromJump = true;
  }

  /**
   * The six reactions.
   *
   * Each consumes what it uses and says so in its own branch. The rule behind
   * the table: a reaction never adds a number the player has not already
   * bought -- it spends the charges that are on the body. Fire and ice do not
   * make more fire, they make the fire that was already there happen at once,
   * somewhere else, or to somebody else.
   */
  private react(hero: HeroState, targetId: EntityId, a: Element, b: Element): void {
    const byElement = this.charges.get(targetId);
    const target = this.ctx.match.units.get(targetId);
    if (!byElement || !target || !target.alive) return;

    const key = reactionKey(a, b);
    const name = REACTIONS[key];
    if (!name) return;

    const take = (e: Element): Charge | null => {
      const c = byElement.get(e) ?? null;
      return c;
    };
    const spend = (e: Element): void => {
      byElement.delete(e);
      if (e === 'hielo') this.writeFrost(target, null);
      // Virulencia se va con su veneno. Faltaba, y a un cuerpo al que la
      // Combustión le quitaba el veneno se le quedaba la armadura rota para
      // el resto de su vida.
      if (e === 'veneno') this.writeRot(target, null);
      // Una reaccion que gasta el rayo se lleva los orbes. Va aqui, en el
      // cierre, y no en cada rama: las tres reacciones de rayo pasan por aqui
      // y ninguna puede olvidarse.
      if (e === 'rayo') this.showBolts(targetId, 0);
    };
    // The reaction nodes all read off this one draft, so each branch below
    // reads its own two and nothing else.
    const d = this.state.get(hero.id) ?? emptyDraft();
    // Detonante, en el único sitio por el que pasa el daño de las cuatro.
    const louder = 1 + [0, 0.15, 0.25, 0.35][rk(d, 'rx.detonante')]!;
    const hit = (unit: UnitState, amount: number, type: DamageType): void => {
      this.combat.applyDamage({
        targetId: unit.id,
        sourceId: hero.id,
        amount: amount * louder,
        type,
        abilityId: `draft.${key}`,
      });
    };

    const fuego = take('fuego');
    const hielo = take('hielo');
    const rayo = take('rayo');
    const veneno = take('veneno');


    switch (key) {
      case 'fuego|hielo': {
        // Vapor: the steam scalds a ring and the cold leaves it unarmoured.
        if (!fuego || !hielo) return;
        const burst = fuego.power * fuego.stacks * 3;
        // Hervor widens it; Vapor denso deepens the armour loss.
        const radius = [3.5, 5, 6, 7][rk(d, 'rx.hervor')]!;
        const strip = [0.25, 0.35, 0.45, 0.55][rk(d, 'rx.vaporDenso')]!;
        // `rx.vapor` y no `impact.nova`: el vapor no cae al suelo, sube. Es la
        // cuarta vez que un anillo en el suelo resulta ser lo que el dueño
        // estaba viendo y no sabía nombrar. Ver la nota del efecto en
        // `vfx/specs.ts`.
        this.fx('rx.vapor', target.pos, radius, undefined, hero.id);
        for (const foe of this.hostilesNear(hero, target.pos, radius)) {
          hit(foe, burst, DamageType.Frost);
          // Rewritten, never pushed: a second steam inside the four seconds
          // used to add a second -25 %, and a third, down to the floor.
          this.setModifier(foe, 'draft.vapor', 'armor', 'pct', -strip);
          this.vaporUntil.set(foe.id, this.ctx.clock.tick + Math.round(4 / SIM_STEP));
        }
        spend('fuego');
        spend('hielo');
        break;
      }
      case 'fuego|rayo': {
        // Fulgor: everything on the body goes off at once, outwards.
        if (!fuego || !rayo) return;
        const burst = (fuego.power * fuego.stacks + rayo.power * rayo.stacks) * 2.5;
        // Estalla en el cuerpo, no en el suelo: chispas y ascuas a la vez.
        this.fx('rx.fulgor', target.pos, 4.5, undefined, hero.id);
        const blind = rk(d, 'rx.fulgorCegador');
        for (const foe of this.hostilesNear(hero, target.pos, 4.5)) {
          hit(foe, burst, DamageType.Fire);
          // Fulgor cegador. Written as damage and not as a miss chance: see
          // the card's own note.
          if (blind > 0) {
            this.writeTimed(
              foe,
              {
                stat: 'attackDamage',
                op: 'pct',
                value: -[0, 0.15, 0.25, 0.35][blind]!,
                sourceId: 'draft.rx.fulgorCegador',
              },
              3,
            );
          }
        }
        // Eco de fulgor: the same burst again, a second later, weaker. Booked
        // through `after` because the queue is spent within the tick.
        const echo = rk(d, 'rx.ecoFulgor');
        if (echo > 0) {
          this.after(1, {
            kind: 'fulgor',
            heroId: hero.id,
            pos: { x: target.pos.x, z: target.pos.z },
            radius: 4.5,
            amount: burst * louder * [0, 0.3, 0.45, 0.6][echo]!,
          });
        }
        spend('fuego');
        spend('rayo');
        break;
      }
      case 'fuego|veneno': {
        // Combustión: the poison stops being a clock and becomes one number.
        if (!fuego || !veneno) return;
        this.fx('rx.combustion', target.pos, 1.5, undefined, hero.id);
        // Carga hueca multiplies the poison side of it, and only that side.
        const hollow = [1, 1.5, 1.75, 2][rk(d, 'rx.cargaHueca')]!;
        hit(
          target,
          strengthOf(veneno) * veneno.stacks * veneno.left * hollow + fuego.power * fuego.stacks * 2,
          DamageType.Pure,
        );
        // Rescoldo leaves the fire on the floor for whoever walks through it.
        const embers = rk(d, 'rx.rescoldo');
        if (embers > 0) {
          this.embers.push({
            heroId: hero.id,
            pos: { x: target.pos.x, z: target.pos.z },
            radius: 2.6,
            untilTick: this.ctx.clock.tick + Math.round(4 / SIM_STEP),
            stacks: embers,
          });
        }
        spend('fuego');
        spend('veneno');
        break;
      }
      case 'hielo|rayo': {
        // Superconducción: the cold conducts, and what it conducts stops it.
        if (!hielo || !rayo) return;
        // Era `impact.nova` a 2 m: un anillo que se abre por el suelo. Esta
        // reacción no toca a nadie por área --- el golpe es al cuerpo, y la
        // cadena, si la hay, va a cuerpos concretos uno por uno --- así que el
        // anillo estaba dibujando un radio que no existe. Misma pega que la
        // que el dueño señaló en la descarga de Chispa, y mismo arreglo: el
        // arco sobre el cuerpo al que le pasa.
        this.fx('rx.superconduccion', target.pos, 1.2, target.id, hero.id);
        const jolt = rayo.power * rayo.stacks * 3;
        hit(target, jolt, DamageType.Arcane);
        // Cadena fría is what makes it a chain at all; Helada conducida is
        // what the chain leaves behind.
        const chain = rk(d, 'rx.cadenaFria');
        const chill = rk(d, 'rx.heladaConducida');
        if (chain > 0) {
          const reach = [0, 2, 3, 4][chain]!;
          let hops = 0;
          for (const foe of this.hostilesNear(hero, target.pos, 6)) {
            if (foe.id === target.id || hops >= reach) continue;
            hops++;
            this.fx('elem.rayo.descarga', foe.pos, 0.7, foe.id);
            this.arc('beam.arcoFrio', target.pos, foe.pos);
            hit(foe, jolt, DamageType.Arcane);
            if (chill > 0) this.addCharge(hero, foe.id, 'hielo', hielo.power, chill);
          }
        }
        spend('rayo');
        // The frost is not spent -- it is driven to its last stack, which is
        // the stop. That is the reaction: lightning finishes the freeze.
        hielo.stacks = this.maxStacks(d, 'hielo');
        hielo.left = Math.max(1, this.rootSeconds(d));
        if (!hielo.sealed) this.seal(hero, d, target, hielo);
        this.writeFrost(target, hielo);
        break;
      }
      case 'hielo|veneno': {
        // Gangrena: cold slows everything, the poison included.
        if (!hielo || !veneno) return;
        this.fx('rx.gangrena', target.pos, 1.3);
        veneno.gangrene = true;
        veneno.left = this.chargeLife(d, 'veneno') * 2;
        // Hueso quebrado: armour off for as long as that doubled poison lasts.
        const bone = rk(d, 'rx.huesoQuebrado');
        if (bone > 0) {
          this.writeTimed(
            target,
            {
              stat: 'armor',
              op: 'pct',
              value: -[0, 0.15, 0.2, 0.25][bone]!,
              sourceId: 'draft.rx.huesoQuebrado',
            },
            veneno.left,
          );
        }
        // Lentitud contagiosa: the cold the reaction spends is left on the
        // ground around the body instead of vanishing with it.
        const creep = rk(d, 'rx.lentitudContagiosa');
        if (creep > 0) {
          for (const foe of this.hostilesNear(hero, target.pos, [0, 2, 3, 4][creep]!)) {
            this.writeTimed(
              foe,
              { stat: 'moveSpeed', op: 'pct', value: -0.25, sourceId: 'draft.rx.lentitudContagiosa' },
              3,
            );
          }
        }
        spend('hielo');
        break;
      }
      case 'rayo|veneno': {
        // Corrosión: the charge carries the poison down the line.
        if (!rayo || !veneno) return;
        // Línea larga reaches further; Ácido sets a floor on what arrives.
        const reach = 7 + [0, 4, 6, 8][rk(d, 'rx.lineaLarga')]!;
        const floor = [0, 2, 3, 4][rk(d, 'rx.acido')]!;
        // Tampoco un anillo. El anillo decía "todo lo que haya en 7 m", y lo
        // que ocurre es que el veneno salta a TRES cuerpos como mucho: se
        // pinta el arco en el cuerpo de origen y otro en cada uno de los que
        // de verdad recibe algo, que es la cuenta que el jugador puede
        // comprobar mirando.
        this.fx('rx.corrosion', target.pos, 1.2, target.id, hero.id);
        let spread = 0;
        for (const foe of this.hostilesNear(hero, target.pos, reach)) {
          if (foe.id === target.id || spread >= 3) continue;
          spread++;
          this.fx('rx.corrosion', foe.pos, 0.7, foe.id);
          this.arc('beam.veneno', target.pos, foe.pos);
          this.addCharge(
            hero,
            foe.id,
            'veneno',
            veneno.power,
            Math.max(floor, veneno.stacks),
            veneno.gangrene === true,
          );
        }
        spend('rayo');
        break;
      }
    }

    if (byElement.size === 0) this.charges.delete(targetId);

    if (!this.seenReactions.has(key)) {
      this.seenReactions.add(key);
      this.ctx.bus.emit('ui:notify', { text: `¡${name}!`, severity: 'reward', heroId: hero.id });
    }
  }

  // ── Relics ─────────────────────────────────────────────────────────────────

  /**
   * Sudario de hojas. Blades on a ring, damaging what they sweep through.
   *
   * Per-unit cooldown rather than per-blade collision: five blades on a creep
   * standing in the ring would otherwise deal five hits a tick, which is not a
   * weapon, it is a crash.
   */
  private tickBlades(hero: HeroState, d: HeroDraft, step: number): void {
    const rank = d.ranks.get('sudario') ?? 0;
    if (rank === 0) return;
    const evolved = d.evolved.has('molino');
    const count = evolved ? 7 : [0, 1, 2, 3, 5][rank]!;
    const radius = evolved ? 3.4 : 2.5;
    const speed = evolved ? 3.1 : 2.2;

    d.bladePhase = (d.bladePhase + speed * step) % 6.283185307179586;

    // Drawn every tick, cut every 0.12 s.
    //
    // These are two different clocks and conflating them is how the relic shipped
    // invisible: the damage pass is throttled because a blade that bit on every
    // tick would be four times the relic it is meant to be, and the visual was
    // written inside that throttle, so a hero with nothing in range drew nothing
    // at all. The blade is a thing in the world; it is there whether or not it
    // is currently cutting someone.
    // Cada hoja lleva el filo de uno de los elementos que la reliquia ha
    // fundido, por turnos: con dos elementos, una de fuego y una de hielo.
    const dyes = this.dyesOf(d, 'sudario');
    for (let i = 0; i < count; i++) {
      const a = d.bladePhase + (i / count) * 6.283185307179586;
      this.fx(
        dyes.length === 0 ? 'draft.blade' : `draft.blade.${dyes[i % dyes.length]!}`,
        { x: hero.pos.x + cos(a) * radius, z: hero.pos.z + sin(a) * radius },
      );
    }

    d.bladeTimer -= step;
    if (d.bladeTimer > 0) return;
    d.bladeTimer = 0.12;

    const tick = this.ctx.clock.tick;
    const damage = this.bladeDamage(hero, evolved);

    for (let i = 0; i < count; i++) {
      const a = d.bladePhase + (i / count) * 6.283185307179586;
      const at = { x: hero.pos.x + cos(a) * radius, z: hero.pos.z + sin(a) * radius };
      for (const foe of this.hostilesNear(hero, at, 1.1)) {
        const until = d.bladeHits.get(foe.id) ?? 0;
        if (tick < until) continue;
        d.bladeHits.set(foe.id, tick + Math.round(BLADE_PERIOD / SIM_STEP));
        this.combat.applyDamage({
          targetId: foe.id,
          sourceId: hero.id,
          amount: damage,
          type: DamageType.Physical,
          canCrit: true,
          abilityId: 'draft.sudario',
        });
        this.relicElements(hero, d, foe.id, 'sudario');
        this.fx('hit.pierce', foe.pos, 0.8);
      }
    }
    // The map is only pruned here, where it is already being walked. A cleanup
    // pass over every hero every tick would cost more than it saves.
    if (d.bladeHits.size > 96) {
      for (const [id, until] of d.bladeHits) if (tick >= until) d.bladeHits.delete(id);
    }
  }

  private bladeDamage(hero: HeroState, evolved: boolean): number {
    const base = BLADE_DAMAGE + hero.stats.attackDamage * 0.25 + hero.stats.spellPower * 0.15;
    return base * (evolved ? 1.8 : 1);
  }

  /**
   * Molino de alba: the blade a critical cut throws out of the ring.
   *
   * It buries itself in the FIRST body on its way and stops there. A blade
   * that went through everything would multiply a crowd by itself -- every
   * body in the ring throwing a blade at every body behind it -- and this ring
   * already bites the whole crowd. It cannot crit, so a throw never throws.
   */
  private flingBlade(hero: HeroState, towards: Vec2): void {
    const dx = towards.x - hero.pos.x;
    const dz = towards.z - hero.pos.z;
    const len = hypot(dx, dz);
    if (len < 0.01) return;
    const ux = dx / len;
    const uz = dz / len;
    const inner = 3.4;
    const reach = 9;
    let first: UnitState | null = null;
    let nearest = reach;
    for (const foe of this.hostilesNear(hero, hero.pos, reach)) {
      const ox = foe.pos.x - hero.pos.x;
      const oz = foe.pos.z - hero.pos.z;
      const along = ox * ux + oz * uz;
      if (along < inner || along >= nearest) continue;
      if (Math.abs(ox * uz - oz * ux) > foe.radius + 0.6) continue;
      nearest = along;
      first = foe;
    }
    const from = { x: hero.pos.x + ux * inner, z: hero.pos.z + uz * inner };
    const to = first ? first.pos : { x: hero.pos.x + ux * reach, z: hero.pos.z + uz * reach };
    this.ctx.services.tryGet(VfxKey)?.projectile('shot.hoja', from, { x: to.x, z: to.z });
    if (!first) return;
    this.combat.applyDamage({
      targetId: first.id,
      sourceId: hero.id,
      amount: this.bladeDamage(hero, true),
      type: DamageType.Physical,
      abilityId: 'draft.molino',
    });
    const d = this.state.get(hero.id);
    if (d) this.relicElements(hero, d, first.id, 'sudario');
  }

  /** The elements this hero's copy of `relic` has fused with, in table order. */
  private dyesOf(d: HeroDraft, relic: string): Element[] {
    if (d.evolved.size === 0) return NO_DYES;
    return ELEMENTS.filter((el) => d.evolved.has(elementalEvoId(relic, el)));
  }

  /** One standing accent per element fused into an aura: shape, not tint. */
  private accents(hero: HeroState, d: HeroDraft, relic: string, radius: number): void {
    for (const el of this.dyesOf(d, relic)) this.fx(`acento.${el}`, hero.pos, radius, hero.id);
  }

  /** A line between two bodies: what jumped, and from whom. Presentation. */
  private arc(beamId: string, from: Vec2, to: Vec2): void {
    this.ctx.services
      .tryGet(VfxKey)
      ?.beam(beamId, { x: from.x, z: from.z }, { x: to.x, z: to.z }, 0.2);
  }

  /** Rescoldo vital: un tanto por ciento de la vida máxima, repartido tic a tic. */
  private tickVital(hero: HeroState, d: HeroDraft, step: number): void {
    const rank = d.ranks.get('rescoldoVital') ?? 0;
    if (rank === 0 || hero.health >= hero.stats.maxHealth) return;
    hero.health = Math.min(hero.stats.maxHealth, hero.health + hero.stats.maxHealth * 0.003 * rank * step);
  }

  /** Brasa del vado, and Pira, which is the same aura paid for differently. */
  private tickEmber(hero: HeroState, d: HeroDraft, step: number): void {
    const rank = d.ranks.get('brasa') ?? 0;
    if (rank === 0) return;
    d.emberTimer -= step;
    if (d.emberTimer > 0) return;
    d.emberTimer = EMBER_PERIOD;

    const radius = [0, 3, 3.6, 4.2, 5][rank]!;

    // Drawn every period, biting or not. This is the whole fix for the card
    // the owner could not see: it used to draw `aura.shout` only on the
    // periods where it damaged something, so a hero walking a quiet lane with
    // the card equipped showed nothing at all, and even when it did fire it
    // was the generic impact ring every shout uses.
    //
    // `aura.brasa` lives 1.0 s, exactly twice this period, and its curves are
    // triangles -- two of those offset by half their life sum to a constant,
    // so the aura holds steady instead of pulsing twice a second. If
    // EMBER_PERIOD ever changes, that life has to change with it.
    this.fx('aura.brasa', hero.pos, radius, hero.id);
    this.accents(hero, d, 'brasa', radius);

    const amount = (12 + hero.stats.spellPower * 0.35 + hero.stats.attackDamage * 0.2) * EMBER_PERIOD * 2;
    let burnt = 0;
    let puffs = 0;
    for (const foe of this.hostilesNear(hero, hero.pos, radius)) {
      burnt += this.combat.applyDamage({
        targetId: foe.id,
        sourceId: hero.id,
        amount,
        type: DamageType.Fire,
        abilityId: 'draft.brasa',
      });
      // That it is biting, on the bodies themselves, because the aura alone
      // cannot say whether anything inside it is taking damage. Capped: one
      // puff per creep in the radius is twenty of them twice a second by the
      // fiftieth wave, for a card that has already made its point.
      if (puffs < 4) {
        puffs++;
        this.fx('burn.tick', foe.pos, 0.6);
      }
      this.relicElements(hero, d, foe.id, 'brasa');
    }
    if (burnt > 0 && d.evolved.has('pira')) {
      this.combat.applyHeal(hero.id, hero.id, burnt * 0.0125);
    }
  }

  /** Tormenta anclada only: the un-evolved Yunque counts attacks instead. */
  private tickAnvil(hero: HeroState, d: HeroDraft, step: number): void {
    if (!d.evolved.has('tormenta')) return;
    d.anvilTimer -= step;
    if (d.anvilTimer > 0) return;
    d.anvilTimer = 1.5;

    // As far as the hero can actually shoot, and never less than twelve.
    //
    // This is why the owner saw the storm STOP when the relic evolved. The
    // un-evolved Yunque fires on his attacks, so it reaches whatever he
    // reaches; the evolution hunts on its own and was hunting inside a fixed
    // twelve metres. A marksman with the reach cap and a `Tratado de destreza`
    // or two shoots from further than that, so a turret Talon evolved his
    // relic and watched it go quiet -- the one build it was written for.
    const reach = Math.max(12, hero.stats.attackRange + 4);
    let best: UnitState | null = null;
    for (const foe of this.hostilesNear(hero, hero.pos, reach)) {
      if (!best || foe.health > best.health) best = foe;
    }
    if (best) this.strikeAnvil(hero, best.id);
  }

  private strikeAnvil(hero: HeroState, targetId: EntityId): void {
    const target = this.ctx.match.units.get(targetId);
    if (!target || !target.alive) return;
    const d = this.state.get(hero.id);
    const rank = d?.ranks.get('yunque') ?? 0;
    const amount = ANVIL_DAMAGE + hero.stats.attackDamage * 1.1 + hero.stats.spellPower * 0.9;

    this.combat.applyDamage({
      targetId: target.id,
      sourceId: hero.id,
      amount,
      type: DamageType.Arcane,
      canCrit: true,
      abilityId: 'draft.yunque',
    });
    // Un rayo que cae, no un anillo que se abre. La carta se llama "Yunque
    // del cielo" y su descripcion dice "cae un rayo"; lo que se dibujaba era
    // `impact.nova`, una onda expandiendose por el suelo, que dice que algo
    // estallo ahi abajo y que hace dano en un radio. Ni una cosa ni la otra.
    // Ver `BoltSpec` en src/vfx/specs.ts: la gramatica de "algo cae" no
    // existia en el motor, y por eso se habia cogido prestada la equivocada.
    this.fx('impact.rayoCae', target.pos, 1, undefined, hero.id);

    if (d) {
      this.relicElements(hero, d, target.id, 'yunque');
      for (const el of this.dyesOf(d, 'yunque')) this.fx(`toque.${el}`, target.pos, 1);
    }

    // Rank 3 and the evolution arc onward. Two more, nearest first, at half.
    if (rank < 3 && !d?.evolved.has('tormenta')) return;
    let jumps = 0;
    for (const foe of this.hostilesNear(hero, target.pos, 5)) {
      if (foe.id === target.id || jumps >= 2) continue;
      jumps++;
      this.combat.applyDamage({
        targetId: foe.id,
        sourceId: hero.id,
        amount: amount * 0.5,
        type: DamageType.Arcane,
        abilityId: 'draft.yunque',
      });
      // El salto es el mismo arco que usa Chispa al saltar: lo que llega al
      // vecino viene de al lado, no del cielo, y tiene que verse distinto del
      // rayo que cayo.
      this.fx('elem.rayo.descarga', foe.pos, 0.7, foe.id);
      this.arc('beam.arco', target.pos, foe.pos);
      if (d) this.relicElements(hero, d, foe.id, 'yunque');
    }
  }

  /** Clavo de gravedad, and Singularidad, which pulls the whole ring. */
  private tickNail(hero: HeroState, d: HeroDraft, step: number): void {
    const rank = d.ranks.get('clavo') ?? 0;
    if (rank === 0) return;
    d.nailTimer -= step;
    if (d.nailTimer > 0) return;
    const singular = d.evolved.has('singularidad');
    d.nailTimer = singular ? 6 : [0, 8, 6, 4.5][rank]!;

    const victims = this.hostilesNear(hero, hero.pos, 14);
    if (victims.length === 0) return;

    if (singular) {
      for (const foe of victims) this.haul(hero, foe, 2.6);
      for (const foe of victims) {
        const runtime = runtimeOf(foe.id);
        if (runtime) runtime.stunnedUntilTick = this.ctx.clock.tick + Math.round(1.5 / SIM_STEP);
        this.relicElements(hero, d, foe.id, 'clavo');
      }
      this.fx('relic.singularidad', hero.pos, 5, hero.id);
      return;
    }

    let far: UnitState | null = null;
    let best = -1;
    for (const foe of victims) {
      const dd = hypot(foe.pos.x - hero.pos.x, foe.pos.z - hero.pos.z);
      if (dd > best) {
        best = dd;
        far = foe;
      }
    }
    if (!far) return;
    this.arc('beam.gravedad', hero.pos, far.pos);
    this.fx('relic.clavo', far.pos, 1.2, far.id);
    for (const el of this.dyesOf(d, 'clavo')) this.fx(`toque.${el}`, far.pos, 1);
    this.haul(hero, far, 3);
    this.relicElements(hero, d, far.id, 'clavo');
  }

  /**
   * Starts dragging a unit to `gap` metres from the hero, in a straight line.
   *
   * Dragged and not placed. It used to write the final position on the spot,
   * eleven metres in one tick, which is a teleport however the card words it.
   * The body is held still meanwhile so its own legs do not argue with it.
   */
  private haul(hero: HeroState, unit: UnitState, gap: number): void {
    const dx = hero.pos.x - unit.pos.x;
    const dz = hero.pos.z - unit.pos.z;
    const len = hypot(dx, dz);
    if (len <= gap) return;
    // Stops short rather than leaving a body inside a cliff it cannot leave.
    let stop = gap;
    if (this.terrain) {
      while (
        stop < len &&
        !this.terrain.isWalkable(hero.pos.x - (dx / len) * stop, hero.pos.z - (dz / len) * stop)
      ) {
        stop += 0.5;
      }
      if (stop >= len) return;
    }
    const untilTick = this.ctx.clock.tick + Math.round(HAUL_SECONDS / SIM_STEP);
    this.hauls = this.hauls.filter((h) => h.unitId !== unit.id);
    this.hauls.push({ unitId: unit.id, heroId: hero.id, gap: stop, untilTick });
    const runtime = runtimeOf(unit.id);
    if (runtime) runtime.stunnedUntilTick = Math.max(runtime.stunnedUntilTick ?? 0, untilTick);
  }

  private tickHauls(tick: number): void {
    for (let i = this.hauls.length - 1; i >= 0; i--) {
      const h = this.hauls[i]!;
      const unit = this.ctx.match.units.get(h.unitId);
      const hero = this.ctx.match.heroes.get(h.heroId);
      const left = h.untilTick - tick;
      if (!unit || !unit.alive || !hero || left <= 0) {
        this.hauls.splice(i, 1);
        continue;
      }
      const dx = hero.pos.x - unit.pos.x;
      const dz = hero.pos.z - unit.pos.z;
      const len = hypot(dx, dz);
      if (len <= h.gap) continue;
      const step = (len - h.gap) / left;
      unit.pos.x += (dx / len) * step;
      unit.pos.z += (dz / len) * step;
      unit.vel.x = 0;
      unit.vel.z = 0;
    }
  }

  /** Campanario: a slow and a hole in the armour, on everything in the ring. */
  private tickBell(hero: HeroState, d: HeroDraft, step: number): void {
    const rank = d.ranks.get('campanario') ?? 0;
    if (rank === 0) return;
    d.bellTimer -= step;
    if (d.bellTimer > 0) return;
    d.bellTimer = [0, 15, 12, 9][rank]!;

    const victims = this.hostilesNear(hero, hero.pos, 8);
    if (victims.length === 0) return;
    const until = this.ctx.clock.tick + Math.round(4 / SIM_STEP);
    for (const foe of victims) {
      // Vulnerability has no stat of its own, so it is spent where the damage
      // formula already looks: armour down is damage up, and honestly so.
      // Two heroes with the bell do not ring it twice on the same body.
      foe.modifiers = foe.modifiers.filter((m) => m.sourceId !== 'draft.campanario');
      // Era -12 a secas: a un bastión de la 50 le dejaba 109 de 121.
      foe.modifiers.push({ stat: 'armor', op: 'pct', value: -1, sourceId: 'draft.campanario' });
      foe.modifiers.push({ stat: 'moveSpeed', op: 'pct', value: -0.4, sourceId: 'draft.campanario' });
      this.relicElements(hero, d, foe.id, 'campanario');
      this.combat.recomputeStats(foe);
      const runtime = runtimeOf(foe.id);
      if (runtime) runtime.bellUntilTick = until;
    }
    this.fx('relic.campana', hero.pos, 8);
    this.accents(hero, d, 'campanario', 8);
    this.queueBellClear(until);
  }

  /**
   * Takes the bell's modifiers off again.
   *
   * The ability module owns timed modifiers for abilities, and a relic is not
   * an ability: rather than reach into its private list, the clear is booked
   * here as plain state that a snapshot can carry.
   */
  private bellClears: number[] = [];

  private queueBellClear(atTick: number): void {
    if (!this.bellClears.includes(atTick)) this.bellClears.push(atTick);
  }

  private runBellClears(tick: number): void {
    if (this.bellClears.length === 0) return;
    const due = this.bellClears.filter((t) => t <= tick);
    if (due.length === 0) return;
    this.bellClears = this.bellClears.filter((t) => t > tick);
    for (const unit of this.ctx.match.units.values()) {
      const runtime = runtimeOf(unit.id);
      if (!runtime?.bellUntilTick || runtime.bellUntilTick > tick) continue;
      runtime.bellUntilTick = undefined;
      const before = unit.modifiers.length;
      unit.modifiers = unit.modifiers.filter((m) => m.sourceId !== 'draft.campanario');
      if (unit.modifiers.length !== before) this.combat.recomputeStats(unit);
    }
  }

  /** Fuelle de ánimas, and Osario, whose dead explode. */
  private tickBellows(hero: HeroState, d: HeroDraft, step: number): void {
    const rank = d.ranks.get('fuelle') ?? 0;
    if (rank === 0) return;

    // Prune the dead first, so the cap counts bodies that exist.
    d.risen = d.risen.filter((id) => this.ctx.match.units.get(id)?.alive === true);

    d.bellowsTimer -= step;
    if (d.bellowsTimer > 0) return;
    d.bellowsTimer = BELLOWS_PERIOD;

    const cap = d.evolved.has('osario') ? 8 : [0, 2, 3, 4][rank]!;
    if (d.risen.length >= cap) return;

    const a = (d.risen.length / Math.max(1, cap)) * 6.283185307179586;
    const beside = { x: hero.pos.x + cos(a) * 1.8, z: hero.pos.z + sin(a) * 1.8 };
    // Con la espalda contra un risco, más cerca: no dentro de la piedra.
    const at = this.terrain ? strideToward(this.terrain, hero.pos, beside, 0.5) : beside;
    const unit = this.units.spawnEnemy('skeleton', at, hero.team as TeamId, 1);
    // The allegiance lives in the faction, which is what combat reads. Copied
    // from `SabotageModule.summon`, which is the only other place in the game
    // that turns a creep into an ally.
    unit.faction = (hero.team === 1 ? Faction.TeamB : Faction.TeamA) as Faction;
    unit.team = hero.team;
    const runtime = runtimeOf(unit.id);
    if (runtime) {
      runtime.allied = true;
      runtime.summonedAtTick = this.ctx.clock.tick;
      runtime.expiresAtTick = this.ctx.clock.tick + Math.round(BELLOWS_LIFE / SIM_STEP);
      runtime.raisedBy = hero.id;
    }
    d.risen.push(unit.id);
    this.fx('relic.animas', at, 1.2);
  }

  // ── Las cartas que atacan solas ────────────────────────────────────────────

  /**
   * Un reloj por carta. Devuelve si ya toca, y se queda en cero mientras no se
   * gaste: una bola de fuego sin nadie delante sale en cuanto aparece alguien,
   * y no cuando le vuelva a tocar.
   */
  private ready(d: HeroDraft, id: string, step: number): boolean {
    const left = Math.max(0, (d.clocks[id] ?? 0) - step);
    d.clocks[id] = left;
    return left <= 0;
  }

  /** El daño que promete `says`, con los mismos dos números. */
  private cardDamage(hero: HeroState, key: keyof typeof CARD_HIT, rank: number): number {
    const [base, pct] = CARD_HIT[key][rank] ?? [0, 0];
    return base + ((hero.stats.attackDamage + hero.stats.spellPower) * pct) / 100;
  }

  /** La carga de un elemento, puesta por una carta de su rama. */
  private layCard(hero: HeroState, d: HeroDraft, targetId: EntityId, element: Element, stacks: number): void {
    const rank = rk(d, ELEMENT_CARD[element]);
    if (rank === 0) return;
    this.addCharge(hero, targetId, element, this.elementPower(hero, element, rank), stacks);
  }

  private stun(unit: UnitState, seconds: number): void {
    const runtime = runtimeOf(unit.id);
    if (!runtime) return;
    runtime.stunnedUntilTick = Math.max(
      runtime.stunnedUntilTick ?? 0,
      this.ctx.clock.tick + Math.round(seconds / SIM_STEP),
    );
  }

  private nearest(hero: HeroState, radius: number): UnitState | null {
    let best: UnitState | null = null;
    let near = Infinity;
    for (const foe of this.hostilesNear(hero, hero.pos, radius)) {
      const gap = hypot(foe.pos.x - hero.pos.x, foe.pos.z - hero.pos.z);
      if (gap < near) {
        near = gap;
        best = foe;
      }
    }
    return best;
  }

  /** Un proyectil que se ve volar. Devuelve cuánto tarda, que es cuándo pega. */
  private shoot(id: string, from: Vec2, to: Vec2, speed: number): number {
    this.ctx.services
      .tryGet(VfxKey)
      ?.projectile(id, { x: from.x, z: from.z }, { x: to.x, z: to.z }, { speed });
    return hypot(to.x - from.x, to.z - from.z) / speed;
  }

  private tickFireball(hero: HeroState, d: HeroDraft, step: number): void {
    const rank = rk(d, 'fuego.bola');
    if (rank === 0 || !this.ready(d, 'fuego.bola', step)) return;
    const foe = this.nearest(hero, 12);
    if (!foe) return;
    d.clocks['fuego.bola'] = [0, 5, 4, 3][rank]!;
    const pos = { x: foe.pos.x, z: foe.pos.z };
    this.after(this.shoot('shot.bola', hero.pos, pos, 22), {
      kind: 'blast',
      heroId: hero.id,
      pos,
      radius: 2.5,
      amount: this.cardDamage(hero, 'bola', rank),
      type: DamageType.Fire,
      sourceId: 'draft.fuego.bola',
      fxId: 'card.bola',
      element: 'fuego',
    });
  }

  /** Una ascua por cada metro y pico andado. Quieto no se deja nada. */
  private tickTrail(hero: HeroState, d: HeroDraft): void {
    const rank = rk(d, 'fuego.estela');
    if (rank === 0) return;
    const last = d.trailAt;
    if (last && hypot(hero.pos.x - last.x, hero.pos.z - last.z) < 1.2) return;
    d.trailAt = { x: hero.pos.x, z: hero.pos.z };
    // El primer punto sólo se apunta: coger la carta no enciende el suelo.
    if (!last) return;
    this.embers.push({
      heroId: hero.id,
      pos: { x: hero.pos.x, z: hero.pos.z },
      radius: 1.1,
      untilTick: this.ctx.clock.tick + Math.round([0, 2, 3, 4][rank]! / SIM_STEP),
      stacks: 1,
      fxId: 'card.estela',
      trail: true,
    });
    this.fx('card.estela', hero.pos, 1.1);
  }

  private tickLance(hero: HeroState, d: HeroDraft, step: number): void {
    const rank = rk(d, 'hielo.lanza');
    if (rank === 0 || !this.ready(d, 'hielo.lanza', step)) return;
    const reach = 12;
    const aim = this.nearest(hero, reach);
    if (!aim) return;
    const len = hypot(aim.pos.x - hero.pos.x, aim.pos.z - hero.pos.z);
    if (len < 0.01) return;
    d.clocks['hielo.lanza'] = [0, 6, 5, 4][rank]!;
    const ux = (aim.pos.x - hero.pos.x) / len;
    const uz = (aim.pos.z - hero.pos.z) / len;
    const speed = 34;
    this.shoot('shot.lanza', hero.pos, { x: hero.pos.x + ux * reach, z: hero.pos.z + uz * reach }, speed);
    const amount = this.cardDamage(hero, 'lanza', rank);
    for (const foe of this.hostilesNear(hero, hero.pos, reach)) {
      const ox = foe.pos.x - hero.pos.x;
      const oz = foe.pos.z - hero.pos.z;
      const along = ox * ux + oz * uz;
      if (along < 0 || Math.abs(ox * uz - oz * ux) > foe.radius + 0.7) continue;
      // Cada uno cuando la punta le llega, no todos a la vez.
      this.after(along / speed, {
        kind: 'spike',
        heroId: hero.id,
        targetId: foe.id,
        amount,
        type: DamageType.Frost,
        sourceId: 'draft.hielo.lanza',
        fxId: 'toque.hielo',
        fxScale: 1,
        element: 'hielo',
        stacks: rank,
      });
    }
  }

  /** Pone una coraza, o la rellena si la que queda es menor. */
  private raiseWard(hero: HeroState, points: number): void {
    const runtime = runtimeOf(hero.id);
    if (!runtime) return;
    if (!runtime.ward || runtime.ward.left < points) runtime.ward = { left: points, max: points };
    this.fx('card.coraza', hero.pos, 1.3, hero.id, hero.id);
  }

  private tickWard(hero: HeroState, d: HeroDraft, step: number): void {
    const rank = rk(d, 'hielo.coraza');
    if (rank > 0 && this.ready(d, 'hielo.coraza', step)) {
      d.clocks['hielo.coraza'] = [0, 14, 12, 10][rank]!;
      this.raiseWard(hero, hero.stats.maxHealth * [0, 0.08, 0.12, 0.16][rank]!);
      this.fx('card.coraza.sube', hero.pos, 1.3, hero.id, hero.id);
    }
    // Mientras aguante, se ve: dos veces por segundo, como las cargas.
    if (!runtimeOf(hero.id)?.ward) return;
    if (!this.ready(d, 'coraza.ver', step)) return;
    d.clocks['coraza.ver'] = ELEMENT_PERIOD;
    this.fx('card.coraza', hero.pos, 1.3, hero.id, hero.id);
  }

  private tickStormOrbs(hero: HeroState, d: HeroDraft, step: number): void {
    const rank = rk(d, 'rayo.orbes');
    if (rank === 0) return;
    if (this.ready(d, 'orbes.ver', step)) {
      d.clocks['orbes.ver'] = ELEMENT_PERIOD;
      this.showBolts(hero.id, rank);
    }
    // Un reloj por orbe, desfasados la primera vez: tres rayos seguidos se
    // leen como tres orbes, y tres a la vez se leen como uno gordo.
    for (let i = 0; i < rank; i++) {
      const id = `orbe.${i}`;
      if (d.clocks[id] === undefined) d.clocks[id] = (i * 2) / rank;
      if (!this.ready(d, id, step)) continue;
      const foe = this.nearest(hero, 9);
      if (!foe) continue;
      d.clocks[id] = 2;
      this.queue.push({
        kind: 'spike',
        heroId: hero.id,
        targetId: foe.id,
        amount: this.cardDamage(hero, 'orbe', rank),
        type: DamageType.Arcane,
        sourceId: 'draft.rayo.orbes',
        fxId: 'elem.rayo.descarga',
        fxScale: 0.7,
        element: 'rayo',
        stacks: 1,
      });
    }
  }

  /** Sobrecarga: usar una habilidad llama a los rayos. */
  private overload(hero: HeroState, d: HeroDraft): void {
    const rank = rk(d, 'rayo.sobrecarga');
    if (rank === 0) return;
    const gap = (u: UnitState): number => hypot(u.pos.x - hero.pos.x, u.pos.z - hero.pos.z);
    const near = this.hostilesNear(hero, hero.pos, 12)
      .sort((a, b) => gap(a) - gap(b) || a.id - b.id)
      .slice(0, [0, 2, 3, 4][rank]!);
    near.forEach((foe, i) => {
      this.after(0.08 * i, {
        kind: 'spike',
        heroId: hero.id,
        targetId: foe.id,
        amount: this.cardDamage(hero, 'sobrecarga', rank),
        type: DamageType.Arcane,
        sourceId: 'draft.rayo.sobrecarga',
        fxId: 'impact.rayoCae',
        fxScale: 1,
        element: 'rayo',
        stacks: 1,
      });
    });
  }

  private tickFlask(hero: HeroState, d: HeroDraft, step: number): void {
    const rank = rk(d, 'veneno.frasco');
    if (rank === 0 || !this.ready(d, 'veneno.frasco', step)) return;
    const foe = this.nearest(hero, 12);
    if (!foe) return;
    d.clocks['veneno.frasco'] = [0, 7, 6, 5][rank]!;
    const pos = { x: foe.pos.x, z: foe.pos.z };
    this.after(this.shoot('shot.frasco', hero.pos, pos, 15), { kind: 'puddle', heroId: hero.id, pos });
  }

  private tickDisc(hero: HeroState, d: HeroDraft, step: number): void {
    const rank = rk(d, 'disco');
    if (rank === 0 || !this.ready(d, 'disco', step)) return;
    const wide = d.evolved.has('eclipse');
    const reach = wide ? 14 : 10;
    const aim = this.nearest(hero, reach);
    if (!aim) return;
    const len = hypot(aim.pos.x - hero.pos.x, aim.pos.z - hero.pos.z);
    if (len < 0.01) return;
    d.clocks['disco'] = [0, 5, 4, 3][rank]!;
    const ux = (aim.pos.x - hero.pos.x) / len;
    const uz = (aim.pos.z - hero.pos.z) / len;
    for (const turn of wide ? [-0.4, 0, 0.4] : [0]) {
      const c = cos(turn);
      const s = sin(turn);
      this.discs.push({
        heroId: hero.id,
        pos: { x: hero.pos.x, z: hero.pos.z },
        dir: { x: ux * c - uz * s, z: ux * s + uz * c },
        left: reach,
        cut: [],
      });
    }
    this.fx('relic.disco', hero.pos, 1, undefined, hero.id);
  }

  private tickDiscs(step: number): void {
    const move = DISC_SPEED * step;
    for (let i = this.discs.length - 1; i >= 0; i--) {
      const disc = this.discs[i]!;
      const hero = this.ctx.match.heroes.get(disc.heroId);
      const d = this.state.get(disc.heroId);
      if (!hero || !d) {
        this.discs.splice(i, 1);
        continue;
      }
      if (disc.left > 0) {
        disc.pos.x += disc.dir.x * move;
        disc.pos.z += disc.dir.z * move;
        disc.left -= move;
        // La vuelta es otro viaje: puede volver a cortar a los mismos.
        if (disc.left <= 0) disc.cut = [];
      } else {
        const dx = hero.pos.x - disc.pos.x;
        const dz = hero.pos.z - disc.pos.z;
        const len = hypot(dx, dz);
        if (len <= move + 0.4) {
          this.discs.splice(i, 1);
          continue;
        }
        disc.pos.x += (dx / len) * move;
        disc.pos.z += (dz / len) * move;
      }
      this.fx('relic.disco.vuela', disc.pos, 1);
      for (const el of this.dyesOf(d, 'disco')) this.fx(`draft.blade.${el}`, disc.pos, 1);
      const amount = this.cardDamage(hero, 'disco', rk(d, 'disco'));
      for (const foe of this.hostilesNear(hero, disc.pos, 1.4)) {
        if (disc.cut.includes(foe.id)) continue;
        disc.cut.push(foe.id);
        this.combat.applyDamage({
          targetId: foe.id,
          sourceId: hero.id,
          amount,
          type: DamageType.Physical,
          abilityId: 'draft.disco',
        });
        this.relicElements(hero, d, foe.id, 'disco');
      }
    }
  }

  /**
   * Dónde hay más gente, `count` veces y sin repetir sitio.
   *
   * Cuadrático a propósito y acotado: son los de 12 m, una vez cada seis
   * segundos. Con ochenta cuerpos son seis mil cuentas.
   */
  private crowds(foes: UnitState[], radius: number, count: number): Vec2[] {
    const out: Vec2[] = [];
    let pool = foes;
    while (out.length < count && pool.length > 0) {
      let best = pool[0]!;
      let most = -1;
      for (const a of pool) {
        let n = 0;
        for (const b of foes) if (hypot(a.pos.x - b.pos.x, a.pos.z - b.pos.z) <= radius) n++;
        if (n > most) {
          most = n;
          best = a;
        }
      }
      const at = { x: best.pos.x, z: best.pos.z };
      out.push(at);
      pool = pool.filter((u) => hypot(u.pos.x - at.x, u.pos.z - at.z) > radius);
    }
    // Un solo corro para tres estrellas: caen alrededor de él, pero caen tres.
    const first = out[0];
    for (let i = out.length; first && i < count; i++) {
      const a = i * 2.4;
      out.push({ x: first.x + cos(a) * radius * 0.7, z: first.z + sin(a) * radius * 0.7 });
    }
    return out;
  }

  private tickStar(hero: HeroState, d: HeroDraft, step: number): void {
    const rank = rk(d, 'estrella');
    if (rank === 0 || !this.ready(d, 'estrella', step)) return;
    const foes = this.hostilesNear(hero, hero.pos, 12);
    if (foes.length === 0) return;
    d.clocks['estrella'] = [0, 9, 7.5, 6][rank]!;
    const drop = 26;
    this.crowds(foes, 3, d.evolved.has('lluviaEstrellas') ? 3 : 1).forEach((pos, i) => {
      const fall = 0.7 + i * 0.18;
      const sky = { x: pos.x - 5, z: pos.z - 9 };
      const travel = Math.sqrt(5 * 5 + 9 * 9 + drop * drop);
      this.ctx.services
        .tryGet(VfxKey)
        ?.projectile('shot.estrella', sky, pos, { speed: travel / fall, fromHeight: drop, toHeight: 0.5 });
      this.after(fall, {
        kind: 'blast',
        heroId: hero.id,
        pos,
        radius: 3,
        amount: this.cardDamage(hero, 'estrella', rank),
        type: DamageType.Holy,
        sourceId: 'draft.estrella',
        fxId: 'relic.estrella',
        relic: 'estrella',
        stun: 0.5,
      });
    });
  }

  private punch(hero: HeroState, targetId: EntityId): void {
    const target = this.ctx.match.units.get(targetId);
    const d = this.state.get(hero.id);
    if (!target || !d) return;
    const titan = d.evolved.has('titan');
    const amount = this.cardDamage(hero, 'puno', rk(d, 'puno')) * (titan ? 2 : 1);
    this.fx('relic.puno', target.pos, 3, undefined, hero.id);
    for (const el of this.dyesOf(d, 'puno')) this.fx(`toque.${el}`, target.pos, 1.4);
    for (const foe of this.hostilesNear(hero, target.pos, 3)) {
      this.combat.applyDamage({
        targetId: foe.id,
        sourceId: hero.id,
        amount,
        type: DamageType.Physical,
        abilityId: 'draft.puno',
      });
      this.relicElements(hero, d, foe.id, 'puno');
      if (titan) this.stun(foe, 1);
      this.shove(hero, foe);
    }
  }

  /**
   * Echa a un cuerpo por donde venía, andado y no colocado.
   *
   * Hacia su portal y no "lejos del héroe": quien pelea de espaldas a la
   * oleada estaría empujando a los monstruos contra su propio Núcleo.
   */
  private shove(hero: HeroState, unit: UnitState): void {
    const runtime = runtimeOf(unit.id);
    const back = runtime && runtime.laneIndex > 0 ? runtime.lane[runtime.laneIndex - 1] : undefined;
    let dx = back ? back.x - unit.pos.x : unit.pos.x - hero.pos.x;
    let dz = back ? back.z - unit.pos.z : unit.pos.z - hero.pos.z;
    let len = hypot(dx, dz);
    if (len < 1) {
      dx = unit.pos.x - hero.pos.x;
      dz = unit.pos.z - hero.pos.z;
      len = hypot(dx, dz);
    }
    if (len < 0.01) return;
    const untilTick = this.ctx.clock.tick + Math.round(SHOVE_SECONDS / SIM_STEP);
    // Lo último que le pasa manda: no se tira de un cuerpo en dos direcciones.
    this.hauls = this.hauls.filter((h) => h.unitId !== unit.id);
    this.shoves = this.shoves.filter((h) => h.unitId !== unit.id);
    this.shoves.push({ unitId: unit.id, dir: { x: dx / len, z: dz / len }, left: SHOVE_METRES, untilTick });
    this.stun(unit, SHOVE_SECONDS);
  }

  private tickShoves(tick: number): void {
    for (let i = this.shoves.length - 1; i >= 0; i--) {
      const s = this.shoves[i]!;
      const unit = this.ctx.match.units.get(s.unitId);
      const ticks = s.untilTick - tick;
      if (!unit || !unit.alive || ticks < 0 || s.left <= 0) {
        this.shoves.splice(i, 1);
        continue;
      }
      const move = s.left / (ticks + 1);
      const x = unit.pos.x + s.dir.x * move;
      const z = unit.pos.z + s.dir.z * move;
      // Un muro o el canto de una terraza lo paran donde está.
      if (
        this.terrain &&
        (!this.terrain.isWalkable(x, z) ||
          Math.abs(this.terrain.heightAt(x, z) - this.terrain.heightAt(unit.pos.x, unit.pos.z)) > move + 0.15)
      ) {
        this.shoves.splice(i, 1);
        continue;
      }
      unit.pos.x = x;
      unit.pos.z = z;
      unit.vel.x = 0;
      unit.vel.z = 0;
      s.left -= move;
    }
  }

  // ── Events ─────────────────────────────────────────────────────────────────

  private onDamage(e: {
    targetId: EntityId;
    sourceId: EntityId | null;
    amount: number;
    crit: boolean;
    abilityId: string | null;
    pos: Vec2;
  }): void {
    if (e.sourceId !== null) {
      const d = this.state.get(e.sourceId);
      const hero = this.ctx.match.heroes.get(e.sourceId);
      if (d && hero) this.onHeroDealt(hero, d, e);
    }
    // The Fuelle's elemental evolutions. A skeleton's hit is its raiser's hit
    // for elements and for nothing else: the damage, the gold and the lifesteal
    // all stay with the skeleton, which is what every other rule in this module
    // already assumes.
    if (e.sourceId !== null && !this.state.has(e.sourceId)) {
      const raisedBy = runtimeOf(e.sourceId)?.raisedBy;
      if (raisedBy !== undefined) {
        const owner = this.state.get(raisedBy);
        const raiser = this.ctx.match.heroes.get(raisedBy);
        if (owner && raiser) this.relicElements(raiser, owner, e.targetId, 'fuelle');
      }
    }

    // Peaje: the hero is the one being hit.
    const victim = this.state.get(e.targetId);

    // Moneda del barquero. Aquí y no en la muerte: combate avisa del golpe
    // ANTES de mirar si ha matado, así que devolver la vida en este punto es
    // no haber muerto, y no una resurrección.
    if (victim) {
      const coin = rk(victim, 'moneda');
      const hero = this.ctx.match.heroes.get(e.targetId);
      if (coin > 0 && hero && hero.alive && hero.health <= 0 && (victim.clocks['moneda'] ?? 0) <= 0) {
        hero.health = hero.stats.maxHealth * [0, 0.2, 0.35, 0.5][coin]!;
        victim.clocks['moneda'] = [0, 120, 100, 80][coin]!;
        this.queue.push({ kind: 'coin', heroId: hero.id });
      }
    }
    if (victim && e.sourceId !== null) {
      const rank = victim.ranks.get('peaje') ?? 0;
      if (rank > 0 && e.abilityId === null) {
        this.queue.push({
          kind: 'toll',
          heroId: e.targetId,
          targetId: e.sourceId,
          fraction: [0, 0.04, 0.065, 0.09][rank]!,
        });
      }
      this.checkBreath(e.targetId, victim);
    }
  }

  private onHeroDealt(
    hero: HeroState,
    d: HeroDraft,
    e: { targetId: EntityId; crit: boolean; amount: number; abilityId: string | null; pos: Vec2 },
  ): void {
    // The relics' own damage must never feed the relics, or the Yunque counts
    // its own rays as attacks and a bleed bleeds forever.
    const fromDraft = e.abilityId !== null && e.abilityId.startsWith('draft.');
    if (e.crit && e.abilityId === 'draft.sudario' && d.evolved.has('molino')) {
      this.queue.push({ kind: 'fling', heroId: hero.id, pos: { x: e.pos.x, z: e.pos.z } });
    }
    if (fromDraft) return;

    // Elements go on first, and on everything: auto-attacks AND abilities. A
    // card that only worked off right-clicks would be four cards for Talon.
    this.charge(hero, d, e.targetId);

    // Horno, Rompehielos and Castigo: one extra number on the body rather than
    // a multiplier inside the damage formula, for the reason `Segunda
    // intención` gives below -- combat would have to learn what a card is, and
    // a bonus the player can see land is a bonus the player believes in.
    //
    // All three are booked as `extra`, whose abilityId starts with `draft.`,
    // so the extra cannot pay itself: `fromDraft` above refuses it.
    let bonus = 0;
    const body = this.ctx.match.units.get(e.targetId);
    const onBody = this.charges.get(e.targetId);

    const kiln = rk(d, 'fuego.horno');
    if (kiln > 0 && onBody?.get('fuego')) bonus += [0, 0.06, 0.09, 0.12][kiln]!;

    const breaker = rk(d, 'hielo.rompehielos');
    if (breaker > 0 && onBody?.get('hielo')) bonus += [0, 0.1, 0.15, 0.2][breaker]!;

    const punish = rk(d, 'castigo');
    if (punish > 0 && body && body.health <= body.stats.maxHealth * 0.3) {
      bonus += [0, 0.12, 0.18, 0.25][punish]!;
    }

    // Avalancha. "Enemigos alcanzados" is not a thing the damage event knows,
    // so it is read as the pack around the body: the only hits that find five
    // neighbours are the ones that landed on a crowd, which is what the card
    // is paying for. Abilities only -- an auto-attack reaches one body however
    // many are standing beside it.
    const slide = rk(d, 'avalancha');
    if (slide > 0 && e.abilityId !== null && body) {
      const packed = Math.min(5, this.hostilesNear(hero, body.pos, 3).length);
      if (packed > 0) bonus += [0, 0.04, 0.06, 0.08][slide]! * packed;
    }

    if (bonus > 0) {
      this.queue.push({
        kind: 'extra',
        heroId: hero.id,
        targetId: e.targetId,
        amount: e.amount * bonus,
        type: DamageType.Pure,
        sourceId: 'draft.bonus',
      });
    }

    const bleed = d.ranks.get('heridaAbierta') ?? 0;
    if (bleed > 0 && e.crit) {
      this.queue.push({
        kind: 'bleed',
        heroId: hero.id,
        targetId: e.targetId,
        amount: (e.amount * [0, 0.3, 0.45, 0.6][bleed]!) / 3,
        left: 3,
      });
    }

    if (e.abilityId !== null) return;

    // Segunda intención. A follow-up instance rather than a multiplier inside
    // the damage formula: combat would have to learn what a card is, and the
    // player gets a second number on the body, which is how a bonus reads.
    const opening = d.ranks.get('segundaIntencion') ?? 0;
    if (opening > 0 && !d.opened.has(e.targetId)) {
      const victim = this.ctx.match.units.get(e.targetId);
      // "Intact" has to be measured BEFORE this hit landed, so the hit itself
      // is added back on: a creep is at full health until something touches it,
      // and the thing that touched it was this.
      if (victim && victim.health + e.amount >= victim.stats.maxHealth * 0.995) {
        d.opened.add(e.targetId);
        // Bounded. Ids only grow, and a long match would otherwise remember
        // every creep it ever met.
        if (d.opened.size > 512) d.opened.clear();
        this.queue.push({
          kind: 'opening',
          heroId: hero.id,
          targetId: e.targetId,
          amount: e.amount * [0, 0.1, 0.2, 0.3][opening]!,
        });
      }
    }

    const anvil = d.ranks.get('yunque') ?? 0;
    if (anvil > 0 && !d.evolved.has('tormenta')) {
      d.anvilHits++;
      const every = [0, 5, 4, 3][anvil]!;
      if (d.anvilHits >= every) {
        d.anvilHits = 0;
        this.queue.push({ kind: 'anvil', heroId: hero.id, targetId: e.targetId });
      }
    }

    const fist = rk(d, 'puno');
    if (fist > 0) {
      d.punchHits++;
      if (d.punchHits >= [0, 7, 6, 5][fist]!) {
        d.punchHits = 0;
        this.queue.push({ kind: 'punch', heroId: hero.id, targetId: e.targetId });
      }
    }

    const twin = rk(d, 'golpeDoble');
    if (twin > 0) {
      // Un dado propio por golpe, como el del Espejo: el mismo en todas las
      // máquinas aunque dos héroes peguen en el mismo tic.
      const rng = createRng(
        hashString(`twin:${this.ctx.match.seed}:${hero.id}:${e.targetId}:${this.ctx.clock.tick}`),
      );
      if (rng.bool([0, 0.08, 0.12, 0.16][twin]!)) {
        this.after(0.1, { kind: 'twin', heroId: hero.id, targetId: e.targetId, amount: e.amount });
      }
    }
  }

  /** Resuello. Checked on damage, which is the only way health goes down. */
  private checkBreath(heroId: EntityId, d: HeroDraft): void {
    const rank = d.ranks.get('resuello') ?? 0;
    if (rank === 0) return;
    const hero = this.ctx.match.heroes.get(heroId);
    if (!hero || !hero.alive) return;
    if (this.ctx.clock.tick < d.breathAt) return;
    if (hero.health > hero.stats.maxHealth * 0.3) return;

    d.breathAt = this.ctx.clock.tick + Math.round([0, 25, 20, 16][rank]! / SIM_STEP);
    this.combat.applyHeal(heroId, heroId, hero.stats.maxHealth * [0, 0.075, 0.11, 0.15][rank]!);
    this.fx('aura.guard', hero.pos, 2.4);
    this.ctx.bus.emit('ui:notify', { text: 'Resuello', severity: 'reward', heroId });
  }

  private onDeath(e: { id: EntityId; killerId: EntityId | null; pos: Vec2 }): void {
    const dead = this.ctx.match.units.get(e.id);

    // What the body was carrying, read BEFORE it is cleared: Hoguera and
    // Esporas are both "al morir ardiendo / envenenado", so the charge that
    // triggers them is the one that is about to stop existing.
    const carried = this.charges.get(e.id);
    if (carried) {
      const fire = carried.get('fuego');
      if (fire) this.spreadOnDeath(e.pos, fire, 'fuego');
      const rot = carried.get('veneno');
      if (rot) this.spreadOnDeath(e.pos, rot, 'veneno');
    }

    this.clearCharges(e.id);
    const downed = this.ctx.match.heroes.get(e.id);
    if (downed) {
      const fallen = runtimeOf(e.id);
      if (fallen) fallen.ward = undefined;
      // Un monstruo se va con lo que llevara encima. Un héroe vuelve: sin
      // esto resucitaba clavado por el hielo del rival, y para siempre, porque
      // la carga que lo tenía que soltar ya no existe.
      this.writeFrost(downed, null);
      this.writeRot(downed, null);
    }

    // Osario: a skeleton of the player's that dies takes the ring with it.
    const raisedBy = runtimeOf(e.id)?.raisedBy;
    if (raisedBy !== undefined) {
      const owner = this.state.get(raisedBy);
      if (owner?.evolved.has('osario')) {
        const hero = this.ctx.match.heroes.get(raisedBy);
        if (hero) {
          this.queue.push({
            kind: 'mourn',
            heroId: raisedBy,
            pos: { x: e.pos.x, z: e.pos.z },
            fraction: 0.18,
            radius: 3.4,
          });
        }
      }
    }

    for (const [heroId, d] of this.state) {
      const hero = this.ctx.match.heroes.get(heroId);
      if (!hero || !hero.alive) continue;
      if (dead && !isHostileTo(hero, dead)) continue;
      // Luto y la Cosecha cuentan toda baja del héroe y de sus criaturas, esté
      // donde esté. Antes sólo a doce y a seis metros de él, y las cartas no lo
      // decían: a quien pega de cerca le daba igual, y a Talon, que mata a
      // diecisiete, le apagaba las dos. Lo que mata OTRO héroe sólo cuenta si
      // cae al lado, que es para lo que estaba el límite.
      const near = hypot(e.pos.x - hero.pos.x, e.pos.z - hero.pos.z);
      const ours = e.killerId !== null && (e.killerId === heroId || !this.ctx.match.heroes.has(e.killerId));

      const mourn = d.ranks.get('luto') ?? 0;
      if (mourn > 0 && dead && (ours || near <= MOURN_WINDOW)) {
        this.queue.push({
          kind: 'mourn',
          heroId,
          pos: { x: e.pos.x, z: e.pos.z },
          amount: dead.stats.maxHealth * [0, 0.05, 0.1, 0.15][mourn]!,
          radius: [0, 3, 3.6, 4.2][mourn]!,
        });
      }

      // Inercia. Two seconds of speed off a kill, and it is the killer's kill:
      // `luto` and `cosecha` above pay anybody standing close enough, which is
      // right for them and wrong for this.
      const push = d.ranks.get('inercia') ?? 0;
      if (push > 0 && e.killerId === heroId) {
        this.writeTimed(
          hero,
          { stat: 'moveSpeed', op: 'pct', value: [0, 0.15, 0.22, 0.3][push]!, sourceId: 'draft.inercia' },
          2,
        );
      }

      const frenzy = rk(d, 'frenesi');
      if (frenzy > 0 && e.killerId === heroId) {
        const tick = this.ctx.clock.tick;
        d.frenzy = Math.min(FRENZY_MOST, (tick < d.frenzyUntil ? d.frenzy : 0) + 1);
        d.frenzyUntil = tick + Math.round(FRENZY_SECONDS / SIM_STEP);
        this.writeTimed(
          hero,
          {
            stat: 'attackSpeed',
            op: 'pct',
            value: [0, 0.03, 0.04, 0.05][frenzy]! * d.frenzy,
            sourceId: 'draft.frenesi',
          },
          FRENZY_SECONDS,
        );
      }

      const harvest = d.ranks.get('cosecha') ?? 0;
      if (harvest > 0 && (ours || near <= HARVEST_WINDOW)) {
        const per = [0, 0.01, 0.015, 0.02][harvest]!;
        const cap = [0, 0.25, 0.4, 0.6][harvest]! * (d.evolved.has('siega') ? 2 : 1);
        const was = d.harvest;
        d.harvest = Math.min(cap, d.harvest + per);
        if (d.harvest !== was) this.writeHarvest(hero, d);
        // The Cosecha's elemental evolutions: the body that fell leaves its
        // element on whatever was standing next to it.
        if (d.evolved.size > 0) {
          for (const foe of this.hostilesNear(hero, e.pos, 4)) {
            this.relicElements(hero, d, foe.id, 'cosecha');
          }
        }
        if (d.evolved.has('siega') && dead) {
          this.queue.push({
            kind: 'mourn',
            heroId,
            pos: { x: e.pos.x, z: e.pos.z },
            amount: dead.stats.maxHealth * 0.14,
            radius: 2.8,
          });
        }
      }
    }
  }

  /**
   * Hoguera and Esporas: what a body passes on when it dies carrying it.
   *
   * One function for both because they are the same shape -- a radius, a
   * share of the stacks, and a number of bodies -- and the two differences are
   * exactly what the cards say: fire spreads to everything in reach with half
   * the stacks, poison counts its victims and Plaga raises the share.
   */
  private spreadOnDeath(pos: Vec2, charge: Charge, element: Element): void {
    const d = this.state.get(charge.heroId);
    if (!d) return;
    const hero = this.ctx.match.heroes.get(charge.heroId);
    if (!hero) return;

    if (element === 'fuego') {
      const rank = rk(d, 'fuego.hoguera');
      if (rank === 0) return;
      const stacks = Math.max(1, Math.floor(charge.stacks / 2));
      this.queue.push({
        kind: 'ignite',
        heroId: hero.id,
        pos: { x: pos.x, z: pos.z },
        radius: [0, 3, 4, 5][rank]!,
        element: 'fuego',
        power: charge.power,
        stacks,
        except: null,
        // No count on the fire: the card says "los enemigos a N m", and the
        // radius is what the rank buys.
        limit: 99,
      });
      return;
    }

    const rank = rk(d, 'veneno.esporas');
    if (rank === 0) return;
    const plague = rk(d, 'veneno.plaga');
    const share = plague > 0 ? [0, 0.6, 0.8, 1][plague]! : 0.5;
    this.queue.push({
      kind: 'ignite',
      heroId: hero.id,
      pos: { x: pos.x, z: pos.z },
      radius: 4,
      element: 'veneno',
      power: charge.power,
      stacks: Math.max(1, Math.round(charge.stacks * share)),
      except: null,
      limit: rank + 1,
      gangrene: charge.gangrene === true,
    });
  }

  /** Espejo roto. The copy is a request back to the ability module. */
  private onCast(e: { id: EntityId; abilityId: string }): void {
    const d = this.state.get(e.id);
    if (!d) return;
    const caster = this.ctx.match.heroes.get(e.id);
    if (caster) this.overload(caster, d);
    const rank = d.ranks.get('espejo') ?? 0;
    if (rank === 0) return;
    // Index is parsed from the id, which is `hero.q`-shaped by construction.
    const letter = e.abilityId.slice(-1);
    const index = 'qwer'.indexOf(letter);
    if (index < 0) return;

    const sala = d.evolved.has('salaEspejos');
    const chance = sala ? 0.45 : [0, 0.25, 0.35, 0.45][rank]!;
    const scale = sala ? 1 : 0.5;
    // A stream per cast rather than `ctx.rng`: the mirror must roll the same
    // on every machine even if two heroes cast on the same tick.
    const rng = createRng(hashString(`mirror:${this.ctx.match.seed}:${e.id}:${this.ctx.clock.tick}`));
    if (!rng.bool(chance)) return;
    this.queue.push({ kind: 'echo', heroId: e.id, index, scale });
    if (sala && rng.bool(0.15)) this.queue.push({ kind: 'echo', heroId: e.id, index, scale });
  }

  // ── Plumbing ───────────────────────────────────────────────────────────────

  /**
   * Cosecha's stacks, as one rewritten modifier.
   *
   * Pushing a new modifier per kill would leave a hero at wave 20 carrying
   * three hundred of them, every one of which `recomputeStats` walks on every
   * recompute. One modifier, rewritten, costs the same at the first kill and
   * at the thousandth.
   */
  private writeHarvest(hero: HeroState, d: HeroDraft): void {
    hero.modifiers = hero.modifiers.filter((m) => m.sourceId !== 'draft.cosecha');
    if (d.harvest > 0) {
      hero.modifiers.push({ stat: 'attackDamage', op: 'pct', value: d.harvest, sourceId: 'draft.cosecha' });
      hero.modifiers.push({ stat: 'spellPower', op: 'pct', value: d.harvest, sourceId: 'draft.cosecha' });
    }
    this.refresh(hero);
  }

  /** Recomputes and tops the pools up by what the maxima grew, like the shop. */
  private refresh(hero: HeroState): void {
    const health = hero.stats.maxHealth;
    const mana = hero.stats.maxMana;
    this.combat.recomputeStats(hero);
    hero.health = Math.min(hero.stats.maxHealth, hero.health + Math.max(0, hero.stats.maxHealth - health));
    hero.mana = Math.min(hero.stats.maxMana, hero.mana + Math.max(0, hero.stats.maxMana - mana));
  }

  private hostilesNear(hero: UnitState, pos: Vec2, radius: number): UnitState[] {
    return this.combat.queryUnits(pos, radius, (u) => u.alive && isHostileTo(hero, u));
  }

  /**
   * `followId` anchors the ground shapes to a unit; see `vfx:request`.
   *
   * `ownerId` says whose relic fired this, which only matters for the ones
   * whose spec carries a camera shake -- `impact.nova`, which the Yunque drops
   * on every fifth attack, is the one the owner noticed rattling the whole
   * team's screens.
   */
  private fx(id: string, pos: Vec2, scale = 1, followId?: EntityId, ownerId?: EntityId): void {
    this.ctx.bus.emit('vfx:request', {
      vfxId: id,
      pos: { x: pos.x, z: pos.z },
      scale,
      followId,
      ownerId,
    });
  }

  /**
   * Ojo del vado. Paid here rather than by teaching the economy about cards.
   *
   * `unit:bounty` already carries the gold and everyone it went to, so the
   * supplement is a listener and not a multiplier threaded through a module
   * that has no other reason to know this file exists.
   *
   * Lo que no llega a una moneda se guarda para la baja siguiente. Los
   * monstruos pagan pocas monedas, y redondeando en cada baja la carta pagaba de
   * más con unos y nada con otros: a 3 de oro, su 15 % no pagaba nunca.
   */
  private onBounty(e: { gold: number; heroIds: EntityId[]; pos: Vec2 }): void {
    for (const heroId of e.heroIds) {
      const d = this.state.get(heroId);
      const rank = d?.ranks.get('ojoVado') ?? 0;
      if (!d || rank === 0) continue;
      const hero = this.ctx.match.heroes.get(heroId);
      if (!hero) continue;
      d.coins += e.gold * 0.05 * rank;
      const extra = Math.floor(d.coins);
      if (extra <= 0) continue;
      d.coins -= extra;
      hero.gold += extra;
      this.ctx.bus.emit('economy:gold', {
        heroId,
        delta: extra,
        total: hero.gold,
        reason: 'draft.ojoVado',
      });
    }
  }

  // ── Snapshots ──────────────────────────────────────────────────────────────

  saveState(): unknown {
    return {
      state: [...this.state].map(([id, d]) => [
        id,
        {
          ...d,
          ranks: [...d.ranks],
          evolved: [...d.evolved],
          bladeHits: [...d.bladeHits],
          opened: [...d.opened],
          risen: [...d.risen],
          clocks: { ...d.clocks },
        },
      ]),
      queue: this.queue,
      servedWaves: [...this.servedWaves],
      bellClears: this.bellClears,
      later: this.later,
      timed: this.timed,
      embers: this.embers,
      hauls: this.hauls,
      discs: this.discs,
      shoves: this.shoves,
      charges: this.charges,
      reactionAt: this.reactionAt,
      vaporUntil: this.vaporUntil,
      elementTimer: this.elementTimer,
      auraWritten: this.auraWritten,
      seenReactions: this.seenReactions,
    };
  }

  loadState(raw: unknown): void {
    const s = raw as {
      state: [EntityId, Record<string, unknown>][];
      queue: Deferred[];
      servedWaves: number[];
      bellClears: number[];
      later?: DraftModule['later'];
      timed?: DraftModule['timed'];
      embers?: DraftModule['embers'];
      hauls?: DraftModule['hauls'];
      discs?: DraftModule['discs'];
      shoves?: DraftModule['shoves'];
      charges?: DraftModule['charges'];
      reactionAt?: DraftModule['reactionAt'];
      vaporUntil?: DraftModule['vaporUntil'];
      elementTimer?: number;
      auraWritten?: boolean;
      seenReactions?: DraftModule['seenReactions'];
    };
    this.state.clear();
    for (const [id, d] of s.state) {
      this.state.set(id, {
        ...emptyDraft(),
        ...(d as unknown as HeroDraft),
        ranks: new Map(d.ranks as [string, number][]),
        evolved: new Set(d.evolved as string[]),
        bladeHits: new Map(d.bladeHits as [EntityId, number][]),
        opened: new Set(d.opened as EntityId[]),
        risen: [...(d.risen as EntityId[])],
      });
    }
    this.queue = [...s.queue];
    this.servedWaves = new Set(s.servedWaves);
    this.bellClears = [...s.bellClears];
    this.later = [...(s.later ?? [])];
    this.timed = [...(s.timed ?? [])];
    this.embers = [...(s.embers ?? [])];
    this.hauls = [...(s.hauls ?? [])];
    this.discs = [...(s.discs ?? [])];
    this.shoves = [...(s.shoves ?? [])];
    this.charges = s.charges ?? new Map();
    this.reactionAt = s.reactionAt ?? new Map();
    this.vaporUntil = s.vaporUntil ?? new Map();
    this.elementTimer = s.elementTimer ?? 0;
    this.auraWritten = s.auraWritten ?? false;
    this.seenReactions = s.seenReactions ?? new Set();
  }

  dispose(): void {
    this.state.clear();
    this.queue = [];
    this.servedWaves.clear();
    this.bellClears = [];
    this.later = [];
    this.timed = [];
    this.embers = [];
    this.hauls = [];
    this.discs = [];
    this.shoves = [];
    this.charges.clear();
    this.reactionAt.clear();
    this.vaporUntil.clear();
  }
}
