/**
 * Wave composition and scheduling. Owner: GAMEPLAY.
 *
 * Waves are generated from a seed and a budget rather than hand-authored, so the
 * 60-wave curve (GDD §7) is a formula that can be tuned and replayed rather than
 * sixty tables to maintain. Same seed and same wave number always produce the
 * same roster — that is what makes a QA repro possible.
 *
 * Difficulty rises on several axes at once, as the GDD requires: budget (count),
 * a stat multiplier, composition drift toward harder archetypes, and periodic
 * elite and boss waves.
 */

import type { GameContext, GameModule, TeamId, UnitState, Vec2 } from '@/core/contracts';
import {
  CombatKey,
  TerrainKey,
  UnitKey,
  WaveKey,
  type TerrainService,
  type UnitService,
  type WaveService,
} from '@/core/services';
import { createRng } from '@/core/rng';
import { ENEMIES, FINAL_WAVE_FROM } from './defs';
import { eliteShareFor, GENERAL_RANK, runtimeOf, type UnitModule, worldHeld } from './units';
import { cos, pow, sin } from '@/core/detmath';

export const WAVES_TOTAL = 60;
/**
 * Seconds of preparation before the first wave and between waves.
 *
 * Kept as the floor of the scale below, because that is what it is: the gap a
 * full team of three gets, where three heroes clear a lane fast enough that a
 * longer pause is dead time.
 */
export const INTERMISSION = 30;

/**
 * How long the gap is, by how many defenders share a site.
 *
 * It scales because clearing speed does. Alone against the machine, or in a
 * 1v1, one hero has to walk the whole lane, go back to the fountain and return,
 * and 20 seconds did not cover it -- the pressure stopped coming from the wave
 * and started coming from the travel. Two heroes halve that problem and three
 * remove it, so the gap shrinks to match rather than handing a bigger team a
 * free rest their extra hands have already earned.
 *
 * This is also what makes Parar el Tiempo a choice rather than a necessity: it
 * buys a breather on top of a gap that is already enough to survive on.
 */
export function intermissionFor(teamSize: number): number {
  if (teamSize >= 3) return 30;
  if (teamSize === 2) return 45;
  return 60;
}

/**
 * Muerte subita: the last third of the run stops being a rhythm.
 *
 * The owner asked for this after a wave-59 Talon run he described as
 * "insultantemente facil". The diagnosis was not the wave table -- it was the
 * gap between waves. Sixty seconds of intermission times twenty late waves is
 * twenty minutes of shopping, and the shop is where the run is actually won:
 * `Tratado de destreza` is flat-priced and additive, so every book bought in
 * that dead time is permanent attack speed that the wave curve never gets to
 * answer.
 *
 * Two dials, both his:
 *
 *  - From wave 40, the gap loses five seconds per wave. Solo that is 60 s at
 *    wave 40, 35 s at 45, and the floor at 50.
 *  - From wave 50, every wave adds ten per cent to the creeps' move speed,
 *    additively, so wave 60 walks at 2.1x. A wave that arrives faster is a
 *    wave with less time to be killed on the way in, which is the one number
 *    section 15 measured as deciding the match.
 *
 * ## The floor, stated rather than hidden
 *
 * Five seconds a wave reaches zero on wave 52, and a gap of zero is not a
 * harder game -- it is a game with no shop, no draft to read and no walk back
 * from the fountain. The floor is ten seconds and it is a real floor: waves 50
 * to 60 all get the same ten. That is a number the player can see on the
 * countdown, so it is not a hidden cap in the sense the owner ruled against;
 * nothing printed anywhere claims it keeps falling.
 */
export const SUDDEN_FROM_WAVE = 40;
export const SUDDEN_GAP_STEP = 5;
export const SUDDEN_GAP_FLOOR = 10;
export const HASTE_FROM_WAVE = 50;
export const HASTE_PER_WAVE = 0.1;

/** The gap before `wave`, once muerte subita has started eating into it. */
export function gapBefore(wave: number, teamSize: number): number {
  const base = intermissionFor(teamSize);
  if (wave <= SUDDEN_FROM_WAVE) return base;
  const cut = (wave - SUDDEN_FROM_WAVE) * SUDDEN_GAP_STEP;
  return Math.max(SUDDEN_GAP_FLOOR, base - cut);
}

/** How much move speed the creeps of `wave` have been handed, as a fraction. */
export function hasteFor(wave: number): number {
  if (wave < HASTE_FROM_WAVE) return 0;
  return (wave - HASTE_FROM_WAVE + 1) * HASTE_PER_WAVE;
}
const BOSS_EVERY = 10;

export interface WavePlan {
  wave: number;
  entries: { defKey: string; count: number }[];
  difficulty: number;
  isBoss: boolean;
  /** Boss waves only: multiplies how many minions each boss raises, and its cap. */
  bossSummons?: number;
  /** Past the last authored wave, with the overtime multipliers. Versus only. */
  sudden: boolean;
  /** Muerte subita's move-speed gift to the creeps, as a fraction. See `hasteFor`. */
  haste: number;
  /** Seconds between individual spawns. */
  interval: number;
}

