/**
 * Gameplay content definitions. Owner: GAMEPLAY.
 *
 * Maps the character catalog (which owns how a unit *looks*) onto stat blocks,
 * behaviour and bounty (which own how it *plays*). The split is deliberate: an
 * art pass never touches balance, and a balance pass never touches art.
 *
 * Numbers here are first-pass and meant to be tuned by simulation, not by
 * intuition. They are data, so a balance worker can rewrite them wholesale.
 */

import type { StatBlock, StatModifier } from '@/core/contracts';

/**
 * Global multiplier on every enemy's move speed, applied at spawn.
 *
 * The route measures 292 world units. At the raw speeds a base creep covered it
 * in about 52 s, which played as a rush: the wave was on the Core before the
 * player had finished dealing with the previous one. 0.62 puts a creep at
 * roughly 84 s on the road (measured, not estimated).
 *
 * Kept as one dial rather than edited into every definition, so a balance pass
 * tunes pacing in a single place without touching relative speeds between
 * archetypes — a duskrunner still outruns a bastion by the same factor.
 */
export const ENEMY_SPEED_SCALE = 0.62;

/**
 * La oleada en la que empieza el tramo final.
 *
 * A partir de aquí la partida cambia de marcha de golpe y a la vista: suenan
 * trompetas, el recuadro de oleadas se enciende en rojo, los monstruos salen
 * al doble de vida, de velocidad de movimiento y de velocidad de ataque, salen
 * el doble de ellos, y empiezan a venir Generales.
 *
 * Vive aquí, en el fichero de definiciones, porque lo leen tres sitios que no
 * se pueden importar entre ellos: el módulo de unidades, el de oleadas y la
 * interfaz. Un número suelto copiado en tres sitios es la forma segura de que
 * las trompetas suenen en una oleada y el rojo se encienda en otra.
 */
export const FINAL_WAVE_FROM = 50;

/**
 * Cuánto se multiplica a los monstruos del tramo final: vida, velocidad de
 * movimiento y velocidad de ataque, las tres por igual.
 *
 * Esto mueve la base, que normalmente no se toca --- el balanceo vive en el
 * héroe, en las cartas y en las reliquias. La movemos porque el dueño lo pidió
 * expresamente tras llegar a la oleada 52 en modo torreta sin que lo tocaran:
 * es una decisión suya, no un ajuste mío.
 */
export const FINAL_WAVE_MULT = 2;

/** Baseline every stat block starts from, so definitions only state deltas. */
export const BASE_STATS: StatBlock = {
  maxHealth: 100,
  healthRegen: 0,
  maxMana: 0,
  manaRegen: 0,
  attackDamage: 10,
  attackSpeed: 1,
  attackRange: 2.2,
  critChance: 0,
  critMultiplier: 2,
  spellPower: 0,
  cooldownReduction: 0,
  castSpeed: 1,
  armor: 0,
  magicResist: 0,
  moveSpeed: 6,
  evasion: 0,
  lifesteal: 0,
  spellVamp: 0,
  tenacity: 0,
};

export function stats(over: Partial<StatBlock>): StatBlock {
  return { ...BASE_STATS, ...over };
}

export type EnemyBehavior =
  /** Walks the lane to the Core, only stopping to hit what blocks it. */
  | 'marcher'
  /** Breaks off the lane to chase the nearest hero. */
  | 'hunter'
  /** Holds at max range and shoots. */
  | 'skirmisher'
  /** Slow, high health, ignores heroes entirely — a Core threat. */
  | 'siege';

/**
 * Optional abilities that change how a creep must be *answered*, not just how
 * hard it hits.
 *
 * Kept separate from `behavior` because they compose: a flier can be a marcher
 * or a hunter, and a summoner can be either. Scaling health and damage per wave
 * makes creeps take longer to kill; these make the player change what they do.
 */
