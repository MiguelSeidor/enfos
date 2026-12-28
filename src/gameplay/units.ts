/**
 * Unit lifecycle. Owner: GAMEPLAY.
 *
 * Owns the authoritative unit table and is the only place units are created or
 * destroyed. Everything else mutates units it was handed; nothing else may add
 * to or remove from `match.units`, because the view layer mirrors this table and
 * would leak meshes if spawning happened in two places.
 *
 * Ids are monotonic and never reused within a match, so a stale reference can be
 * detected rather than silently resolving to a different unit.
 */

import type {
  GameContext,
  GameModule,
  EntityId,
  HeroState,
  UnitState,
  Vec2,
  TeamId,
  VisualDescriptor,
} from '@/core/contracts';
import { Faction, UnitKind } from '@/core/contracts';
import { UnitKey, UnitViewKey, TerrainKey, type UnitService, type TerrainService } from '@/core/services';
import { getCharacter } from '@/units/catalog';
import {
  BOSSES,
  ENEMIES,
  ENEMY_SPEED_SCALE,
  FINAL_WAVE_FROM,
  FINAL_WAVE_MULT,
  HEROES,
  type EnemyDef,
  type EnemyTraits,
  type BossPhaseDef,
} from './defs';
import { levelScale } from '@/core/mathx';
import { ELITE_STATUS } from './sabotage';

/** Extra runtime state gameplay needs that is not part of the shared contract. */
export interface UnitRuntime {
  /**
   * The team whose site this unit belongs to: for a creep, the half it marches
   * on and whose Core it leaks into; for a hero, its own team.
   */
  siteTeam: TeamId;
  /** Index of the next lane waypoint this unit is walking toward. */
  laneIndex: number;
  lane: Vec2[];
  behavior: string;
  bounty: { gold: number; xp: number };
  ranged: boolean;
  /** Wave this unit belongs to, for cleanup and scoring. */
  wave: number;
  /** Seconds since spawn; used to stagger AI work across ticks. */
  age: number;
  scale: number;
  /** Elite rank: 0 ordinary, 1 elite, 2 super-elite. */
  elite?: number;
  /**
   * El elemento que lleva encima y hasta qué tic. Lo escribe el draft y sólo lo
   * lee la vista, para teñir el cuerpo: ninguna regla depende de esto.
   */
  look?: { element: 'fuego' | 'hielo' | 'rayo' | 'veneno'; until: number };
  /**
   * Coraza: puntos de daño que se comen antes que la vida. La pone el draft
   * (Coraza de hielo, Óbolo eterno) y la gasta combate en `applyDamage`.
   */
  ward?: { left: number; max: number };
  /** Tic hasta el que está helado del todo. También es sólo para la vista. */
  frozenUntil?: number;
  /** Optional abilities from the def. Absent for plain creeps and heroes. */
  traits?: EnemyTraits;
  /** Countdown to the next summon, seconds. Only used when `traits.summons`. */
  summonTimer?: number;
  /** Ids this unit has summoned and that may still be alive. */
  summoned?: EntityId[];
  /**
   * Multiplies how many minions this unit raises at once, and its cap.
   *
   * Set on bosses by the wave module. It is not part of the trait because the
   * trait arrives from a boss phase and is replaced whole each time the fight
   * escalates; a scale that lived there would be overwritten at 70 % health.
   */
  summonScale?: number;
  /**
   * Seconds of visibility remaining after striking. Only used when
   * `traits.invisible`; at or below zero the unit is unseen.
   */
  revealFor?: number;
  /**
   * A conjured creep's deadline, in simulation ticks.
   *
   * A deadline rather than a countdown, for the reason the frozen and
   * true-sight maps give: it needs no upkeep, survives a save and restore
   * unchanged, and cannot drift.
   */
  expiresAtTick?: number;
  /** When it was conjured. With `expiresAtTick`, this makes a fraction. */
  summonedAtTick?: number;
  /**
   * Conjured on its summoner's own ground, so it fights the wave instead of
   * joining it. The faction carries the actual allegiance; this says the unit
   * is a summon and holds the ground it was put on rather than marching.
   */
  allied?: boolean;
  /** Where a player has sent this summon, if anywhere. Cleared on arrival. */
  orderPos?: { x: number; z: number };
  /**
   * Told to stand still: it fights whatever comes into reach and chases
   * nothing. Dropped by any order that asks it to go somewhere.
   */
  holding?: boolean;
  /**
   * Told to walk somewhere and not to pick fights on the way.
   *
   * Set by a plain move, cleared by attack-move and by an attack order. With
   * no order at all a conjured ally is NOT passive: one summoned to hold a
   * gate has to fight whatever reaches it, which is what it was bought for.
   */
  passive?: boolean;
  /**
   * Seconds this unit has been trying to walk and failing.
   *
   * The map is terraced and `canStand` refuses any step that climbs too fast,
   * so a creep that ends up on the wrong side of a lip has no legal step in
   * any direction and stands there for the rest of the match. Summons are the
   * ones it happens to, because they are the only creeps placed by another
   * creep's position rather than by the lane. See `watchStuck` in
   * `movement.ts`.
   */
  stuckFor?: number;
  /**
   * Ruta de rescate, cuando la hay.
   *
   * La pone `watchStuck` con el A* de `pathfinding.ts` para sacar a un cuerpo
   * de donde se haya quedado encajado, y se recorre andando. Sustituye al
   * teletransporte que había antes, que movía al monstruo a su punto de
   * carril y con eso le dejaba saltarse al jugador: ver la nota larga en
   * `watchStuck`.
   */
  detour?: Vec2[];
  /**
   * Alguien a quien ve pero al que no puede ir andando, porque hay un escalón en
   * medio. Mientras lo haya, como si no estuviera. Ver `watchStuck`.
   */
  ignore?: EntityId;
  /** Sale trepando de un hoyo sin salida: hasta el primer punto del rodeo. */
  climb?: boolean;
  /** Simulation tick at which a stun ends, or 0 when not stunned. */
  stunnedUntilTick?: number;
  /** A quién le han obligado a perseguir, y hasta qué tic. Ver `taunt` en abilities.ts. */
  taunt?: { by: EntityId; until: number };
  /**
   * Boss phases still ahead, and how many have been entered.
   *
   * Held on the runtime rather than looked up from the def each tick so the
   * transition check is a number compare, and so a boss that has already
   * entered a phase can never re-enter it after a heal.
   */
  bossPhases?: BossPhaseDef[];
  bossPhaseIndex?: number;
  /**
   * Tick at which the Campanario's armour hole closes again.
   *
   * On the runtime and not in the ability module's timed list because a relic
   * is not an ability: reaching into that module's private state to borrow its
   * expiry would couple the draft to the inside of a file it has no business
   * in. A deadline here is plain data, saved with the rest.
   */
  bellUntilTick?: number;
  /** The hero whose Fuelle de animas raised this skeleton, if one did. */
  raisedBy?: EntityId;
}