/**
 * Prorroga, from wave 61 on. Versus only.
 *
 * Sixty waves survived by both teams is a draw, and a draw is not a result.
 * Regla del dueño: cada oleada es el doble de dura que la anterior hasta que uno
 * de los dos pierda. Lo que se dobla es la vida y el daño (la 61 ×2, la 62 ×4,
 * la 63 ×8...), y todas corren y pegan el doble de rápido. La velocidad no se
 * dobla otra vez en cada una: a la cuarta cruzarían la avenida de un salto.
 *
 * It used to be called muerte subita, here and in the banner. The name now
 * belongs to the wave-40 phase above, which is the one a solo player actually
 * reaches -- a solo run ends in victory on wave 60 and never sees this.
 */
export const SUDDEN_SPEED = 1;

/** Por cuánto se multiplican la vida y el daño de una oleada de prórroga. */
export function overtimeFactor(wave: number): number {
  return wave <= WAVES_TOTAL ? 1 : pow(2, wave - WAVES_TOTAL);
}

/**
 * Budget curve.
 *
 * The first pass opened with 37 points — three creeps — which read as a test
 * wave rather than a wave. This starts at ~80 (eight creeps split across two
 * portals) and uses a sub-quadratic exponent so the count keeps climbing without
 * running past the 300-unit performance budget at wave 60:
 *
 *   wave  1 →   82 pts ≈   8 creeps
 *   wave 10 →  300 pts ≈  30
 *   wave 30 →  889 pts ≈  89
 *   wave 60 → 1953 pts ≈ 195
 */
function budgetFor(wave: number): number {
  // Raised again on the owner's call after a measured wave-59 run in which
  // nothing touched the hero: more bodies, scaled with the wave so the opening
  // is untouched and the late game is not.
  //
  // The old ceiling argument ("the frame dies at fifty creatures") was settled
  // elsewhere -- `transparencyAware` tripled the frame rate and the measured
  // ceiling is now about seventy-one on screen at once. This curve reaches
  // roughly 125 creeps at wave 30 and 290 at wave 60, which is a LOT more than
  // seventy-one; what keeps the field under control is that they arrive strung
  // out over the wave's interval and die on the way, not all at once. If the
  // frame starts to suffer, the dial to turn is this one and `interval`, in
  // that order.
  //
  // Y el doble desde la oleada 50, por lo mismo que todo lo demás del tramo
  // final. Se multiplica el PRESUPUESTO, no una cuenta de cuerpos, así que la
  // mezcla de la oleada no cambia: lo que eran doce cleavers y tres bastiones
  // son veinticuatro y seis, no una oleada distinta. Esto sí carga el campo
  // (la 50 pasa de unos 210 cuerpos a unos 420), y por eso el intervalo de
  // salida se acorta a la mitad más abajo: salen el doble en el mismo tiempo,
  // no una oleada que tarda el doble en entrar.
  const budget = 60 + wave * 25 + pow(wave, 1.95);
  return wave >= FINAL_WAVE_FROM ? budget * 2 : budget;
}

/**
 * Stat multiplier. Doubles roughly every eighteen waves.
 *
 * Back to 1.04, which is where it was before 2026-10-08. The note that raised
 * it is kept below because it is still true about the hero it was written
 * for, and that hero no longer exists:
 *
 *   "Steepened from 1.04. With attack speed and reach now buyable every level,
 *   wave 39 went from the owner's hard ceiling to a stroll: the hero's power
 *   curve had gained an axis and the wave's had not."
 *
 * The owner has since cut the draft between a half and a sixth -- crit, crit
 * damage, the opener, the mourning shock, every point of lifesteal and every
 * point of healing. Measured over six seeds afterwards, no hero reached wave
 * 50 and none of the four won a single run. This increase was paid for by
 * power that is no longer bought, so it is given back.
 *
 * Why THIS knob and not the cards, which is the part worth remembering: the
 * base of an exponent is almost free early and decisive late. At wave 10 the
 * difference between 1.055 and 1.04 is 12 %, at wave 30 it is 31 % and at wave
 * 60 it is 55 %. The early game is the part that was never the complaint, and
 * this is the only lever that leaves it alone.
 */
function difficultyFor(wave: number): number {
  return pow(1.051, wave) + wave * 0.02;
}

/**
 * The boss fight at each tenth wave: how many, how hard, and how fast they
 * raise their dead.
 *
 * Authored as a table rather than a formula because it is a sequence of set
 * pieces, and the owner wrote it as one. A single dragon that dies in twelve
 * seconds without the player spending an ability is not a boss; by wave 60 the
 * answer should be four of them, six times as strong, each coming down its own
 * lane so the player cannot hold one choke and win.
 *
 * `power` multiplies the wave's own difficulty, so it stacks on top of the
 * natural curve rather than replacing it.
 */