export interface EnemyTraits {
  /**
   * Ignores terrain. Rides at a fixed altitude and takes the straight line to
   * its goal, so it bypasses the lane entirely — the one creep that does not
   * respect the corridor the whole map is built around.
   */
  flying?: { altitude: number };
  /**
   * Cannot be auto-acquired and renders faint until it attacks. The hero has to
   * target it deliberately, which punishes attack-move play.
   */
  invisible?: { /** Revealed for this long after it strikes. */ revealSeconds: number };
  /** Periodically spawns minions of another def while alive. */
  summons?: { defId: string; everySeconds: number; count: number; maxAlive: number };
  /** Chance per landed hit to stun the target. */
  stunOnHit?: { chance: number; seconds: number };
}

export interface EnemyDef {
  /** Character id in the units catalog; drives the mesh and animation. */
  characterId: string;
  name: string;
  behavior: EnemyBehavior;
  stats: StatBlock;
  bounty: { gold: number; xp: number };
  /** Wave-composer cost. Higher means fewer of them per budget. */
  cost: number;
  scale: number;
  /** Ranged attackers spawn a projectile instead of striking instantly. */
  ranged?: boolean;
  traits?: EnemyTraits;
}

export const ENEMIES: Record<string, EnemyDef> = {
  cleaver: {
    characterId: 'creep.cleaver',
    // Named for an orc it has not been since the KayKit swap, and there is a
    // real orc in the roster now -- the Rompehuesos. Called what it is.
    name: 'Guerrero esquelético',
    behavior: 'marcher',
    stats: stats({ maxHealth: 190, attackDamage: 16, attackSpeed: 0.85, moveSpeed: 5.6, armor: 4 }),
    bounty: { gold: 12, xp: 14 },
    cost: 10,
    scale: 1,
  },
  duskrunner: {
    characterId: 'creep.duskrunner',
    name: 'Esquirla',
    behavior: 'hunter',
    stats: stats({
      maxHealth: 120,
      attackDamage: 13,
      attackSpeed: 1.5,
      moveSpeed: 9.4,
      armor: 1,
      evasion: 0.08,
    }),
    bounty: { gold: 14, xp: 16 },
    cost: 11,
    scale: 0.95,
  },
  spinebolt: {
    characterId: 'creep.spinebolt',
    // Fires a bolt of magic from a staff, not an arrow from a bow. The name
    // came from a goblin crossbow that this build does not have.
    name: 'Brujo esquelético',
    behavior: 'skirmisher',
    stats: stats({
      maxHealth: 105,
      attackDamage: 18,
      attackSpeed: 0.7,
      attackRange: 13,
      moveSpeed: 5.2,
    }),
    bounty: { gold: 15, xp: 17 },
    cost: 12,
    scale: 0.95,
    ranged: true,
  },
  // The one def in this file with no model behind it. It is out of the wave
  // pool for that reason and has been since the lite build started; the
  // Nigromante below is the caster that ships. Giving it art is a line in
  // `tools/kaykit-to-character.mjs`, an entry in AUTHORED_MANIFEST and a line
  // in `waves.ts`, in that order.
  hexwright: {
    characterId: 'creep.hexwright',
    name: 'Hechicero',
    behavior: 'skirmisher',
    stats: stats({
      maxHealth: 135,
      attackDamage: 26,
      attackSpeed: 0.5,
      attackRange: 15,
      moveSpeed: 4.8,
      magicResist: 0.2,
    }),
    bounty: { gold: 20, xp: 24 },
    cost: 18,
    scale: 1,
    ranged: true,
  },
  bastion: {
    // The Monstrosity: a farm thing stitched together, a pitchfork in one hand
    // and a barn door strapped to the other arm. The door is why the stat
    // block fits without being touched -- 14 armour and a siege walk is what
    // somebody carrying a door moves like.
    characterId: 'creep.bastion',
    name: 'Engendro remendado',
    behavior: 'siege',
    stats: stats({
      maxHealth: 620,
      attackDamage: 34,
      attackSpeed: 0.5,
      moveSpeed: 3.6,
      armor: 14,
    }),
    bounty: { gold: 34, xp: 40 },
    cost: 32,
    scale: 1.15,
  },

  // ── Trait creeps ──────────────────────────────────────────────────────────
  // Each of these asks a different question of the player. They are costed
  // above their raw stats because the answer is attention, not damage.

  // The Espectro alado used to live here: a flier at 6.5 m, `creep.stalker`,
  // `traits.flying`. Removed on 2026-10-11 rather than shipped unpainted. It
  // had never had art, and the only way to give it some was to bind the
  // horned, wingless demon that the Acechador now uses — a wingless flier
  // hovering six metres up reads worse than nothing at all.
  //
  // What it needs is a winged model. Everything else it needs still exists:
  // `traits.flying` is implemented, `death.wraith` is still mapped in
  // audio/audio.ts and its cry is still built in audio/sounds.ts. Bringing it
  // back is this block, an art slot and one line in the wave pool.

  /**
   * Unseen until it strikes.
   *
   * Beats attack-move: the hero will not acquire it on its own, so it walks
   * past a distracted player and reaches the Core. Low health so that noticing
   * it is the whole difficulty.
   */
  prowler: {
    // Its own slot since the demon arrived. The Espectro alado above still
    // points at `creep.stalker` and still has no art: the demon has horns and
    // no wings, and a wingless flier at 6.5 m would be worse than invisible.
    characterId: 'creep.prowler',
    name: 'Acechador velado',
    behavior: 'hunter',
    stats: stats({
      maxHealth: 240,
      attackDamage: 22,
      attackSpeed: 1.05,
      moveSpeed: 6.4,
      armor: 3,
    }),
    bounty: { gold: 24, xp: 28 },
    cost: 24,
    scale: 0.95,
    traits: { invisible: { revealSeconds: 2.5 } },
  },

  /**
   * Raises skeletons while it lives.
   *
   * Turns a wave into a priority problem: kill the summoner and the wave
   * shrinks, ignore it and it grows. `maxAlive` caps the swarm so a summoner
   * left alone is a mounting cost, not a runaway one.
   */
  necromancer: {
    // Its own model now, from the full Skeletons pack: a skull in a purple
    // robe with a skull-topped staff. It used to borrow the plain warrior,
    // which made the one creep in the wave worth killing first look exactly
    // like the ones worth ignoring.
    characterId: 'creep.necromancer',
    name: 'Nigromante',
    behavior: 'skirmisher',
    stats: stats({
      maxHealth: 300,
      attackDamage: 14,
      attackSpeed: 0.7,
      moveSpeed: 4.8,
      armor: 5,
      attackRange: 9,
    }),
    bounty: { gold: 30, xp: 36 },
    cost: 30,
    scale: 1.05,
    ranged: true,
    traits: { summons: { defId: 'skeleton', everySeconds: 6, count: 2, maxAlive: 6 } },
  },

  /** The summoner's product. Cheap, weak, and never composed into a wave. */
  skeleton: {
    characterId: 'creep.cleaver',
    name: 'Esqueleto',
    behavior: 'marcher',
    stats: stats({
      maxHealth: 90,
      attackDamage: 9,
      attackSpeed: 1,
      moveSpeed: 5.8,
      armor: 0,
    }),
    bounty: { gold: 3, xp: 4 },
    // Never picked by the wave composer — it only exists as a summon.
    cost: 0,
    scale: 0.8,
  },

  /**
   * Stuns on hit.
   *
   * The only creep that can take the hero's control away, which makes standing
   * in the middle of a pack a real decision rather than a free damage window.
   */
  breaker: {
    // The Orc Brute, and the stun is the whole reason it gets that model
    // rather than a bigger skeleton: the player has to be able to see, across
    // a field, which of the things in the wave is the one that can take the
    // controls away. A green two-metre-nine orc among bone-white skeletons is
    // not something you miss.
    //
    // It had the skeleton rogue, which went to the Acechador, where it belongs.
    characterId: 'creep.breaker',
    name: 'Bruto orco',
    behavior: 'hunter',
    stats: stats({
      maxHealth: 480,
      attackDamage: 30,
      attackSpeed: 0.6,
      moveSpeed: 4.6,
      armor: 10,
    }),
    bounty: { gold: 32, xp: 38 },
    cost: 30,
    scale: 1.1,
    traits: { stunOnHit: { chance: 0.22, seconds: 0.9 } },
  },

  // ── The Mystery Series and the Skeletons pack ────────────────────────────
  //
  // Four creatures that had no def at all, written to fill the gaps the curve
  // had rather than to be interesting on their own. Before them the pool was
  // four creeps wide and a wave at 10 looked like a wave at 3 with more of
  // everything in it.

  /**
   * A wall that walks.
   *
   * Armour, not health: it is the first creep that punishes a hero who leans
   * on raw attack speed, and it arrives early enough -- wave 4 -- that the
   * lesson lands before the numbers get large. Slow, so it can always be
   * walked away from.
   */
  bramble: {
    characterId: 'creep.bramble',
    name: 'Guardián de zarzas',
    behavior: 'marcher',
    stats: stats({
      maxHealth: 260,
      attackDamage: 15,
      attackSpeed: 0.75,
      moveSpeed: 4.8,
      armor: 11,
    }),
    bounty: { gold: 16, xp: 18 },
    cost: 14,
    scale: 1,
  },

  /**
   * A duelist.
   *
   * The Devorador is fast and fragile; this one is fast and hard to hit, which
   * is a different problem: evasion wastes the big slow swing rather than
   * surviving it, so a hero built around one heavy hit feels it where a hero
   * who chips does not.
   */
  corvus: {
    characterId: 'creep.corvus',
    name: 'Espadachín avial',
    behavior: 'hunter',
    stats: stats({
      maxHealth: 175,
      attackDamage: 17,
      attackSpeed: 1.35,
      moveSpeed: 8.2,
      armor: 2,
      evasion: 0.16,
    }),
    bounty: { gold: 18, xp: 20 },
    cost: 16,
    scale: 0.95,
  },

  /**
   * Armoured against magic.
   *
   * The counterpart to the Guardián: that one blunts weapons, this one blunts
   * spells. A machine, so the resistance reads off the model instead of
   * needing a tooltip.
   */
  automaton: {
    characterId: 'creep.automaton',
    name: 'Autómata 4-GTN',
    behavior: 'marcher',
    stats: stats({
      maxHealth: 330,
      attackDamage: 24,
      attackSpeed: 0.9,
      moveSpeed: 5.4,
      armor: 5,
      magicResist: 0.35,
    }),
    bounty: { gold: 22, xp: 26 },
    cost: 20,
    scale: 1,
  },

  /**
   * Health and nothing else.
   *
   * Deliberately the dumbest creep in the file: no armour, no resistance, no
   * trait, 620 health and a slow heavy swing. It is the one that makes a wave
   * take TIME, which is what lets everything else in that wave reach the
   * Core while the hero is busy.
   */
  ossuary: {
    characterId: 'creep.ossuary',
    name: 'Gólem de hueso',
    behavior: 'siege',
    stats: stats({
      maxHealth: 620,
      attackDamage: 40,
      attackSpeed: 0.45,
      moveSpeed: 3.4,
      armor: 2,
    }),
    bounty: { gold: 30, xp: 34 },
    cost: 26,
    scale: 1.15,
  },
};