const runtimes = new Map<EntityId, UnitRuntime>();

/**
 * Is this unit currently unseen?
 *
 * True only for creeps carrying the `invisible` trait whose reveal window has
 * run out. Everything else is always visible, so the common case is one map
 * lookup and a couple of undefined checks.
 */
export function isConcealed(id: EntityId, observerTeam?: number, tick = 0): boolean {
  const runtime = runtimes.get(id);
  if (!runtime?.traits?.invisible || (runtime.revealFor ?? 0) > 0) return false;
  // Concealment is a fact about the unit; seeing through it is a fact about who
  // is looking, so the observer has to be part of the question.
  return !hasTrueSight(observerTeam, tick);
}

/**
 * How much of a conjured creep's minute is left, from 1 down to 0.
 *
 * Null for everything that was not conjured, which is almost everything: the
 * HUD asks once per selected unit and the common answer is "not one of those".
 */
export function summonLifeLeft(id: EntityId, tick: number): number | null {
  const runtime = runtimes.get(id);
  if (runtime?.expiresAtTick === undefined || runtime.summonedAtTick === undefined) return null;
  const span = runtime.expiresAtTick - runtime.summonedAtTick;
  if (span <= 0) return 0;
  return Math.max(0, Math.min(1, (runtime.expiresAtTick - tick) / span));
}

/**
 * Per-site effects a player invocation can switch on. Owner: `invocations.ts`,
 * which is the only thing that writes them.
 *
 * They live here rather than in that module because movement, combat and target
 * acquisition all have to read them and all three already import this file.
 * Putting them the other way round makes a cycle, because `invocations.ts`
 * needs `runtimeOf` to know which site a creep belongs to.
 *
 * Both are deadlines in simulation ticks, not countdowns: a deadline needs no
 * upkeep, survives a save and restore unchanged, and cannot drift.
 */
// Keyed by number, not by `TeamId`: a creep carries team -1 and a lookup with
// it has to be legal and simply miss, rather than need a cast at every call.
const frozenUntil = new Map<number, number>();
const sightUntil = new Map<number, number>();