const BOSS_ESCALATION: { count: number; power: number; summons: number }[] = [
  { count: 1, power: 2, summons: 4 }, // wave 10
  { count: 1, power: 4, summons: 4 }, // wave 20
  { count: 2, power: 4, summons: 8 }, // wave 30
  { count: 2, power: 8, summons: 8 }, // wave 40
  { count: 4, power: 8, summons: 16 }, // wave 50
  { count: 4, power: 12, summons: 24 }, // wave 60
];

/**
 * How many minions a boss may hold on the field at once, whatever its scale
 * says.
 *
 * The scale multiplies both how many it raises per cast and its own cap, and
 * at the top of the ladder that is twenty-four times a cap of nine: two hundred
 * and sixteen skeletons, per dragon, with four dragons. That is not a harder
 * fight, it is the frame dying -- and it works directly against wanting more
 * creeps on the field at all. The scale still makes them arrive far faster and
 * replace their dead instantly, which is the part that is felt.
 */
export const SUMMON_CAP = 24;

export function bossPlanFor(wave: number): { count: number; power: number; summons: number } {
  const step = BOSS_ESCALATION[Math.floor(wave / BOSS_EVERY) - 1];
  return step ?? BOSS_ESCALATION[BOSS_ESCALATION.length - 1]!;
}

/**
 * How much bigger a wave gets per extra defender on a site.
 *
 * Not linear: two heroes on one Core are worth more than twice one hero —
 * they cover each other, share a fountain and stack their slows — so a 2v2
 * whose waves were merely doubled would be easier than the 1v1.
 */
const PER_EXTRA_DEFENDER = 0.55;

export function planWave(wave: number, seed: number, teamSize = 1): WavePlan {
  const rng = createRng(seed ^ (wave * 0x9e3779b9));
  const sudden = wave > WAVES_TOTAL;
  // LITE BUILD: no bosses. `boss.marrowTitan` has no art in this build, and a
  // boss wave is the one wave guaranteed to put it on screen. The whole boss
  // path below is left intact — flipping this back to the real test restores
  // it, and `bossPlanFor` and the escalation table are untouched.
  const BOSSES_ENABLED = false;
  const isBoss = BOSSES_ENABLED && !sudden && wave % BOSS_EVERY === 0;
  const difficulty = difficultyFor(wave) * overtimeFactor(wave);

  if (isBoss) {
    const boss = bossPlanFor(wave);
    return {
      wave,
      // The table's count, times one per defender: three heroes make short work
      // of a single dragon, and the table is written for a lone defender.
      entries: [{ defKey: 'marrowTitan', count: boss.count * Math.max(1, teamSize) }],
      // Relative to the FIRST dragon, not compounded onto the wave curve.
      // Compounding read as obedient and was not: at wave 60 it gave a dragon
      // with 690,000 health, eighty times the opening one, where the table asks
      // for six. The boss ladder is its own curve and replaces the wave's.
      difficulty: difficultyFor(BOSS_EVERY) * 0.85 * boss.power,
      bossSummons: boss.summons,
      isBoss: true,
      sudden: false,
      haste: hasteFor(wave),
      interval: 0.6,
    };
  }

  // Archetype availability widens with the wave, so early waves stay simple.
  //
  // Trait creeps are introduced one at a time and late, each with several waves
  // of quiet after it: they change what the player has to *do*, and stacking
  // two new answers in one wave reads as unfairness rather than as escalation.
  // `skeleton` is absent on purpose — it is a summon, not a wave entry, and its
  // zero cost would let the composer buy an unbounded number of them.
  //
  // `wraith` used to sit at 25, parked there because it had no art. It is
  // gone from defs.ts entirely now; when a winged model turns up it comes back
  // here at 10, which is where it was designed to arrive.
  //
  // The pool is everything that has a model, which since the paid packs
  // arrived is nine of the eleven creeps in `defs.ts`.
  //
  // One creature per wave for the first seven, then a gap, then the three
  // heavy ones. The spacing is the point: a creep that changes what the player
  // has to DO -- armour, magic resistance, evasion, a stun, a summoner --
  // needs the waves after it to practise against, and two of them arriving
  // together reads as the difficulty jumping rather than widening.
  //
  // Out, and why:
  //  - `hexwright` has no model. It is the only def in `defs.ts` that does
  //    not, and the one line that puts it back is here.
  //  - `prowler` carries `traits.invisible`. It HAS art now (the skeleton
  //    rogue), but an enemy you cannot see is not something to hand a player
  //    while the rest of the cast is still being judged on how it looks.
  //  - `skeleton` is a summon, not a wave entry, and its zero cost would let
  //    the composer buy an unbounded number of them.
  const pool: string[] = ['cleaver'];
  if (wave >= 2) pool.push('duskrunner');
  if (wave >= 3) pool.push('spinebolt');
  if (wave >= 4) pool.push('bramble');
  if (wave >= 5) pool.push('corvus');
  if (wave >= 7) pool.push('automaton');
  if (wave >= 9) pool.push('ossuary');
  if (wave >= 11) pool.push('breaker');
  if (wave >= 13) pool.push('bastion');
  if (wave >= 15) pool.push('necromancer');

  let budget = budgetFor(wave) * (1 + PER_EXTRA_DEFENDER * (Math.max(1, teamSize) - 1));
  const counts = new Map<string, number>();
  // Guarantee at least one of two distinct types once the pool allows it, so a
  // wave never degenerates into a single-archetype blob.
  const guaranteed = Math.min(2, pool.length);
  for (let i = 0; i < guaranteed; i++) {
    const key = pool[i]!;
    counts.set(key, 1);
    budget -= ENEMIES[key]!.cost;
  }

  let guard = 400;
  while (budget > 0 && guard-- > 0) {
    const key = rng.pick(pool);
    const cost = ENEMIES[key]!.cost;
    if (cost > budget) break;
    counts.set(key, (counts.get(key) ?? 0) + 1);
    budget -= cost;
  }

  return {
    wave,
    entries: [...counts.entries()].map(([defKey, count]) => ({ defKey, count })),
    difficulty,
    isBoss: false,
    sudden,
    haste: hasteFor(wave),
    // Later waves arrive faster, floored so they never become a single burst.
    // The floor is 0.5 s rather than 0.28: with two portals firing at once, a
    // shorter gap put the whole wave on the road simultaneously and it reached
    // the Core as one unbroken column with no time to intercept.
    // En el tramo final salen el doble de cuerpos, así que el hueco entre uno
    // y otro se parte por la mitad: si no, una oleada de 420 tardaría el doble
    // en entrar y se solaparía con la siguiente. El suelo baja a 0,25 s por el
    // mismo motivo. El párrafo de arriba avisa de que un hueco corto mete la
    // oleada en una sola columna; aquí eso es deliberado y es el tramo final.
    interval: Math.max(0.5, 1.6 - wave * 0.012) / (wave >= FINAL_WAVE_FROM ? 2 : 1),
  };
}