/**
 * One stage of a boss fight.
 *
 * Phases are what stop a boss being a creep with a large health bar: the fight
 * has to change shape as it goes, so the answer that worked at full health is
 * the wrong answer at a third. Each phase can rewrite the boss's stats and hand
 * it a new trait — reusing the same trait system the wave creeps use, so a
 * phase that summons adds and a summoner creep are the same code path.
 *
 * Ordered from highest threshold to lowest; the module walks them in order.
 */
export interface BossPhaseDef {
  /** Entered when the boss's health fraction falls to or below this. */
  at: number;
  /** Shown to the player when the phase begins. */
  announce: string;
  /**
   * Applied on entry and never removed.
   *
   * Cumulative on purpose: a boss that reached its last phase carries every
   * earlier phase's changes, so the fight escalates instead of swapping between
   * unrelated stat blocks.
   */
  modifiers?: StatModifier[];
  /** Traits gained for the rest of the fight. Replaces the previous set. */
  traits?: EnemyTraits;
}

export interface BossDef extends EnemyDef {
  /** Stages the fight moves through, in descending health order. */
  phases: BossPhaseDef[];
}

export const BOSSES: Record<string, BossDef> = {
  marrowTitan: {
    characterId: 'boss.marrowTitan',
    name: 'Dragón',
    behavior: 'siege',
    stats: stats({
      maxHealth: 5200,
      attackDamage: 78,
      attackSpeed: 0.55,
      attackRange: 4.2,
      moveSpeed: 3.4,
      armor: 22,
      magicResist: 0.25,
    }),
    bounty: { gold: 320, xp: 420 },
    cost: 0,
    scale: 1.5,
    // Three stages, each asking a different question.
    //
    // Opening: a slow siege wall. The player's problem is raw damage.
    // At 70 %: it raises bone spawn, so the problem becomes attention — kill
    //   the adds and lose tempo on the boss, or ignore them and get surrounded.
    // At 35 %: it enrages and starts stunning, so the problem becomes
    //   positioning. Standing in melee to finish it is now a real risk.
    //
    // Thresholds sit at 0.7 and 0.35 rather than at even thirds because the
    // last phase should be shorter than it feels — an enraged boss that lasts
    // as long as the opening is a slog, not a climax.
    phases: [
      {
        at: 0.7,
        announce: 'El Titán llama a los muertos',
        modifiers: [
          { stat: 'moveSpeed', op: 'pct', value: 0.25, sourceId: 'boss.phase2' },
          { stat: 'armor', op: 'flat', value: 8, sourceId: 'boss.phase2' },
        ],
        traits: { summons: { defId: 'skeleton', everySeconds: 7, count: 3, maxAlive: 9 } },
      },
      {
        at: 0.35,
        announce: '¡El Titán entra en cólera!',
        modifiers: [
          { stat: 'attackSpeed', op: 'pct', value: 0.75, sourceId: 'boss.phase3' },
          { stat: 'attackDamage', op: 'pct', value: 0.3, sourceId: 'boss.phase3' },
          { stat: 'moveSpeed', op: 'pct', value: 0.3, sourceId: 'boss.phase3' },
        ],
        // Keeps summoning — the adds from phase two do not stop — and adds a
        // stun, so the last third is the one where the hero can be locked down.
        traits: {
          summons: { defId: 'skeleton', everySeconds: 5, count: 3, maxAlive: 9 },
          stunOnHit: { chance: 0.3, seconds: 1.1 },
        },
      },
    ],
  },
};