export function siteFrozenUntil(): Map<number, number> {
  return frozenUntil;
}

export function trueSightUntil(): Map<number, number> {
  return sightUntil;
}

/**
 * Ticks until which the WHOLE world stands still, heroes included.
 *
 * This is the draft's hold, and it is not the engine's pause. Pausing the
 * engine stops `fixedUpdate`, which would stop the very tick that has to run
 * the player's pick -- the game would deadlock on its own menu. So the hold
 * lives in the simulation instead: every client computes it from state every
 * client has, the command that lifts it travels the normal road, and online
 * nobody's machine is secretly running while another's is not.
 *
 * Re-asserted every tick while a draft is open and never cleared explicitly,
 * so a module that stops asking is released two ticks later. A hold cannot
 * outlive the thing that wanted it.
 */
let heldUntil = 0;

export function holdWorld(untilTick: number): void {
  heldUntil = Math.max(heldUntil, untilTick);
}

export function worldHeld(tick: number): boolean {
  return heldUntil > tick;
}

export function freezeSite(team: number, untilTick: number): void {
  frozenUntil.set(team, Math.max(frozenUntil.get(team) ?? 0, untilTick));
}

export function grantTrueSight(team: number, untilTick: number): void {
  sightUntil.set(team, Math.max(sightUntil.get(team) ?? 0, untilTick));
}

/**
 * Is this creep held still by a freeze on the site it is attacking?
 *
 * Keyed on the site the creep marches against, not on its own team: creeps are
 * hostile to everyone and carry team -1, so the thing that makes a freeze
 * one-sided in a 1v1 is which lane the creep belongs to.
 */
export function isFrozen(id: EntityId, tick: number): boolean {
  // The draft's hold comes first and spares nobody: a hero who kept walking
  // while the cards were on screen would arrive somewhere he never chose.
  if (heldUntil > tick) return true;
  const runtime = runtimes.get(id);
  if (!runtime) return false;
  // Heroes carry a `siteTeam` too -- it is which site they defend -- so a
  // freeze keyed on the site alone stopped the hero who paid for it dead. The
  // power buys time to act, so the one unit that must keep acting is excluded.
  if (runtime.behavior === 'hero') return false;
  return (frozenUntil.get(runtime.siteTeam) ?? 0) > tick;
}

export function hasTrueSight(team: number | undefined, tick: number): boolean {
  if (team === undefined) return false;
  return (sightUntil.get(team) ?? 0) > tick;
}

/**
 * Where along the lane a unit spawned at `pos` should pick the route up.
 *
 * Everything used to start at waypoint 0, which is right for a creep walking
 * out of its portal and wrong for anything born anywhere else. A boss raises
 * its minions where it stands, often most of the way down the lane, and they
 * were handed waypoint 0 -- so they turned round and walked back to the start,
 * straight into the wave coming the other way, which is what jammed them.
 *
 * The rule is the nearest waypoint, then one past it, because the nearest one
 * is usually just behind a unit standing on the path and walking backwards to
 * touch it is the whole bug.
 */
function laneIndexNear(lane: Vec2[], pos: Vec2): number {
  if (lane.length === 0) return 0;
  let best = 0;
  let bestD = Infinity;
  for (let i = 0; i < lane.length; i++) {
    const p = lane[i]!;
    const d = (p.x - pos.x) * (p.x - pos.x) + (p.z - pos.z) * (p.z - pos.z);
    if (d < bestD) {
      bestD = d;
      best = i;
    }
  }
  // Within a waypoint's own radius, that waypoint counts as reached.
  const reached = bestD < 2.4 * 2.4;
  return Math.min(lane.length - 1, reached ? best + 1 : best);
}

export function runtimeOf(id: EntityId): UnitRuntime | undefined {
  return runtimes.get(id);
}

/**
 * Extra health every creep gets, on top of the wave's difficulty.
 *
 * It ramps, and the first version did not. A flat doubling was applied from
 * wave one and turned the opening from too soft into a wall: the owner went
 * from clearing the game without blinking to not being able to kill the first
 * creeps. The complaint was never that early waves were trivial, it was that
 * creeps melted once the hero had bought attack speed -- which happens later,
 * because the points have to be earned first.
 *
 * So the ramp follows the hero's own curve rather than leading it: nothing at
 * wave one, half by wave ten, full from twenty on.
 */