/**
 * Cuántos Generales trae una oleada: uno en la 50 y uno más por oleada.
 *
 * Exportada porque la cuenta sale en la pantalla de información de la oleada y
 * porque es lo que mide la prueba: una cuenta escrita dos veces es una cuenta
 * que acabará diciendo cosas distintas en el juego y en la interfaz.
 */
export function generalsFor(wave: number): number {
  return wave < FINAL_WAVE_FROM ? 0 : wave - FINAL_WAVE_FROM + 1;
}

interface PendingSpawn {
  defKey: string;
  siteTeam: TeamId;
  /** Which fork of the lane this one walks. */
  route: number;
  /** 0 ordinary, 1 elite, 2 super-elite. See ELITE_RANKS in units.ts. */
  elite: number;
  atTime: number;
  /** Scatter around the portal, already mirrored for the site's half. */
  jx: number;
  jz: number;
}

export class WaveModule implements GameModule {
  readonly id = 'waves';
  readonly order = 500;

  private ctx!: GameContext;
  private units!: UnitService;
  private terrain!: TerrainService;
  private unitModule!: UnitModule;
  private queue: PendingSpawn[] = [];
  private plan: WavePlan | null = null;
  private timer = INTERMISSION;
  private running = false;
  /** Spawn points per site, set by the match module. */
  spawnPoints: Record<number, Vec2> = { 0: { x: 0, z: 0 }, 1: { x: 0, z: 0 } };
  /** Teams that still have a live site; waves only spawn for these. */
  activeTeams: TeamId[] = [0];
  /** How many lane forks each site has; set by the match module. */
  laneCount = 1;
  /** Defenders per site. Waves grow with it, so 2v2 and 3v3 are not easier. */
  private teamSizeValue = 1;

  /**
   * Defenders per site. Setting it also retimes the gap that is currently
   * running: the match sets this during setup, while the first intermission is
   * already counting down from the constant.
   */
  get teamSize(): number {
    return this.teamSizeValue;
  }

  set teamSize(n: number) {
    const was = this.teamSizeValue;
    this.teamSizeValue = n;
    if (!this.running && was !== n) this.timer = intermissionFor(n);
  }
  /**
   * Called once the last authored wave is over: in solo, when its last creep is
   * gone; with a rival, when the intermission after it runs out.
   */
  onAllWavesSurvived: (() => void) | null = null;
  /**
   * Si detrás de la última oleada no viene nada. Lo pone la partida: es así en
   * solitario, y con un rival no, porque ahí empieza la prórroga.
   */
  endsWithLastWave = false;
  /** Overtime: waves keep coming, faster and harder, until a Core falls. */
  private suddenDeath = false;
  /** Teams that have already emptied their side of the current wave. */
  private cleared = new Set<number>();

  init(ctx: GameContext): void {
    this.ctx = ctx;
    this.units = ctx.services.get(UnitKey);
    this.terrain = ctx.services.get(TerrainKey);

    const self = this;
    const service: WaveService = {
      get current() {
        return ctx.match.wave;
      },
      startWave: (n) => this.startWave(n),
      forceNext: () => {
        this.timer = 0;
      },
      remainingEnemies: () => self.remaining(),
      injectSpawn: (team, enemyId, count) => {
        for (let i = 0; i < count; i++) {
          this.queue.push({
            defKey: enemyId,
            siteTeam: team,
            route: i % this.laneCount,
            elite: 0,
            atTime: ctx.clock.time,
            jx: 0,
            jz: 0,
          });
        }
      },
      applyModifier: () => {},
    };
    ctx.services.register(WaveKey, service);
  }