export interface HeroDef {
  characterId: string;
  name: string;
  title: string;
  stats: StatBlock;
  /** Per-level growth, applied through a diminishing curve — never linear. */
  growth: Partial<StatBlock>;
  scale: number;
  ranged?: boolean;
}

export const HEROES: Record<string, HeroDef> = {
  bulwark: {
    characterId: 'hero.bulwark',
    name: 'Bulwark',
    title: 'Guardián del Vado',
    stats: stats({
      maxHealth: 640,
      // Frontline regeneration, and the reason it is this high.
      //
      // Measured over five seeds, both melee heroes collapse in the OPENING on
      // part of the roster of seeds -- Bulwark 54/42/53/59/8, Vesper
      // 51/55/8/11/41 -- while neither ranged hero ever does. The leak logs
      // say why: a hero who has to stand in contact is worn under 30 %, walks
      // to the fountain, and the wave streams through an unheld junction. It
      // is never a death; it is absence.
      //
      // This stat does not grow with level, which is exactly the shape the
      // problem has. Ten a second against a 1,000 health bar in wave 8 is
      // real recovery between contacts; against 17,000 at wave 50 it is
      // noise. It buys the opening without touching the late game, where the
      // difficulty is supposed to live.
      healthRegen: 11,
      maxMana: 240,
      manaRegen: 2.4,
      // 29 and 5.9 a level, up from 26 and 4.2. The case is in the shape of
      // the roster after the owner's two rounds of cuts, and it is the same
      // case for Talon below.
      //
      // Crit chance, crit damage and lifesteal are multipliers on a hero who
      // SWINGS. A hero who casts does not use one of them. The cuts therefore
      // fell on two of the four heroes and almost missed the other two:
      // measured over six seeds, the Oracle lost nine waves and Vesper eight,
      // while Bulwark lost twenty-two and Talon thirty-one. That is not four
      // heroes being balanced down, it is two of them being removed from the
      // game, and the standing goal is that every one of them can win a solo
      // match.
      //
      // So the power comes back where it cannot print a lie. The shared cards
      // stay exactly as the owner set them: `describe` receives no hero, so a
      // per-hero number on a card face would be false for somebody reading
      // it. A hero's own growth line is read as that hero's growth line, and
      // it is the only honest place for a per-hero correction.
      attackDamage: 29,
      attackSpeed: 0.95,
      attackRange: 2.6,
      moveSpeed: 6.6,
      armor: 9,
      critChance: 0.08,
    }),
    growth: { maxHealth: 78, attackDamage: 5.9, armor: 1.1, maxMana: 22, spellPower: 3.4 },
    scale: 1,
  },
  /**
   * Tougher than he was: 430 health and 3 armour became 520 and 5, and both
   * grow faster.
   *
   * Measured holding the junction alone, his lowest health in a wave sat
   * between 31 and 46 % from wave 16 onwards -- he was walking home to the
   * fountain again and again, and every one of those trips is an undefended
   * junction and a leak. He lost on wave 30 in all three seeds.
   *
   * The giveaway was that making his storm hit 56 % harder bought exactly one
   * wave. His wall was never his damage: it was that the frailest hero in the
   * game is the one this mode asks to stand where the whole wave walks past.
   * He is still the frailest -- Talon has more health and Bulwark half as much
   * again -- but a mage in the lane has to be able to stay in it.
   */
  oracle: {
    characterId: 'hero.oracle',
    name: 'Oracle',
    title: 'Voz del Umbral',
    stats: stats({
      maxHealth: 520,
      healthRegen: 1.9,
      maxMana: 480,
      manaRegen: 5.2,
      attackDamage: 21,
      attackSpeed: 0.8,
      attackRange: 12,
      moveSpeed: 6.2,
      armor: 5,
      // 25, down from 28. See the growth note below: the first trim, 7.5 to
      // 6.3 a level, moved him from six victories in six to six victories in
      // six. His leaks went from 0/0/2/0/7/0 to 4/2/0/1/3/2 of a pool of
      // twelve, which is a rounding error, not a harder game.
      spellPower: 25,
    }),
    /*
     * Spell power growth 7.5 -> 5.2, in two measured steps, and this is a
     * trim rather than a tax.
     *
     * He is the only hero the cuts did not reach: measured over six seeds
     * after them he still won all six, with 0, 0, 2, 0, 7 and 0 leaks of a
     * pool of twelve, which is not a hard game. The owner's standard is
     * "difficult to win, not impossible", and winning six from six without
     * being troubled fails it from the easy side just as surely as Talon's
     * mean of 24 fails it from the other.
     *
     * Spell power rather than health or mana because spell power is what his
     * whole kit converts into cleared waves, and because he is already
     * documented as the frailest hero in the game -- taking durability off
     * him would put back the fountain problem that was measured and fixed,
     * instead of the clear speed that is actually too high.
     *
     * 6.3 was the first attempt and it did nothing at all -- still six wins
     * from six. Taken together with the base coming down from 28 to 25, this
     * is about 28 % off his spell power at the level he reaches by wave 60,
     * and the point of saying so here is that the first number was not a
     * measurement, it was a guess that the measurement refused.
     *
     * 4.2 since 2026-12-26: measured over whole matches with a player who
     * walks, shops and retreats, he won twenty of twenty-two at 5.2 whatever
     * cards he picked. At 4.2 he wins about seven in ten.
     */
    growth: { maxHealth: 60, attackDamage: 2.6, maxMana: 44, spellPower: 4.2, armor: 0.9 },
    scale: 1,
    ranged: true,
  },
  /**
   * The marksman. Where the Oracle converts mana into bursts of area damage,
   * Talon's damage is her *attack*: the kit exists to keep her shooting — a
   * pierce to open, a trap and a root to hold the wave off her, a step to get
   * out of it, and a rain that covers the lane while her arrows do the work.
   * Frail, fast, and the only hero who can leave a fight at will.
   */
  talon: {
    characterId: 'hero.talon',
    name: 'Talon',
    title: 'Ojo de la Espesura',
    stats: stats({
      maxHealth: 495,
      healthRegen: 2.3,
      maxMana: 300,
      manaRegen: 3.4,
      // 34 and 7.3 a level, up from 31 and 5.2. See Bulwark's note: the cuts
      // landed on the crit and the lifesteal, which are the two stats his
      // whole kit multiplies, and he lost thirty-one waves to them against
      // the Oracle's nine.
      //
      // His is the larger raise because his is the larger hole, and because
      // the leak log says his collapse is not a death. He is worn under 30 %,
      // the bot walks him to the fountain, and all twelve lives go in that
      // one wave with his health RISING from 23 to 50 % thirty metres away.
      // What ends the run is clear speed: a wave is cleared in
      // `waveHealth / heroDps` seconds and walked in a fixed time, so damage
      // is the stat that keeps him on the junction.
      //
      // 8 a level since 2026-12-26. It was 11 for a day, because a careful
      // player lost with him four times out of five; then the conjured allies
      // were fixed (their necromancers had been raising enemies) and 11 won
      // nineteen of twenty-two. See docs/DIFICULTAD.md.
      attackDamage: 34,
      attackSpeed: 1.2,
      attackRange: 11,
      moveSpeed: 6.9,
      armor: 5,
      critChance: 0.16,
    }),
    growth: { maxHealth: 54, attackDamage: 8, maxMana: 26, armor: 0.7, spellPower: 2.2 },
    scale: 1,
    ranged: true,
  },
  /**
   * The healer, and the only hero whose support comes from inside the fight:
   * her spells reach (Q at 11 m, W at 14), but her ATTACK is a mace, so the
   * hand that mends is in contact with what it is mending against. Her spell
   * power buys life back as often as it spends it, which is what pays for
   * standing there -- the longer a fight runs the more she is worth.
   *
   * Melee on purpose, and not a stat choice: she holds a mace and a shield,
   * and a hero who swings light across nine metres from a blunt weapon reads
   * as a bug whatever the numbers say.
   */
  vesper: {
    characterId: 'hero.vesper',
    name: 'Vesper',
    title: 'Custodia del Alba',
    stats: stats({
      // 620 and 9 armour, up from 520 and 6. She had the Oracle's health bar
      // with a 2.9 m reach, which is the worst of both: a mage's skin on a
      // hero who has to stand in contact to do anything.
      //
      // Measured, the seed she cannot win dies in the *opening* -- wave 8,
      // unmoved by a 79 % damage increase and a 69 % larger circle, so it was
      // never her clear. She dips under 30 %, the bot walks her to the
      // fountain, and the junction is unheld while she is away. Durability is
      // the lever that window actually responds to.
      maxHealth: 620,
      // Frontline regeneration; see the note on Bulwark's. Hers sits a shade
      // lower because her Q already heals her for 65 % of what it deals.
      healthRegen: 10,
      maxMana: 460,
      manaRegen: 5.6,
      attackDamage: 22,
      attackSpeed: 0.85,
      // A mace's reach. Bulwark's is 2.6 with a sword; hers is a shade longer
      // because the weapon is longer, and both sit well under `RANGED_ATTACK`
      // so neither needs a line of sight checked against the terrain.
      attackRange: 2.9,
      moveSpeed: 6.3,
      armor: 9,
      spellPower: 24,
    }),
    /**
     * A trade, not a buff: health and armour growth back down to where they
     * started, spell power up from 6.4 to 8.5.
     *
     * The justification is in every run she has ever played -- zero deaths,
     * across every seed and every version. She is unkillable because her Q
     * heals her for 65 % of what it deals and her ground mends her while it
     * burns them, so the durability was budget spent on a problem she does
     * not have. Raising her health and armour earlier moved nothing at all;
     * the only changes that ever moved her were the ones that let her kill a
     * crowd. Spell power is the stat her whole kit is written on -- the
     * ground, the spear, and the ult -- so it is where the budget belongs.
     *
     * 4,3 desde el 26 de diciembre de 2026. Ganaba las veintidós partidas de
     * veintidós, cogiera las cartas que cogiera, con todo lo de su círculo.
     */
    growth: { maxHealth: 58, attackDamage: 2.8, maxMana: 40, spellPower: 4.3, armor: 0.9 },
    scale: 1,
  },
};