function toughnessFor(wave: number): number {
  // Three numbers have lived in this ceiling: 2, then 3.5, now 2.5.
  //
  // It went to 3.5 because a hero who got ahead by wave ten took wave 60
  // without being touched -- creeps stopped getting proportionally tougher
  // while his purchases did not stop. That reading was correct and it is no
  // longer the hero in the game: the owner has cut the draft between a half
  // and a sixth, and over six seeds afterwards nobody reached wave 50.
  //
  // The ramp then went from /19 to /26, and the ceiling did NOT move again:
  // it is still 2.5, just reached on wave 40 instead of wave 29.
  //
  // The ramp was protected for a long time on the grounds that "the early
  // game has never been the complaint". That is still true and this does not
  // touch it: wave 5 moves from 1.21 to 1.15, which is five per cent. What it
  // does touch is waves 16 to 29, and the leak log is unambiguous that this is
  // where the match is decided. Of Talon's six seeds, the four that get
  // through the window stop struggling on waves 29 to 34 and then snowball;
  // the two that die, die on 16 and 21. Of Bulwark's, the same window.
  //
  // So the window is both the steepest part of the ramp AND the first waves
  // with elites in them -- toughness is still climbing at 1.79 by wave 16
  // while the promoted share is climbing from nothing. The two curves were
  // never measured together. At /26 wave 20 comes down 13 % and wave 29 16 %,
  // and nothing about the opening or the ending changes.
  return 1 + Math.min(1.5, Math.max(0, (wave - 1) / 26));
}

/**
 * Elite ranks: the same creature, the same asset, bigger.
 *
 * The owner's reading after reaching wave 59 without being touched: killing
 * hundreds of things very fast IS the game and must not be taken away, so the
 * answer is not to slow the hero down. It is to put something in the wave that
 * does not die to one arrow.
 *
 * Health is raised far harder than damage, and that split is the design. An
 * elite that hit four times as hard would simply delete a hero who had not
 * bought armour, and there is nothing to learn from that. One that takes five
 * times as long to KILL changes how the wave is fought: it is still walking
 * when its escort is dead, so the player has to choose what to shoot and when
 * to give ground.
 *
 * Bounty rises with it, and that is not generosity. An elite is a wave's worth
 * of body on its own; paying ordinary money for one would make the richest
 * strategy walking around them.
 *
 * Nothing here touches move speed. A wave that outruns the hero is not harder,
 * it is unplayable, and a super-elite that could chase is a hero who can never
 * disengage.
 */
/*
 * The health column, measured, 2026-12-07.
 *
 * Five bars and twenty-six were set when "the measured turret build
 * multiplied its damage by 390" over forty waves, which the note above still
 * says. Measured again after the owner's cuts: over thirty-five waves the hero
 * multiplies his damage by 195 and the wave multiplies its health by 453. The
 * premise that paid for twenty-six bars is gone.
 *
 * What the leak log showed, and the reason this is the knob and not the curve:
 * all twelve lives go in ONE wave, never a drip. A wave is cleared in
 * `waveHealth / heroDps` seconds and walked in a fixed time, so the moment the
 * first number passes the second, the whole wave arrives at once and the match
 * is over in forty seconds. Measured: 56 s to clear at wave 10, 136 s at wave
 * 21, 216 s at wave 35.
 *
 * And nearly all of that health is here. At wave 35 a wave is 259 bodies, of
 * which 93 are elite and 6 super: at five and twenty-six bars the promoted
 * fifth of the wave carries four fifths of its health. Five to 3.5 and
 * twenty-six to fourteen takes 27 % off wave 35 and 5 % off wave 20 -- the
 * opening does not move, because almost nothing is promoted there yet.
 *
 * DAMAGE, ARMOUR, SCALE AND BOUNTY DO NOT MOVE, and that is the point. An
 * elite hits exactly as hard as it did, is exactly as hard to pierce, and is
 * the same size on screen; it simply stops being a health sponge. The fight
 * the note above describes -- "still walking when its escort is dead, so the
 * player has to choose what to shoot and when to give ground" -- is intact at
 * 3.5 bars, which is still three and a half creeps in one body.
 *
 * Leaving bounty alone is also the cheapest fix available for the income
 * problem: an elite now pays the same gold for 30 % less health, so gold per
 * second rises late without touching one shop price or one card face.
 */