  saveState(): unknown {
    return {
      queue: this.queue,
      plan: this.plan,
      timer: this.timer,
      running: this.running,
      activeTeams: this.activeTeams,
      suddenDeath: this.suddenDeath,
      cleared: this.cleared,
    };
  }

  loadState(state: unknown): void {
    const s = state as {
      queue: PendingSpawn[];
      plan: WavePlan | null;
      timer: number;
      running: boolean;
      activeTeams: TeamId[];
      suddenDeath: boolean;
      cleared: Set<number>;
    };
    this.queue = s.queue;
    this.plan = s.plan;
    this.timer = s.timer;
    this.running = s.running;
    this.activeTeams = s.activeTeams;
    this.suddenDeath = s.suddenDeath;
    this.cleared = s.cleared;
  }

  bind(unitModule: UnitModule): void {
    this.unitModule = unitModule;
  }

  /** Seconds until the next wave, or -1 while a wave is in progress. */
  get countdown(): number {
    return this.running ? -1 : Math.max(0, this.timer);
  }

  /**
   * Whether this team may ask for the next wave now.
   *
   * Three conditions, and the third is the one that matters: the intermission
   * begins when the wave has finished ARRIVING, not when it has been killed,
   * so a player can be thirty seconds into the countdown with eleven creeps
   * still walking at the Core. Offering to summon the next wave on top of
   * those would be offering to lose. Wave zero is exempt because there is
   * nothing to have cleared before the first one.
   */
  canSkip(team: TeamId): boolean {
    if (this.running || this.timer <= 0) return false;
    return this.ctx.match.wave === 0 || this.cleared.has(team);
  }

  /**
   * Brings the countdown to zero.
   *
   * Nothing else: the next `fixedUpdate` sees a timer at zero and runs the
   * ordinary end-of-intermission path -- announce the wave, let the draft stop
   * the world to deal its cards, start the wave when the player lets go. That
   * is why this sets a number rather than calling `startWave`, which would
   * skip the draft entirely.
   */
  skipIntermission(): void {
    if (this.running) return;
    this.timer = 0;
  }

  /**
   * Los que faltan por morir para ganar, o -1 si no toca contarlos.
   *
   * Sólo en la última oleada de una partida en solitario y cuando ya han salido
   * todos: es lo único que separa al jugador de la victoria, así que se dice.
   */
  get leftToWin(): number {
    if (!this.running || !this.endsWithLastWave || this.queue.length > 0) return -1;
    return this.ctx.match.wave >= WAVES_TOTAL ? this.remaining() : -1;
  }

  private remaining(): number {
    let n = 0;
    for (const unit of this.units.all()) {
      if (unit.alive && unit.faction === 2 /* Faction.Hostile */) n++;
    }
    return n + this.queue.length;
  }

  /**
   * Muerte subita's second dial: ten per cent of move speed per wave from 50.
   *
   * Only move speed. Not damage, not attack speed, not health -- a creep that
   * arrives sooner is already harder to kill on the way in, and section 15
   * measured that the match is decided by how long a wave takes to clear
   * against how long it takes to walk. This shortens the walk and leaves every
   * other number alone, so the pressure is legible: they are faster, full
   * stop.
   *
   * `op: 'pct'` is additive here as everywhere else in this project, so wave 60
   * walks at 2.1x and not at 1.1^11.
   */
  private makeHasted(unit: UnitState, haste: number): void {
    unit.modifiers.push({ stat: 'moveSpeed', op: 'pct', value: haste, sourceId: 'wave.haste' });
    this.ctx.services.get(CombatKey).recomputeStats(unit);
  }

  /** Overtime creeps: twice the pace. Health and damage double in `overtimeFactor`. */
  private makeSudden(unit: UnitState): void {
    unit.modifiers.push(
      { stat: 'moveSpeed', op: 'pct', value: SUDDEN_SPEED, sourceId: 'wave.sudden' },
      { stat: 'attackSpeed', op: 'pct', value: SUDDEN_SPEED, sourceId: 'wave.sudden' },
    );
    this.ctx.services.get(CombatKey).recomputeStats(unit);
  }

  startWave(wave: number): void {
    const plan = planWave(wave, this.ctx.match.seed, this.teamSizeValue);
    this.plan = plan;
    this.running = true;
    this.cleared.clear();
    this.ctx.match.wave = wave;
    // Overtime reads as a boss fight to everything downstream: the same drums,
    // the same red banner, the same weight.
    this.ctx.match.phase = plan.isBoss || plan.sudden ? 'boss' : 'wave';

    const now = this.ctx.clock.time;
    // One sequence, dealt identically to every team: same creeps, same order,
    // same routes, same timing, mirrored scatter. Building a list per team and
    // shuffling them together gave each side its wave in a different order and
    // at half the rate — a fairness bug the moment two players share a match.
    // Promotion is decided ONCE, on the shared sequence, before it is mirrored
    // to the two sites. Rolling it per site would hand one player a wave with
    // three super-elites and the other the same wave with none, which is the
    // same fairness bug the shared sequence exists to prevent.
    const share = eliteShareFor(wave);
    const sequence: {
      defKey: string;
      route: number;
      elite: number;
      jx: number;
      jz: number;
      /** Part of this wave's pack of Generals, which comes out all at once. */
      general: boolean;
    }[] = [];
    let route = 0;
    for (const entry of plan.entries) {
      for (let i = 0; i < entry.count; i++) {
        // Cycle the routes so both portals fire together and both branches
        // around the base get used. Bosses cycle too, now that a late wave
        // sends four of them: holding one choke should not answer the whole
        // fight. A single boss still lands on route 0, which is what the old
        // special case was really protecting.
        // Super-elite is drawn first and takes precedence, so raising the
        // elite share can never squeeze the rarer rank out of a wave.
        const roll = this.ctx.rng.next();
        const elite = roll < share.superElite ? 2 : roll < share.superElite + share.elite ? 1 : 0;
        sequence.push({
          defKey: entry.defKey,
          route: route % this.laneCount,
          elite,
          jx: 0,
          jz: 0,
          general: false,
        });
        route++;
      }
    }
    // Interleave so a wave arrives mixed rather than in archetype blocks.
    this.ctx.rng.shuffle(sequence);

    // ── Los Generales ─────────────────────────────────────────
    //
    // Uno en la oleada 50, dos en la 51, tres en la 52, y así. No es una
    // proporción como la del élite y el super élite: es una cuenta exacta, y
    // se asciende DESPUÉS de barajar, para que la baraja no decida quién es
    // General.
    //
    // **Salen TODOS A LA VEZ, en cabeza de la oleada.** Antes se repartían a
    // lo largo de la lista para que llegaran espaciados; el dueño jugó hasta
    // la oleada 58 el 12 de diciembre de 2026 y pidió lo contrario: un
    // General solo es un monstruo grande, y nueve Generales entrando juntos
    // son un acontecimiento. Espaciados, la oleada no se distingue de la
    // anterior; juntos, hay que pararlo todo y mirar.
    //
    // Que vayan en cabeza no retrasa el resto de la oleada: el reloj de abajo
    // sólo avanza con los monstruos normales, así que la columna entra al
    // mismo ritmo de siempre con los Generales al frente.
    //
    // Asciende a lo que ya había en esa posición, con su modelo y su
    // conducta, igual que hace el élite: un General es un monstruo de la
    // oleada hecho enorme, no una criatura nueva. Y asciende aunque ya fuera
    // super élite, porque el rango sustituye al anterior, no se suma.
    const generals = Math.min(generalsFor(wave), sequence.length);
    for (let n = 0; n < generals; n++) {
      const g = sequence[n]!;
      g.elite = GENERAL_RANK;
      g.general = true;
      // Repartidos entre las dos puertas, no todos por la misma: media docena
      // de Generales por un solo paso es un tapón, no una entrada.
      g.route = n % this.laneCount;
    }

    for (const s of sequence) {
      // Scatter so a column does not emerge from one pixel.
      s.jx = this.ctx.rng.range(-3, 3);
      s.jz = this.ctx.rng.range(-3, 3);
    }
    // Los Generales, en corro y por puerta, en vez de al azar.
    //
    // Miden casi dos metros y medio de radio y nacen todos en el mismo
    // instante. Al azar dentro del mismo cuadrado de tres metros salen unos
    // DENTRO de otros: medido el 12 de diciembre de 2026, los nueve de la
    // oleada 58 nacían a 1,8 m unos de otros cuando necesitan 4,9 para no
    // tocarse. Se veía un montón de gigantes empujándose, no una entrada.
    //
    // Hay DOS puertas y cuatro carriles (los carriles 0 y 2 bajan por una, el
    // 1 y el 3 por la otra), así que el corro se calcula por puerta: el radio
    // es el que hace falta para que dos vecinos del mismo corro se libren, y
    // no más, porque cuanto más lejos del centro de la puerta, más riesgo de
    // caer en una pared. `tools/generales-check.mjs` mide las dos cosas: la
    // separación y que ninguno nazca donde no se puede estar.
    {
      const porPuerta = new Map<number, typeof sequence>();
      for (const s of sequence) {
        if (!s.general) continue;
        const puerta = s.route % 2;
        const lista = porPuerta.get(puerta);
        if (lista) lista.push(s);
        else porPuerta.set(puerta, [s]);
      }
      for (const corro of porPuerta.values()) {
        const n = corro.length;
        // Dos vecinos del corro quedan a `HUECO` de centro a centro. El radio
        // que eso pide sale de la cuerda de un polígono regular de n lados:
        // r = hueco / (2 sen(pi/n)). Con uno solo no hay vecino y se queda en
        // el centro.
        const HUECO = 5.4;
        const radio = n < 2 ? 0 : Math.min(7, HUECO / (2 * sin(Math.PI / n)));
        for (let k = 0; k < n; k++) {
          const ang = (k / n) * Math.PI * 2;
          corro[k]!.jx = cos(ang) * radio;
          corro[k]!.jz = sin(ang) * radio;
        }
      }
    }
    const spawns: PendingSpawn[] = [];
    // El reloj de la oleada. Avanza un hueco por monstruo normal y NO avanza
    // con los Generales: así el paquete entero sale en el mismo instante y la
    // columna de detrás entra al ritmo de siempre, con los Generales al
    // frente. Antes era `i * plan.interval`, con lo que cada General
    // retrasaba medio segundo a todos los que venían detrás.
    let at = 0;
    sequence.forEach((s) => {
      const atTime = now + at;
      if (!s.general) at += plan.interval;
      for (const team of this.activeTeams) {
        spawns.push({
          defKey: s.defKey,
          siteTeam: team,
          route: s.route,
          elite: s.elite,
          atTime,
          // The map is mirrored across x = 0, so mirroring the scatter keeps the
          // two sites' creeps in exactly corresponding places.
          jx: team === 1 ? -s.jx : s.jx,
          jz: s.jz,
        });
      }
    });
    this.queue = spawns;

    this.ctx.bus.emit('wave:announce', {
      wave,
      modifiers: [],
      isBoss: plan.isBoss,
      sudden: plan.sudden,
    });
    // A concealed creep cannot be auto-acquired and is not drawn until it
    // strikes, so a player who is not told it is coming learns about it by
    // losing health from nothing. Announcing the wave is the only warning the
    // mechanic allows without undoing itself.
    const hidden = plan.entries.some((e) => ENEMIES[e.defKey]?.traits?.invisible);

    // The two thresholds get a banner of their own, once each, before the
    // wave's own line. A phase the player is not told about is a phase that
    // reads as the game cheating.
    if (wave === SUDDEN_FROM_WAVE) {
      this.ctx.bus.emit('ui:notify', {
        text: 'MUERTE SÚBITA — a partir de ahora el descanso entre oleadas se acorta 5 s cada vez',
        severity: 'danger',
      });
      this.ctx.bus.emit('camera:shake', { intensity: 0.8, duration: 0.8 });
    } else if (wave === FINAL_WAVE_FROM) {
      // El aviso del tramo final, que es el mismo momento en que empezaba a
      // correr `HASTE_FROM_WAVE` --- los dos números son 50 y significan cosas
      // distintas, así que los dos avisos se dicen en una sola línea. Dos
      // banderas rojas a la vez en la misma oleada, una de ellas llamándolo
      // "muerte súbita" cuando la muerte súbita de verdad empieza en la 61, es
      // la forma de que el jugador no lea ninguna de las dos.
      this.ctx.bus.emit('ui:notify', {
        text: 'SE ACERCA EL FINAL — el doble de monstruos, de vida y de velocidad, a mitad de oro cada uno, y llegan los Generales',
        severity: 'danger',
      });
      this.ctx.bus.emit('camera:shake', { intensity: 1, duration: 1.1 });
    }

    this.ctx.bus.emit('ui:notify', {
      text: plan.sudden
        ? wave === WAVES_TOTAL + 1
          ? 'PRÓRROGA — el doble de vida, de daño y de velocidad'
          : `PRÓRROGA ${wave - WAVES_TOTAL} — el doble de dura que la anterior: ×${overtimeFactor(wave)} de vida y daño`
        : plan.isBoss
          ? `Oleada ${wave} — JEFE`
          : hidden
            ? `Oleada ${wave} — enemigos ocultos`
            : // El tramo final tiene nombre propio. Antes esta línea decía
              // "muerte súbita" desde la oleada 50, y la muerte súbita de
              // verdad --- las oleadas que no paran --- empieza en la 61: el
              // jugador leía dos veces el mismo aviso para dos cosas que no
              // son la misma, y la segunda no se distinguía de la primera.
              wave >= FINAL_WAVE_FROM
              ? `Oleada ${wave} — tramo final · ${generalsFor(wave)} general${generalsFor(wave) === 1 ? '' : 'es'} · +${Math.round(plan.haste * 100)} % velocidad`
              : wave > SUDDEN_FROM_WAVE
                ? `Oleada ${wave} — muerte súbita`
                : `Oleada ${wave}`,
      severity: plan.isBoss || plan.sudden || hidden || wave > SUDDEN_FROM_WAVE ? 'danger' : 'warn',
    });
  }