/**
 * El cuarto rango es el General, y entra por encima del super élite.
 *
 * Sale sólo en el tramo final (ver `FINAL_WAVE_FROM`), uno en la oleada 50 y
 * uno más por cada oleada siguiente, y en ese tramo todo lo que sale lleva ya
 * el doble de vida: la cifra de abajo es sobre esa vida ya doblada, así que un
 * General de la oleada 50 son 36 veces un monstruo normal de esa oleada y unas
 * dos veces y media un super élite.
 *
 * Es más grande que el super élite a propósito y por la misma razón que lo es
 * el super élite: lo que pega más fuerte tiene que verse distinto desde lejos,
 * o el jugador muere por algo que no tenía forma de leer. Y su barra de vida
 * es roja en vez de dorada, que es lo que el dueño pidió para distinguirlo.
 *
 * Su botín NO sigue a su vida, por lo mismo que no la sigue la del super
 * élite: un General es un muro, no una paga. A 18 veces el botín base paga la
 * mitad de oro por punto de vida que un monstruo normal.
 */
export const ELITE_RANKS = [
  { scale: 1, health: 1, damage: 1, armor: 1, bounty: 1 },
  { scale: 1.5, health: 3.5, damage: 2, armor: 1.6, bounty: 3.2 },
  { scale: 2.1, health: 14, damage: 3.4, armor: 2.4, bounty: 9 },
  { scale: 2.9, health: 36, damage: 5.2, armor: 3.2, bounty: 18 },
] as const;

/** El rango de los Generales dentro de `ELITE_RANKS`. */
export const GENERAL_RANK = 3;

/**
 * Qué parte del oro de un monstruo se cobra al matarlo.
 *
 * A la mitad, por decisión del dueño: llegó a la oleada 52 en modo torreta sin
 * que lo tocaran y sin comprar nada desde la 48, y su lectura fue que se
 * pueden comprar demasiados tratados. Lo que sobra no es el precio de un
 * tratado --- los precios no se tocan --- sino cuánto oro entra por el campo.
 *
 * Sólo el oro. La experiencia no se toca: bajarla movería el nivel del héroe,
 * sus habilidades y su reparto de cartas, que no es lo que se está arreglando.
 */
export const KILL_GOLD_SHARE = 0.5;

/**
 * Y qué parte de eso se cobra en el tramo final, donde salen el doble.
 *
 * El doble de monstruos son el doble de pagas, así que desde la 50 la mitad de
 * arriba se anulaba sola: medido, en las once últimas oleadas entraba más del
 * doble de oro que en las cuarenta y nueve anteriores juntas, y quien pasaba de
 * la 54 ya no volvía a tener un apuro. Con esto, una oleada del tramo final paga
 * lo mismo que pagaría sin doblarse.
 *
 * Para volver a como estaba: un 1 aquí.
 */
export const FINAL_GOLD_SHARE = 0.5;

/** El oro que se cobra por un monstruo con ese botín, nacido en esa oleada. */
export function killGold(bounty: number, wave: number): number {
  return Math.round(bounty * KILL_GOLD_SHARE * (wave >= FINAL_WAVE_FROM ? FINAL_GOLD_SHARE : 1));
}

/**
 * What share of a wave arrives promoted.
 *
 * Nothing before wave ten, so the opening is still the opening and nobody is
 * handed a five-bar creep on their second wave.
 *
 * The two slopes were measured against the hero rather than chosen by feel,
 * and they say two different things.
 *
 * The elite climbs early and caps at two in five. Measured, the first version
 * climbed fast enough to make waves 16 to 24 a cliff: of three runs, the one
 * that got through it was never in danger again and won on wave 60, and the
 * two that did not died on 20 and 24. A wave that decides the whole match is
 * not a difficulty curve, it is a coin toss, so the elite now arrives about a
 * fifth slower through the twenties.
 *
 * The super-elite is the late game, and it starts where the first one ended:
 * wave 25, climbing until it levels off at a quarter of the wave on the
 * fifty-seventh. It levels off there on purpose: measured, the best of three
 * runs reached wave 58 of 60 and lost, and a last three waves that keep
 * getting heavier is the difference between a game that is hard to win and
 * one that cannot be won. It has
 * to climb that far because the hero's power compounds -- gold buys attack
 * speed, attack speed buys kills, kills buy gold -- and over the same forty
 * waves the measured turret build multiplied its damage by 390. A wave whose
 * health grows slower than that is free by the end, and a free wave 60 is the
 * complaint the owner started from: killing everything in one hit.
 *
 * Its health went from eighteen bars to twenty-six for the same reason, and
 * its bounty deliberately did not follow. A super-elite is a wall, not a
 * payday: the gold it pays per point of health is now the lowest on the
 * field, which slows the compounding without touching a single shop price.
 */