  fixedUpdate(step: number, ctx: GameContext): void {
    if (ctx.match.phase === 'victory' || ctx.match.phase === 'defeat') return;
    // The draft's hold stops the creeps through `isFrozen`, but this timer is
    // this module's own number and nothing else was going to stop it. Without
    // the line, reading three cards costs the player their intermission.
    if (worldHeld(ctx.clock.tick)) return;

    this.reportClears(ctx);

    if (!this.running) {
      this.timer -= step;
      if (this.timer <= 0) {
        const next = ctx.match.wave + 1;
        if (next > WAVES_TOTAL && !this.suddenDeath) {
          // What follows the last authored wave is the match module's
          // knowledge, not this one's. It answers by calling
          // `beginSuddenDeath`, or by ending the match.
          this.onAllWavesSurvived?.();
          if (!this.suddenDeath) return;
        }
        // Last call before the wave exists.
        //
        // The draft lives here rather than on `wave:clear` because a clear is
        // per team: in a 1v1 one side can be standing in an empty lane while
        // the other is still fighting, and a draft fired there would stop one
        // player's world over the other player's wave. The countdown is the
        // one number both sides share, so zero is the same tick everywhere.
        //
        // The hold is re-read rather than asked for: this module does not know
        // what a draft is, only that somebody may have stopped the world while
        // it was announcing. Whoever did gets the wave held until they let go,
        // and the timer stays at zero, so the wave starts the instant they do.
        ctx.bus.emit('wave:imminent', { wave: next });
        if (worldHeld(ctx.clock.tick)) return;
        this.startWave(next);
      }
      return;
    }

    const now = ctx.clock.time;
    while (this.queue.length > 0 && this.queue[0]!.atTime <= now) {
      const spawn = this.queue.shift()!;
      // Each route starts at its own portal, so the spawn point comes from the
      // route itself rather than one point shared by the whole site.
      const path = this.terrain.lanePath(spawn.siteTeam, spawn.route);
      const point = path[0] ?? this.spawnPoints[spawn.siteTeam] ?? { x: 0, z: 0 };
      const jitter = { x: point.x + spawn.jx, z: point.z + spawn.jz };
      const unit = this.unitModule.spawnEnemy(
        spawn.defKey,
        jitter,
        spawn.siteTeam,
        this.plan!.difficulty,
        spawn.route,
        spawn.elite,
      );
      if (this.plan!.sudden) this.makeSudden(unit);
      if (this.plan!.haste > 0) this.makeHasted(unit, this.plan!.haste);
      // Written onto the runtime rather than passed through `spawnEnemy`,
      // because the trait it scales does not exist yet: a dragon raises nothing
      // until its health drops it into the second phase, and the phase replaces
      // its traits wholesale. A number on the runtime survives that.
      const scale = this.plan!.bossSummons;
      if (scale && scale > 1) {
        const rt = runtimeOf(unit.id);
        if (rt) rt.summonScale = scale;
      }
    }

    // The clock starts the moment the wave has finished *arriving*, not when
    // it has been killed. Waves that outlast their welcome pile up on the team
    // that could not clear them — which is the pressure the mode is built on.
    if (this.queue.length === 0) {
      // La última de una partida en solitario no da paso a otra, así que no hay
      // cuenta atrás que valga: se queda en curso hasta que no quede ninguno en
      // pie. Antes corrían los diez segundos de siempre y se ganaba con la
      // avenida llena.
      if (this.endsWithLastWave && ctx.match.wave >= WAVES_TOTAL) {
        if (this.activeTeams.every((team) => this.cleared.has(team))) this.onAllWavesSurvived?.();
        return;
      }
      this.running = false;
      // `gapBefore`, not `intermissionFor`: from wave 40 the gap is what muerte
      // subita eats. The wave that is about to be prepared for is the NEXT one,
      // which is why the +1 is here and not inside the function.
      this.timer = gapBefore(ctx.match.wave + 1, this.teamSize);
      ctx.match.phase = 'intermission';
    }
  }