export function eliteShareFor(wave: number): { elite: number; superElite: number } {
  return {
    elite: Math.min(0.4, Math.max(0, (wave - 9) * 0.011)),
    superElite: Math.min(0.24, Math.max(0, (wave - 25) * 0.0075)),
  };
}

export class UnitModule implements GameModule {
  readonly id = 'units';
  readonly order = 200;

  private ctx!: GameContext;
  private terrain!: TerrainService;
  private nextId: EntityId = 1;

  init(ctx: GameContext): void {
    this.ctx = ctx;
    this.terrain = ctx.services.get(TerrainKey);
    runtimes.clear();

    const service: UnitService = {
      spawnEnemy: (defId, pos, lane, scale) => this.spawnEnemy(defId, pos, lane, scale),
      spawnHero: (defId, pos, team, ownerId) => this.spawnHero(defId, pos, team, ownerId),
      despawn: (id) => this.despawn(id),
      get: (id) => ctx.match.units.get(id),
      all: () => ctx.match.units.values(),
      get count() {
        return ctx.match.units.size;
      },
    };
    ctx.services.register(UnitKey, service);
  }

  /**
   * `difficulty` scales enemy stats with the wave number. It multiplies health
   * and damage but deliberately not move speed — a wave that outruns the hero
   * is not harder, it is unplayable.
   */
  /**
   * `siteTeam` selects whose site this enemy marches on: 0 or 1.
   * `route` selects which fork of that site's lane it takes.
   * `elite` is the rank: 0 ordinary, 1 elite, 2 super-elite. See ELITE_RANKS.
   */
  spawnEnemy(
    defKey: string,
    pos: Vec2,
    siteTeam: number,
    difficulty: number,
    route = 0,
    elite = 0,
  ): UnitState {
    const rank = ELITE_RANKS[Math.max(0, Math.min(ELITE_RANKS.length - 1, elite))]!;
    const laneTeam = (siteTeam === 1 ? 1 : 0) as TeamId;
    const def: EnemyDef = ENEMIES[defKey] ?? BOSSES[defKey]!;
    const isBoss = BOSSES[defKey] !== undefined;
    const character = getCharacter(def.characterId);

    const base = { ...def.stats };
    // Health is scaled harder than damage, and that split is the point.
    //
    // The owner's reading after playing Talon: creeps die before they arrive,
    // but five or six of them around the hero still take a real bite out of it.
    // So the threat is right and the durability is not, and raising one
    // multiplier would have raised both. Damage and armour keep the wave's own
    // curve; health takes it twice over.
    base.maxHealth = Math.round(
      base.maxHealth * difficulty * toughnessFor(this.ctx.match.wave) * rank.health,
    );
    base.attackDamage = Math.round(base.attackDamage * difficulty * rank.damage);
    base.armor = Math.round(base.armor * Math.sqrt(difficulty) * rank.armor);
    // The body grows with the threat, and that is not decoration: a creature
    // that hits for four times as much while looking exactly like the one
    // beside it is a hero dying to something they had no way to read.
    const scale = def.scale * rank.scale;
    // Pacing dial, applied here so it covers every enemy definition at once and
    // never gets multiplied into the wave difficulty curve.
    base.moveSpeed *= ENEMY_SPEED_SCALE;

    // ── El tramo final ────────────────────────────────────────────────────
    //
    // Desde la oleada 50, todo lo que sale viene al doble: vida, velocidad de
    // movimiento y velocidad de ataque. Las tres se multiplican aquí, al nacer
    // el cuerpo, y no en la curva de dificultad, para que sea un escalón y no
    // una pendiente --- el jugador tiene que NOTAR que ha cambiado la partida,
    // que es justo lo que piden las trompetas y el rojo del recuadro.
    //
    // La velocidad de movimiento se multiplica después de `ENEMY_SPEED_SCALE`
    // y da igual el orden (las dos son productos), pero escrito así se lee que
    // son dos cosas distintas: una es el ritmo del juego entero y la otra es
    // el tramo final.
    if (this.ctx.match.wave >= FINAL_WAVE_FROM) {
      base.maxHealth = Math.round(base.maxHealth * FINAL_WAVE_MULT);
      base.moveSpeed *= FINAL_WAVE_MULT;
      base.attackSpeed *= FINAL_WAVE_MULT;
    }

    const unit: UnitState = {
      id: this.nextId++,
      defId: defKey,
      kind: isBoss ? UnitKind.Boss : UnitKind.Creep,
      faction: Faction.Hostile,
      team: -1,
      pos: { x: pos.x, z: pos.z },
      vel: { x: 0, z: 0 },
      facing: 0,
      radius: 0.85 * scale,
      health: base.maxHealth,
      mana: base.maxMana,
      stats: { ...base },
      baseStats: base,
      modifiers: [],
      statuses: [],
      level: 1,
      xp: 0,
      targetId: null,
      attackCooldown: 0,
      castingUntil: 0,
      alive: true,
    };

    const lane = this.terrain.lanePath(laneTeam, route);
    runtimes.set(unit.id, {
      siteTeam: laneTeam,
      laneIndex: laneIndexNear(lane, pos),
      lane,
      behavior: def.behavior,
      // Siempre una copia, nunca el objeto de la definición, que lo comparten
      // todos los monstruos de su clase. Antes se copiaba sólo para los élites
      // --- los demás apuntaban al objeto compartido --- y eso bastaba mientras
      // el botín normal no se tocaba. Ahora se toca: `killGold` lo recorta, y
      // hacerlo sobre el objeto compartido se lo habría comido otra vez en cada
      // monstruo que naciera después.
      bounty: { gold: killGold(def.bounty.gold, this.ctx.match.wave), xp: def.bounty.xp },
      ranged: def.ranged === true,
      wave: this.ctx.match.wave,
      age: 0,
      scale,
      traits: def.traits,
      elite,
      // Staggered by id so a group of summoners spawned together does not
      // raise its minions in one synchronised burst.
      summonTimer: def.traits?.summons
        ? def.traits.summons.everySeconds * (0.35 + ((unit.id * 37) % 60) / 100)
        : undefined,
      summoned: def.traits?.summons ? [] : undefined,
      revealFor: def.traits?.invisible ? 0 : undefined,
      stunnedUntilTick: 0,
      // Copied, not referenced: the module shifts entries off as they are
      // entered, and mutating the shared def would leave the next boss of the
      // same kind with no phases at all.
      bossPhases: isBoss ? [...(def as { phases?: BossPhaseDef[] }).phases ?? []] : undefined,
      bossPhaseIndex: isBoss ? 0 : undefined,
    });

    if (elite > 0) {
      const rt = runtimes.get(unit.id)!;
      rt.bounty = {
        gold: killGold(def.bounty.gold * rank.bounty, this.ctx.match.wave),
        xp: Math.round(def.bounty.xp * rank.bounty),
      };
      // La marca que lee la interfaz del mundo: `stacks` es el rango, y con él
      // dibuja la barra dorada de un élite o la roja de un General.
      unit.statuses.push({
        defId: ELITE_STATUS,
        stacks: elite,
        expiresAt: Infinity,
        nextTickAt: Infinity,
        sourceId: 0,
      });
    }

    this.ctx.match.units.set(unit.id, unit);
    this.attachView(unit, character?.visual, def.characterId, scale, rank.scale);
    this.ctx.bus.emit('unit:spawn', { id: unit.id, defId: defKey, pos: unit.pos });
    return unit;
  }

  spawnHero(defKey: string, pos: Vec2, team: TeamId, ownerId: string): HeroState {
    const def = HEROES[defKey]!;
    const character = getCharacter(def.characterId);
    const base = { ...def.stats };

    const hero: HeroState = {
      id: this.nextId++,
      defId: defKey,
      kind: UnitKind.Hero,
      faction: team === 0 ? Faction.TeamA : Faction.TeamB,
      team,
      pos: { x: pos.x, z: pos.z },
      vel: { x: 0, z: 0 },
      facing: 0,
      radius: 0.9,
      health: base.maxHealth,
      mana: base.maxMana,
      stats: { ...base },
      baseStats: base,
      modifiers: [],
      statuses: [],
      level: 1,
      xp: 0,
      targetId: null,
      attackCooldown: 0,
      castingUntil: 0,
      alive: true,
      ownerId,
      gold: 300,
      influence: 0,
      abilityRanks: new Map(),
      abilityCooldowns: new Map(),
      talentRanks: new Map(),
      unspentPoints: [],
      items: [],
      specialization: null,
    };

    runtimes.set(hero.id, {
      siteTeam: team,
      laneIndex: 0,
      lane: [],
      behavior: 'hero',
      bounty: { gold: 0, xp: 0 },
      ranged: def.ranged === true,
      wave: 0,
      age: 0,
      scale: def.scale,
    });

    this.ctx.match.units.set(hero.id, hero);
    this.ctx.match.heroes.set(hero.id, hero);
    this.attachView(hero, character?.visual, def.characterId, def.scale);
    this.ctx.bus.emit('unit:spawn', { id: hero.id, defId: defKey, pos: hero.pos });
    return hero;
  }