  /**
   * Tells a team it has cleared its side. Per team, because with the waves on a
   * clock the two sites are rarely empty at the same moment — and a team that
   * cleared its wave has earned the chime whatever the rival is doing.
   */
  private reportClears(ctx: GameContext): void {
    // Before the first wave there is nothing to have cleared.
    if (ctx.match.wave === 0) return;
    if (this.cleared.size === this.activeTeams.length) return;
    const alive = new Map<number, number>();
    for (const unit of this.units.all()) {
      if (!unit.alive || unit.faction !== 2 /* Faction.Hostile */) continue;
      const team = runtimeOf(unit.id)?.siteTeam;
      if (team !== undefined) alive.set(team, (alive.get(team) ?? 0) + 1);
    }
    for (const team of this.activeTeams) {
      if (this.cleared.has(team)) continue;
      if ((alive.get(team) ?? 0) > 0) continue;
      if (this.queue.some((s) => s.siteTeam === team)) continue;
      this.cleared.add(team);
      ctx.bus.emit('wave:clear', { wave: ctx.match.wave, duration: 0, team });
      ctx.bus.emit('ui:notify', { text: `Oleada ${ctx.match.wave} superada`, severity: 'reward', team });
    }
  }

  /** Switches the wave table into overtime; the next wave is the first of it. */
  beginSuddenDeath(): void {
    this.suddenDeath = true;
  }
}