  /**
   * Applies a level's worth of growth. Uses `levelScale` so power keeps rising
   * for arbitrarily large levels without the linear blow-up the GDD forbids
   * (§9 — there is no maximum level).
   */
  applyHeroLevel(hero: HeroState): void {
    const def = HEROES[hero.defId]!;
    const l = hero.level;
    const curve = levelScale(l, 1, 1.045);
    const next = { ...def.stats };
    for (const [key, gain] of Object.entries(def.growth) as [keyof typeof next, number][]) {
      next[key] = def.stats[key] + gain * (l - 1) * curve;
    }
    const healthFraction = hero.health / hero.stats.maxHealth;
    hero.baseStats = next;
    // Only the *base* is rebuilt here. `stats` is set to match so the block is
    // never left stale, but it is not the final answer: the caller must run
    // `CombatService.recomputeStats` to fold the hero's modifiers back in, or
    // every item and spent attribute point is discarded on level-up. This
    // module cannot do it itself — combat registers at order 400 and units at
    // 200, so the service does not exist from here.
    hero.stats = { ...next };
    hero.health = next.maxHealth * healthFraction;
  }

  /**
   * Puts a body on screen, at the size it is supposed to be.
   *
   * `size` is the rank multiplier and it is a separate argument on purpose.
   * The view takes its scale from the descriptor it is handed, and this
   * function used to hand over the character's own `visual` untouched --
   * passing `scale` only into the grey fallback descriptor built when a creep
   * has no art at all, which is never the case now. So every elite and
   * super-elite was spawned with five or twenty-six bars of health, a gold
   * bar, a bigger collision radius... and a body exactly the same size as the
   * creep beside it. The number was right everywhere a number could be read,
   * which is precisely why it had to be checked on a frame.
   *
   * Multiplied rather than replaced: the art's own scale and the def's are not
   * always the same number, and overriding it wholesale would resize every
   * ordinary creep in the game to fix the promoted ones.
   */
  private attachView(
    unit: UnitState,
    visual: VisualDescriptor | undefined,
    characterId: string,
    scale: number,
    size = 1,
  ): void {
    const view = this.ctx.services.tryGet(UnitViewKey);
    if (!view) return;
    const base: VisualDescriptor = visual ?? {
      silhouette: characterId,
      palette: { primary: 0x808080, secondary: 0x606060, accent: 0xa0a0a0, emissive: 0 },
      scale,
      rigId: `rig.${characterId}`,
    };
    const descriptor =
      size === 1 ? base : { ...base, scale: (base.scale > 0 ? base.scale : 1) * size };
    view.attach(unit, descriptor);
  }

  despawn(id: EntityId): void {
    const unit = this.ctx.match.units.get(id);
    if (!unit) return;
    this.ctx.services.tryGet(UnitViewKey)?.detach(id);
    this.ctx.match.units.delete(id);
    this.ctx.match.heroes.delete(id);
    runtimes.delete(id);
  }

  saveState(): unknown {
    return { nextId: this.nextId, runtimes };
  }

  /** The old units' meshes go before the restored ones arrive. */
  beforeRestore(): void {
    const view = this.ctx.services.tryGet(UnitViewKey);
    for (const id of this.ctx.match.units.keys()) view?.detach(id);
  }

  loadState(state: unknown): void {
    const s = state as { nextId: EntityId; runtimes: Map<EntityId, UnitRuntime> };
    this.nextId = s.nextId;
    runtimes.clear();
    for (const [id, runtime] of s.runtimes) runtimes.set(id, runtime);
    // Every restored unit needs a body on screen, built the way spawning built
    // it -- including its size. The runtime carries the scale it was spawned
    // with, and an elite's scale is not its definition's: reading `def.scale`
    // here would hand a reconnecting player a wave of normal-sized bodies
    // with elite health bars, which is a lie about what is on the field.
    for (const unit of this.ctx.match.units.values()) {
      const def = HEROES[unit.defId] ?? ENEMIES[unit.defId] ?? BOSSES[unit.defId];
      if (!def) continue;
      const runtime = runtimes.get(unit.id);
      const rank = ELITE_RANKS[runtime?.elite ?? 0] ?? ELITE_RANKS[0]!;
      this.attachView(
        unit,
        getCharacter(def.characterId)?.visual,
        def.characterId,
        runtime?.scale ?? def.scale,
        rank.scale,
      );
    }
  }

  dispose(): void {
    runtimes.clear();
  }
}
