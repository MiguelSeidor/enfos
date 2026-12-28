/**
 * Movement, steering and enemy AI. Owner: GAMEPLAY.
 *
 * Order 300: after spawning, before combat, so this tick's range checks see
 * this tick's positions.
 *
 * ## Pathfinding, and who gets it
 *
 * Heroes plan with A* (see `pathfinding.ts`). They are player-directed, the
 * player clicks arbitrary destinations, and the map is terraced — steering
 * straight at the goal walked them into cliffs, where `canStand` refused every
 * candidate step and they simply stopped.
 *
 * Enemies still follow the authored lane polyline. The lane *is* the design
 * (GDD §5), it never changes, and a hundred agents replanning would dominate
 * the CPU budget for a route that is already authored. Local avoidance handles
 * the rest.
 *
 * ## AI budgeting (GDD §18)
 *
 * Target acquisition is the expensive part, so units are split into
 * `AI_BUCKETS` groups by id and only one bucket re-acquires per tick. Steering
 * and movement still run for everyone every tick, so motion stays smooth — only
 * the decision of *what to hit* is staggered, and at 30 Hz a unit re-evaluates
 * roughly six times a second, which is well below reaction time.
 */

import type { EntityId, GameContext, GameModule, TeamId, UnitState, Vec2 } from '@/core/contracts';
import { Faction, UnitKind } from '@/core/contracts';
import {
  TerrainKey,
  UnitKey,
  type TerrainService,
  type UnitService,
} from '@/core/services';
import { angleTo, dist, dist2, rotateToward } from '@/core/mathx';
import { MAP_HALF, MAX_CLIMB } from '@/world/layout';
import { solidHit } from '@/world/field';
import { nearestFooting } from './footing';
import { isFrozen, runtimeOf, type UnitRuntime } from './units';
import { SUMMON_CAP } from './waves';
import { PathFinder } from './pathfinding';
import type { CombatModule } from './combat';
import { cos, hypot, sin } from '@/core/detmath';

const AI_BUCKETS = 5;
/** How far a unit will look for something to fight. */
const AGGRO_RANGE = 11;
/** Distance at which a lane waypoint counts as reached. */
const WAYPOINT_EPS = 2.4;
/** Cuánto se puede apartar un héroe de su ruta, en metros, antes de hacerle otra. */
const STRAY = 3;
/** Un punto de ruta a más de esto está lejos. Ver `nextRouteStep`. */
const FAR_LEG = 12;
/**
 * Cuántos rodeos se calculan como mucho en un tick.
 *
 * Un A* cuesta lo que cuesta y en el tramo final hay trescientos cuerpos en el
 * campo. Cuatro por tick son ciento veinte por segundo, de sobra para los
 * pocos que se atascan a la vez, y quien no entra en el cupo lo vuelve a
 * pedir al tick siguiente: lo único que pierde es una fracción de segundo.
 */
const DETOURS_PER_TICK = 4;
/** Separation strength; high enough to stop stacking, low enough not to jitter. */
const SEPARATION = 5.2;
/**
 * Steepest gradient a unit may climb.
 *
 * Authored in `@/world/layout` as `MAX_CLIMB`, no longer here: el terreno
 * necesita el mismo número para sellar las casillas sin salida, y dos copias
 * del mismo número en dos módulos es la forma de que un pozo sin salida pase
 * la validación. Ver el comentario de `MAX_CLIMB`.
 */
const MAX_SLOPE = MAX_CLIMB;

/**
 * How far an attack-moving hero looks for something to fight.
 *
 * Wider than `AGGRO_RANGE`, which governs what a creep notices: the player has
 * explicitly asked to sweep, so the sweep should be generous enough to clear a
 * lane in one order rather than needing a click every few metres. Not so wide
 * that the hero abandons the march for something across the map.
 */
const ATTACK_MOVE_RANGE = 15;

/**
 * How close a creep has to get to the Core to leak, in metres.
 *
 * The Core's solid radius plus a stride: it has to sit outside the shell the
 * creep is now stopped by, or nothing ever arrives.
 */
const CORE_LEAK_RANGE = 6.5;

export class MovementModule implements GameModule {
  readonly id = 'movement';
  readonly order = 300;

  private units!: UnitService;
  private terrain!: TerrainService;
  private combat!: CombatModule;
  private bucket = 0;
  private readonly neighbours: number[] = [];
  private paths!: PathFinder;
  /** Presupuesto de rodeos que queda en este tick. Ver `DETOURS_PER_TICK`. */
  private detoursLeft = DETOURS_PER_TICK;
  /**
   * The route the hero is currently walking, and the order it was planned for.
   *
   * Keyed by hero so a future 2v2 does not need this rewritten. The stored goal
   * lets a replan be skipped when the order has not changed — planning is cheap
   * but not free, and re-running it every tick would also reset progress along
   * the route each time.
   */
  private readonly routes = new Map<
    number,
    {
      goal: Vec2;
      /** Desde dónde se hizo: el principio del primer tramo. */
      start: Vec2;
      waypoints: Vec2[];
      index: number;
      /** Consecutive ticks with no meaningful progress. */
      stalled: number;
      /** Position at the last progress check. */
      lastX: number;
      lastZ: number;
      /** Replans already attempted for this order; caps the retry loop. */
      retries: number;
      /** El primer punto está fuera de un rincón y para llegar hay que trepar. */
      climb?: boolean;
    }
  >();
  /**
   * Each team's Core, set by the match module. A creep walks to the Core of the
   * site it spawned on and leaks there — never into the other team's.
   */
  corePositions: Partial<Record<TeamId, Vec2>> = {};
  onLeak: ((unit: UnitState) => void) | null = null;
  /**
   * Injected by the match module so a summoner can raise minions.
   *
   * A callback rather than a direct `UnitModule` reference: units register at
   * order 200 and this module at 300, so the service is reachable, but spawning
   * needs the *match's* wave bookkeeping too — which only the match module has.
   */
  onSummon:
    | ((defId: string, pos: Vec2, siteTeam: TeamId, elite: number, raiser: UnitState) => EntityId | null)
    | null = null;

  private ctx!: GameContext;

  init(ctx: GameContext): void {
    this.ctx = ctx;
    this.units = ctx.services.get(UnitKey);
    this.terrain = ctx.services.get(TerrainKey);
    // Clearance is a little under a hero's radius: enough to keep routes off
    // terrace lips, not so much that it refuses the lane's narrowest neck.
    this.paths = new PathFinder(this.terrain, MAP_HALF, MAX_SLOPE, 0.7);
    this.paths.survey();
    // Combat arrives through bind(): it registers at order 400 and this module
    // runs at 300, so requesting its service here would fail during init.
  }

  /** Injected by the match module so movement can reach the combat internals. */
  saveState(): unknown {
    // Routes are saved, not replanned on restore: a plan made from where the
    // hero stood when the order was given is not the plan made from where it
    // stands now, and the other machines are still walking the original.
    return { bucket: this.bucket, routes: this.routes, orders: heroOrders };
  }

  loadState(state: unknown): void {
    const s = state as { bucket: number; routes: MovementModule['routes']; orders: Map<number, HeroOrder> };
    this.bucket = s.bucket;
    this.routes.clear();
    for (const [id, route] of s.routes) this.routes.set(id, route);
    // The same order objects, not copies: a pending cast recognises its own
    // walk order by identity.
    heroOrders.clear();
    for (const [id, order] of s.orders) heroOrders.set(id, order);
  }

  bind(combat: CombatModule): void {
    this.combat = combat;
  }

  fixedUpdate(step: number): void {
    this.bucket = (this.bucket + 1) % AI_BUCKETS;
    this.detoursLeft = DETOURS_PER_TICK;
    // The simulation clock, not a counter of our own. Combat stamps stun expiry
    // with `ctx.clock.tick`, and a local counter starts at zero whenever this
    // module does — the two drifted apart and no stun ever appeared to expire
    // on the tick it should have.
    const tick = this.ctx.clock.tick;

    for (const unit of this.units.all()) {
      if (!unit.alive) continue;
      const runtime = runtimeOf(unit.id);
      if (!runtime) continue;
      runtime.age += step;

      // Fuera del edificio, si alguien ha acabado dentro.
      //
      // `canStand` ya no deja entrar, pero un cuerpo puede aparecer dentro
      // igualmente: un esqueleto levantado junto a la columna, un empujón de
      // la separación, un retroceso. Se le saca andando --- como mucho lo que
      // daría un paso suyo por tick --- y no de un tirón: un salto aquí sería
      // la misma mentira que el que acabo de quitar más abajo.
      this.evictSolid(unit, step);

      // Stun: no movement, no orders, no attacks. Checked before anything else
      // so a stunned unit is genuinely inert rather than merely slowed.
      if (runtime.stunnedUntilTick && tick < runtime.stunnedUntilTick) {
        this.decelerate(unit, step);
        continue;
      }

      // Held by `Parar el tiempo` on the site this creep marches against. Same
      // shape as the stun above and deliberately so: stopping time is a stun
      // with a different author, and reusing the path means nothing downstream
      // has to learn a second way for a unit to be inert.
      if (isFrozen(unit.id, tick)) {
        unit.vel.x = 0;
        unit.vel.z = 0;
        continue;
      }

      if (unit.kind === UnitKind.Hero) {
        this.stepHero(unit, step);
        continue;
      }

      this.tickTraits(unit, runtime, step);

      // A conjured ally told to walk somewhere looks for nobody on the way.
      // Everything else, including one with no orders at all, hunts normally.
      if (unit.id % AI_BUCKETS === this.bucket && !runtime.passive) {
        this.acquireTarget(unit, runtime.behavior);
      }
      this.stepEnemy(unit, runtime.behavior, step);
    }
  }

  /** Per-tick upkeep for trait creeps: invisibility decay and summoning. */
  private tickTraits(unit: UnitState, runtime: UnitRuntime, step: number): void {
    const traits = runtime.traits;
    if (!traits) return;

    if (traits.invisible && runtime.revealFor !== undefined && runtime.revealFor > 0) {
      runtime.revealFor = Math.max(0, runtime.revealFor - step);
    }

    if (traits.summons && runtime.summonTimer !== undefined) {
      runtime.summonTimer -= step;
      if (runtime.summonTimer > 0) return;
      runtime.summonTimer = traits.summons.everySeconds;

      // Prune the dead before counting: a summoner that has lost its brood must
      // be allowed to raise a new one, or killing minions would permanently
      // defang it and the trait would stop mattering after one exchange.
      const alive = (runtime.summoned ?? []).filter((id) => this.units.get(id)?.alive);
      runtime.summoned = alive;
      const scale = Math.max(1, runtime.summonScale ?? 1);
      // Capped: see SUMMON_CAP in `waves.ts`. The scale still shortens the gap
      // between raisings and refills the brood the instant it is thinned, which
      // is what a player feels; an uncapped cap is just more bodies to draw.
      const maxAlive = Math.min(SUMMON_CAP, Math.round(traits.summons.maxAlive * scale));
      if (alive.length >= maxAlive) return;

      const room = Math.min(Math.round(traits.summons.count * scale), maxAlive - alive.length);
      // The brood inherits its raiser's rank, capped at elite.
      //
      // The owner's rule: an elite raises elites, and so does a super-elite.
      // Not because a super-elite's brood would be unfair -- it would -- but
      // because the rank marks the BODY, and a swarm of super-elite skeletons
      // around one necromancer reads as a boss fight the wave never announced.
      const rank = (runtime.elite ?? 0) > 0 ? 1 : 0;
      for (let i = 0; i < room; i++) {
        const a = (i / room) * Math.PI * 2 + runtime.age;
        const id = this.onSummon?.(
          traits.summons.defId,
          this.summonSpot(unit, a),
          runtime.siteTeam,
          rank,
          unit,
        );
        if (id !== undefined && id !== null) alive.push(id);
      }
    }
  }

  /**
   * Somewhere beside the summoner a body can actually stand.
   *
   * The old line put the minion at a fixed 1.8 m on a fixed angle and trusted
   * the ground to be there. On a terraced map it often is not: a necromancer
   * fighting with its back to a lip drops a skeleton on the far side of it,
   * `canStand` then refuses every step the skeleton could take in any
   * direction, and it stands on that rock until the match ends. That is the
   * creature the owner photographed.
   *
   * Six angles at three radii, nearest ring first, and the summoner's own
   * footing as the last resort -- a minion standing inside its raiser is
   * pushed out by separation on the next tick, which is a visible second of
   * overlap and an infinitely better outcome than a statue.
   */
  private summonSpot(host: UnitState, angle: number): Vec2 {
    for (const r of [1.8, 1.2, 0.7]) {
      for (let k = 0; k < 6; k++) {
        const a = angle + (k * Math.PI) / 3;
        const x = host.pos.x + cos(a) * r;
        const z = host.pos.z + sin(a) * r;
        if (this.canStand(host, x, z)) return { x, z };
      }
    }
    return { x: host.pos.x, z: host.pos.z };
  }

  /**
   * A un monstruo que lleva segundo y medio estampado contra algo se le busca
   * un rodeo. NO se le teletransporta.
   *
   * Lo que había aquí antes era un salto: a los tres segundos el cuerpo
   * aparecía en el punto de su carril al que estaba yendo. Lo escribí para
   * que un esqueleto levantado al otro lado de un escalón no se quedara de
   * estatua, y resultó ser un agujero por el que se cuela la partida entera.
   * Medido el 2026-12-10 con cuerpos sembrados alrededor de los edificios: 48
   * saltos de entre 41 y 76 metros, y LOS 48 acercaban al monstruo al núcleo.
   * Es decir, cualquier bicho al que el jugador le corte el paso con su
   * cuerpo o con una pared espera tres segundos y aparece detrás de él. Eso
   * es exactamente lo que el dueño fotografió: "se estampan, insisten tres o
   * cuatro segundos, desaparecen de mi vista y llegan al núcleo".
   *
   * Ahora se le calcula una ruta de verdad con el mismo A* que usan los
   * héroes --- que respeta las mismas pendientes y los mismos edificios que
   * `canStand` --- y la recorre andando. Si el A* no encuentra nada, el
   * monstruo se queda donde está, a la vista, que es la respuesta honesta: un
   * cuerpo encerrado es un fallo del mapa y el validador del terreno es quien
   * tiene que cazarlo.
   *
   * Sólo hostiles. Un aliado conjurado que no se mueve suele ser una decisión
   * del jugador: le dijeron que se quedara, o ya ha llegado.
   *
   * Segundo y medio en vez de tres: ahora que la salida es andando y no un
   * salto, reaccionar antes no tiene coste visible. El presupuesto de
   * búsquedas por tick lo pone `DETOURS_PER_TICK`, porque un A* por cuerpo y
   * por tick en una oleada de trescientos sí se notaría en el fotograma.
   */
  private watchStuck(unit: UnitState, rt: UnitRuntime, fromX: number, fromZ: number, step: number): void {
    if (rt.allied) return;
    const moved = hypot(unit.pos.x - fromX, unit.pos.z - fromZ);
    if (moved >= unit.stats.moveSpeed * step * 0.25) {
      rt.stuckFor = 0;
      return;
    }
    rt.stuckFor = (rt.stuckFor ?? 0) + step;
    if (rt.stuckFor < 1.5) return;

    if (this.detoursLeft <= 0) return;
    rt.stuckFor = 0;

    // Iba detrás de alguien y hay un escalón en medio: lo deja estar y sigue su
    // camino. El rodeo de aquí abajo sólo lo recorre quien va por el carril, y
    // éste iba derecho a por lo que veía: se quedaba empujando la piedra hasta
    // que el otro se moviera. En la última oleada, con el héroe quieto en su
    // puesto, eso era una partida que no terminaba nunca.
    const prey = unit.targetId === null ? undefined : this.units.get(unit.targetId);
    if (prey?.alive && !this.paths.clear(unit.pos, prey.pos, unit.radius)) {
      rt.ignore = prey.id;
      rt.taunt = undefined;
      unit.targetId = null;
    }

    // El punto de carril al que iba, y si desde donde está no hay forma de
    // llegar a ése, los tres siguientes. Un cuerpo empujado lejos del carril
    // --- o levantado a mano por una prueba --- puede tener delante un punto
    // al que de verdad no se puede ir desde ahí, y rendirse en el primero
    // sería dejarlo de estatua teniendo el resto del carril disponible.
    const lane = rt.lane;
    const metas: Vec2[] = [];
    for (let k = 0; k < 4 && rt.laneIndex + k < lane.length; k++) {
      metas.push(lane[rt.laneIndex + k]!);
    }
    const core = this.corePositions[rt.siteTeam];
    if (core) metas.push(core);

    // El presupuesto se gasta por BÚSQUEDA, no por cuerpo: lo que cuesta es
    // el A*, y un cuerpo al que le fallan cuatro metas ha costado cuatro.
    for (const meta of metas) {
      if (this.detoursLeft <= 0) break;
      this.detoursLeft--;
      const route = this.paths.find(unit.pos, meta, unit.radius, true);
      if (route.length > 0 && this.paths.clear(unit.pos, route[0]!, unit.radius)) {
        rt.detour = route;
        rt.climb = undefined;
        return;
      }
    }
    // Ha caído en un hoyo del que no se sale andando: trepa hasta la casilla
    // buena más cercana, como hace el héroe. Son ocho búsquedas: una por tic.
    const out = this.paths.rescue(unit.pos, metas[0] ?? unit.pos, unit.radius);
    this.detoursLeft = 0;
    rt.detour = out.length > 0 ? out : undefined;
    rt.climb = out.length > 0 ? true : undefined;
  }

  // ── Targeting ──────────────────────────────────────────────────────────────

  private acquireTarget(unit: UnitState, behavior: string): void {
    // Un reclamo manda sobre todo lo demás, también sobre los que van directos
    // al Núcleo: si no, el grito de Bulwark duraba lo que tardaba en pasar por
    // aquí el siguiente turno, un tercio de segundo.
    const runtime = runtimeOf(unit.id);
    if (runtime?.taunt) {
      const who = this.ctx.clock.tick < runtime.taunt.until ? this.units.get(runtime.taunt.by) : undefined;
      if (who?.alive) {
        unit.targetId = who.id;
        return;
      }
      runtime.taunt = undefined;
    }

    // Siege units are Core-focused by design: they walk past heroes entirely,
    // which is what makes them a threat the players must actively intercept.
    if (behavior === 'siege') {
      const blocker = this.combat.nearestHostile(unit, unit.stats.attackRange + 2);
      unit.targetId = this.reachable(unit, runtime, blocker);
      return;
    }

    const range = behavior === 'hunter' ? AGGRO_RANGE * 1.6 : AGGRO_RANGE;
    const found = this.combat.nearestHostile(unit, Math.max(range, unit.stats.attackRange + 1));
    unit.targetId = this.reachable(unit, runtime, found);
  }

  /** El que ha encontrado, salvo que sea uno al que ya vio que no se llega. */
  private reachable(unit: UnitState, rt: UnitRuntime | undefined, found: UnitState | null): EntityId | null {
    if (!found || !rt || rt.ignore === undefined) return found?.id ?? null;
    if (rt.ignore === found.id) {
      const reach = unit.stats.attackRange + unit.radius + found.radius;
      const near = dist2(unit.pos, found.pos) <= reach * reach;
      if (!near && !this.paths.clear(unit.pos, found.pos, unit.radius)) return null;
    }
    rt.ignore = undefined;
    return found.id;
  }

  // ── Enemy stepping ─────────────────────────────────────────────────────────

  private stepEnemy(unit: UnitState, behavior: string, step: number): void {
    const runtime = runtimeOf(unit.id)!;
    const target = unit.targetId === null ? null : this.units.get(unit.targetId) ?? null;

    let goal: Vec2 | null = null;
    let holdAt = 0;

    // A ranged creep that has lost sight of its target lets it go and returns
    // to the lane, rather than holding position at a wall it cannot shoot past.
    if (target && target.alive && !this.combat.canSee(unit, target)) {
      unit.targetId = null;
      goal = this.nextWaypoint(unit, runtime);
    } else if (target && target.alive) {
      const reach = unit.stats.attackRange + unit.radius + target.radius;
      // Skirmishers hold near max range; melee close all the way in.
      holdAt = behavior === 'skirmisher' ? reach * 0.85 : reach * 0.6;
      goal = target.pos;
    } else if (runtime.allied && runtime.holding) {
      runtime.stuckFor = 0;
      // Rooted: it still swings at whatever walks into reach, because combat
      // acquires and resolves on its own, but it takes not one step to find a
      // fight. That is the whole point of telling a pack to hold a gate.
      this.decelerate(unit, step);
      if (target && target.alive) this.face(unit, target.pos, step);
      return;
    } else if (runtime.allied) {
      // A conjured ally has no lane of its own: the lane runs one way, toward
      // the Core it was summoned to defend, and a bodyguard that walks it
      // would march away from the thing it is guarding. It stands where it was
      // put, or where the player has since sent it, and fights what comes.
      goal = runtime.orderPos ?? null;
      if (goal && dist(unit.pos, goal) < 1.2) {
        runtime.orderPos = undefined;
        goal = null;
      }
    } else {
      goal = this.nextWaypoint(unit, runtime);
    }

    if (!goal) {
      runtime.stuckFor = 0;
      this.decelerate(unit, step);
      return;
    }

    const d = dist(unit.pos, goal);
    if (d <= holdAt) {
      // Standing still on purpose: in reach of what it came to kill.
      runtime.stuckFor = 0;
      this.decelerate(unit, step);
      this.face(unit, goal, step);
      return;
    }

    const fromX = unit.pos.x;
    const fromZ = unit.pos.z;
    this.seek(unit, goal, step);
    this.watchStuck(unit, runtime, fromX, fromZ, step);
  }

  /**
   * Advances the lane cursor and returns the point to walk toward. Returns null
   * once the unit has consumed the whole lane, which means it reached the Core.
   */
  private nextWaypoint(unit: UnitState, runtime: ReturnType<typeof runtimeOf>): Vec2 | null {
    const rt = runtime!;
    const core = this.corePositions[rt.siteTeam];
    if (!core) return null;
    // Everything walks the lane, fliers included.
    //
    // They used to ignore it and head straight for the Core, which was the
    // whole point of the trait: a player parked at a choke had to notice and
    // reposition. The owner cut it on 2026-10-04 because in practice it asked
    // them to hold the lane and the open ground at the same time, and a run to
    // wave 14 was not survivable. The creature it belongs to also renders
    // invisible today -- see the missing `creep.stalker` art slot -- so the
    // threat arrived with no warning at all, which is most of why it read as
    // unfair rather than as pressure. If that art lands, this is the decision
    // to revisit first.
    //
    // Flight still means something: `sight.ts` puts the creature's eye above
    // the ridges and `unitView` hovers it. It just no longer cuts the corner.
    // Close enough to the Core is a leak, whatever the lane says.
    //
    // This used to live below, reachable only after the unit had consumed
    // every waypoint. That worked while the Core was walkable and the last
    // waypoints sat on top of it. Once its footprint became solid the pack
    // could not stand on those waypoints, never advanced past them, and so
    // milled around four metres from the Core forever with the lives bar
    // untouched: a wave that cannot lose the game is not a wave.
    // Más el radio del propio cuerpo.
    //
    // Desde que los edificios paran por el disco y no por la celda, un cuerpo
    // no puede acercar su CENTRO al núcleo más que el radio sólido más el
    // suyo. Un General mide 2,47 de radio: con una distancia fija de 6,5 se
    // quedaría dando vueltas alrededor del núcleo sin llegar nunca, que es la
    // misma oleada-que-no-puede-perder que cuenta la nota de abajo.
    const leak = CORE_LEAK_RANGE + unit.radius;
    if (dist2(unit.pos, core) < leak * leak) {
      this.onLeak?.(unit);
      return null;
    }

    // El rodeo manda mientras dure.
    //
    // Lo pone `watchStuck` cuando el cuerpo lleva segundo y medio sin avanzar,
    // y es una ruta de verdad calculada con el mismo A* que usan los héroes.
    // Se recorre punto a punto y se tira en cuanto se acaba: a partir de ahí
    // el carril vuelve a mandar, que es lo que define por dónde va la oleada.
    const detour = rt.detour;
    if (detour && detour.length > 0) {
      const near = rt.climb ? 0.5 : WAYPOINT_EPS;
      while (detour.length > 0 && dist2(unit.pos, detour[0]!) < near * near) {
        detour.shift();
        rt.climb = undefined;
      }
      if (detour.length > 0) return detour[0]!;
      rt.detour = undefined;
    }

    const lane = rt.lane;
    if (lane.length === 0) return core;

    while (rt.laneIndex < lane.length && dist2(unit.pos, lane[rt.laneIndex]!) < WAYPOINT_EPS * WAYPOINT_EPS) {
      rt.laneIndex++;
    }
    if (rt.laneIndex >= lane.length) {
      // Past the last waypoint: head for the Core itself, then leak.
      return core;
    }
    return lane[rt.laneIndex]!;
  }

  // ── Hero stepping ──────────────────────────────────────────────────────────

  /** Heroes are driven by orders, not AI; this only integrates their motion. */
  /** El héroe que sale de un rincón y puede subir lo que normalmente no. Ver `rescue`. */
  private climber: number | null = null;

  private stepHero(hero: UnitState, step: number): void {
    this.climber = null;
    const order = heroOrders.get(hero.id);
    if (order?.kind === 'attack') {
      const target = this.units.get(order.targetId);
      if (!target || !target.alive) {
        heroOrders.delete(hero.id);
      } else {
        const reach = hero.stats.attackRange + hero.radius + target.radius;
        hero.targetId = target.id;
        // In range is not enough for a ranged hero: with a ridge in the way it
        // has to walk round until it can see the target. Routed rather than
        // steered straight, because straight at a target behind a wall is
        // straight into the wall.
        if (dist(hero.pos, target.pos) > reach * 0.9 || !this.combat.canSee(hero, target)) {
          this.seek(hero, this.nextRouteStep(hero, target.pos), step);
        } else {
          this.routes.delete(hero.id);
          this.decelerate(hero, step);
          this.face(hero, target.pos, step);
        }
        return;
      }
    }

    // Attack-move: fight first, walk second.
    //
    // Handled before the move branch and re-checked every tick, so the hero
    // breaks off to engage and then resumes the march on its own. The order is
    // deliberately *not* cleared when a target appears — clearing it would turn
    // one attack-move into a single kill and strand the hero there.
    if (order?.kind === 'attackMove') {
      const found = this.combat.nearestHostile(hero, ATTACK_MOVE_RANGE);
      if (found) {
        hero.targetId = found.id;
        const reach = hero.stats.attackRange + hero.radius + found.radius;
        if (dist(hero.pos, found.pos) > reach * 0.9) {
          this.seek(hero, found.pos, step);
        } else {
          this.decelerate(hero, step);
          this.face(hero, found.pos, step);
        }
        return;
      }

      hero.targetId = null;
      this.settle(hero, order);
      if (dist(hero.pos, order.pos) < 1.2) {
        heroOrders.delete(hero.id);
        this.routes.delete(hero.id);
        this.decelerate(hero, step);
        return;
      }
      this.seek(hero, this.nextRouteStep(hero, order.pos), step);
      return;
    }

    if (order?.kind === 'move') {
      this.settle(hero, order);
      if (dist(hero.pos, order.pos) < 1.2) {
        heroOrders.delete(hero.id);
        this.routes.delete(hero.id);
        this.decelerate(hero, step);
        return;
      }

      // Steering straight at the goal only works on open ground. On a terraced
      // map it drives the hero into a cliff and `canStand` refuses every step,
      // which is exactly what "the hero gets stuck" looked like. Follow a
      // planned route instead, and seek only the next waypoint.
      const waypoint = this.nextRouteStep(hero, order.pos);
      this.seek(hero, waypoint, step);
      // Auto-acquire while moving so a hero fights what walks into it.
      if (hero.targetId === null) {
        hero.targetId = this.combat.nearestHostile(hero, hero.stats.attackRange + 1)?.id ?? null;
      }
      return;
    }

    // Idle: hold ground but strike anything that comes into reach.
    this.routes.delete(hero.id);
    this.decelerate(hero, step);
    const found = this.combat.nearestHostile(hero, hero.stats.attackRange + 2);
    hero.targetId = found?.id ?? null;
    if (found) this.face(hero, found.pos, step);
  }

  /** Quien pincha donde no se puede estar quiere ir al pie. Se mira una vez por orden. */
  private settle(hero: UnitState, order: { pos: Vec2 }): void {
    const goal = this.routes.get(hero.id)?.goal;
    if (goal && goal.x === order.pos.x && goal.z === order.pos.z) return;
    if (this.paths.clear(hero.pos, order.pos, hero.radius)) return;
    order.pos = this.paths.nearest(order.pos, hero.radius);
  }

  /**
   * The point the hero should steer at right now, given a move order.
   *
   * Plans once per order and then walks the route. Replans when the goal moves,
   * and when the hero has drifted far off its own route — being shoved out of a
   * corridor by a creep pack is common enough that following a stale plan would
   * be worse than the straight-line steering this replaced.
   */
  private nextRouteStep(hero: UnitState, goal: Vec2): Vec2 {
    let route = this.routes.get(hero.id);
    const leg = route?.waypoints[route.index];

    // Stall detection. A plan can be valid and still not be walkable in
    // practice — a creep pack blocking a neck, or a corner the disc cannot
    // round — and without this the hero pushed into the obstruction forever
    // because the route never changed and so was never replanned.
    let stalled = false;
    if (route) {
      const moved = hypot(hero.pos.x - route.lastX, hero.pos.z - route.lastZ);
      if (moved < 0.02) route.stalled++;
      else {
        route.stalled = 0;
        route.retries = 0;
      }
      route.lastX = hero.pos.x;
      route.lastZ = hero.pos.z;
      // ~0.5 s at 30 Hz. Long enough not to fire on a single blocked tick.
      stalled = route.stalled > 15;
      // Con camino libre por delante lo que estorba son los cuerpos, y a través
      // de una horda se empuja: darlo por perdido a los dos segundos dejaba al
      // héroe parado en medio. Hasta cinco.
      if (stalled && route.stalled < 150 && leg && dist(hero.pos, leg) > FAR_LEG) {
        stalled = !this.paths.clear(hero.pos, leg, hero.radius);
      }
    }

    const stale =
      route === undefined ||
      dist2(route.goal, goal) > 1 ||
      // Off-route: shoved, dashed or dragged away from the leg being walked. The
      // distance is to the leg, not to its end: measured to the end, every leg
      // longer than twelve metres was planned again on every single tick.
      (leg !== undefined && strayed(hero.pos, route.waypoints[route.index - 1] ?? route.start, leg) > STRAY) ||
      stalled;

    if (stale) {
      // Give up rather than replan forever. Three failed attempts means the
      // goal is genuinely unreachable from here, and a hero that keeps
      // recomputing a route it cannot walk burns a frame budget doing nothing.
      const retries = stalled ? (route?.retries ?? 0) + 1 : 0;
      if (retries > 3) {
        heroOrders.delete(hero.id);
        this.routes.delete(hero.id);
        return { x: hero.pos.x, z: hero.pos.z };
      }

      const spot = { x: goal.x, z: goal.z };
      let waypoints = this.paths.to(hero.pos, spot, hero.radius, stalled);
      let climb = false;
      if (stalled && !(waypoints[0] && this.paths.clear(hero.pos, waypoints[0], hero.radius))) {
        const out = this.paths.rescue(hero.pos, spot, hero.radius);
        climb = out.length > 0;
        if (climb) waypoints = this.paths.reaching(spot, hero.radius, out);
      }
      // La de quien se ha quedado parado va casilla a casilla, que es la segura.
      if (!stalled) waypoints = this.paths.straighten(hero.pos, waypoints, hero.radius);
      route = {
        goal: spot,
        start: { x: hero.pos.x, z: hero.pos.z },
        waypoints,
        index: 0,
        stalled: 0,
        lastX: hero.pos.x,
        lastZ: hero.pos.z,
        retries,
        climb,
      };
      this.routes.set(hero.id, route);
    }

    // Advance past every waypoint already reached. A loop, not an `if`: the
    // simplifier leaves long legs and short ones, and a fast hero can clear
    // more than one short leg in a single tick.
    //
    // La esquina se ataja sólo si desde aquí se puede ir recto a lo siguiente.
    // Si no, se llega hasta el punto: atajando siempre, el héroe se quedaba
    // contra el escalón que la ruta rodeaba, se paraba solo a los dos segundos
    // y la orden se perdía. Pasaba junto al puesto de abajo y en la fuente.
    while (route!.index < route!.waypoints.length) {
      const left = dist(hero.pos, route!.waypoints[route!.index]!);
      if (left >= WAYPOINT_EPS) break;
      const next = route!.waypoints[route!.index + 1] ?? goal;
      if (left > 0.5 && !this.paths.clear(hero.pos, next, hero.radius)) break;
      route!.index++;
    }

    if (route!.climb && route!.index === 0) this.climber = hero.id;

    // Route exhausted (or empty because the goal was already this node): steer
    // at the order itself and let the arrival check end the order.
    if (route!.index >= route!.waypoints.length) {
      const chasing = heroOrders.get(hero.id)?.kind === 'attack';
      if (chasing || route!.waypoints.length === 0 || this.paths.clear(hero.pos, goal, hero.radius)) return goal;
      // Hasta aquí se llega; lo que falta es un escalón que no se sube. Se acaba
      // la orden en vez de andar dos segundos contra la piedra.
      heroOrders.delete(hero.id);
      this.routes.delete(hero.id);
      return { x: hero.pos.x, z: hero.pos.z };
    }
    return route!.waypoints[route!.index]!;
  }

  // ── Steering primitives ────────────────────────────────────────────────────

  private seek(unit: UnitState, goal: Vec2, step: number): void {
    const dx = goal.x - unit.pos.x;
    const dz = goal.z - unit.pos.z;
    const len = hypot(dx, dz) || 1;
    let vx = (dx / len) * unit.stats.moveSpeed;
    let vz = (dz / len) * unit.stats.moveSpeed;

    // Local avoidance: push away from crowded neighbours so a pack spreads out
    // along the lane instead of collapsing into one point.
    this.combat.spatial.query(unit.pos, unit.radius * 3.2, this.neighbours);
    let sx = 0;
    let sz = 0;
    for (const id of this.neighbours) {
      if (id === unit.id) continue;
      const other = this.units.get(id);
      if (!other || !other.alive) continue;
      const ox = unit.pos.x - other.pos.x;
      const oz = unit.pos.z - other.pos.z;
      const d2 = ox * ox + oz * oz;
      const want = unit.radius + other.radius;
      if (d2 > want * want || d2 < 1e-6) continue;
      const d = Math.sqrt(d2);
      const push = (want - d) / want;
      sx += (ox / d) * push;
      sz += (oz / d) * push;
    }
    vx += sx * SEPARATION;
    vz += sz * SEPARATION;

    const speed = hypot(vx, vz);
    const max = unit.stats.moveSpeed;
    if (speed > max) {
      vx = (vx / speed) * max;
      vz = (vz / speed) * max;
    }

    unit.vel.x = vx;
    unit.vel.z = vz;

    const nx = unit.pos.x + vx * step;
    const nz = unit.pos.z + vz * step;

    // Fliers are held to the ground rules too, which is not redundant with
    // walking the lane: steering and separation push a creep off the line
    // between two waypoints, and without this a flier drifts over the gorge on
    // every corner and rejoins further along. Following the lane only means
    // anything if the ground between the waypoints is respected.

    // Try the full step, then each axis alone, so a blocked diagonal slides
    // along the obstacle instead of stopping dead against it.
    if (this.canStand(unit, nx, nz)) {
      unit.pos.x = nx;
      unit.pos.z = nz;
    } else if (unit.kind === UnitKind.Hero && this.skirt(unit, nx, nz)) {
      // Ya se ha movido.
    } else if (this.canStand(unit, nx, unit.pos.z)) {
      unit.pos.x = nx;
    } else if (this.canStand(unit, unit.pos.x, nz)) {
      unit.pos.z = nz;
    }

    // A quien va a donde ya está no se le gira hacia ninguna parte.
    if (dx !== 0 || dz !== 0) this.face(unit, goal, step);
  }

  /**
   * El héroe que roza un edificio resbala por la pared, que es redonda. Paso a
   * paso por los ejes no se rodea un círculo: se quedaba medio segundo parado
   * contra el Núcleo.
   */
  private skirt(hero: UnitState, nx: number, nz: number): boolean {
    const wall = solidHit(nx, nz, hero.radius);
    if (!wall) return false;
    const ox = hero.pos.x - wall.cx;
    const oz = hero.pos.z - wall.cz;
    const from = hypot(ox, oz);
    if (from < 1e-4) return false;
    const mx = nx - hero.pos.x;
    const mz = nz - hero.pos.z;
    const side = oz * mx - ox * mz >= 0 ? 1 : -1;
    const run = hypot(mx, mz);
    // Por la tangente, y luego a la distancia justa de la pared.
    let x = ox + (oz / from) * side * run;
    let z = oz - (ox / from) * side * run;
    const reach = Math.max(from, wall.depth + hypot(nx - wall.cx, nz - wall.cz)) + 1e-3;
    const now = hypot(x, z);
    x = wall.cx + (x / now) * reach;
    z = wall.cz + (z / now) * reach;
    if (!this.canStand(hero, x, z)) return false;
    hero.pos.x = x;
    hero.pos.z = z;
    return true;
  }

  /**
   * Whether a unit may occupy a position.
   *
   * `isWalkable` alone was not enough: the map is terraced, and two adjacent
   * cells can both be walkable while a full cliff step separates them. That let
   * the hero walk straight up walls it should have had to go around. This also
   * gates on the height difference from where the unit currently stands, so a
   * ramp (a gradual rise) passes and a terrace edge does not.
   */
  private canStand(unit: UnitState, x: number, z: number): boolean {
    if (!this.terrain.isWalkable(x, z)) return false;

    // Los edificios, por el disco y no por la celda.
    //
    // `isWalkable` ya mira si el punto está dentro de un sólido, pero lo hace
    // sobre una rejilla de 4 m: una celda cuyo centro cae fuera del círculo
    // cuenta entera como pisable aunque medio edificio esté dentro. Medido el
    // 2026-12-10: con cuerpos sembrados alrededor de los edificios, 22 de 48
    // acabaron DENTRO del núcleo, de una tienda o de la fuente, y en una
    // oleada corriente también se metía alguno. Un cuerpo dentro de la columna
    // de piedra es un cuerpo que el jugador deja de ver, que es justo lo que
    // el dueño fotografió.
    //
    // Quien ya está dentro no queda encerrado: se le deja todo paso que le
    // saque, y sólo ése. Prohibírselo todo convertiría el bug en una estatua.
    const here = solidHit(unit.pos.x, unit.pos.z, unit.radius);
    const there = solidHit(x, z, unit.radius);
    if (there && (!here || there.depth >= here.depth)) return false;

    const dx = x - unit.pos.x;
    const dz = z - unit.pos.z;
    const run = hypot(dx, dz);
    if (run < 1e-4) return true;

    if (this.climber === unit.id || runtimeOf(unit.id)?.climb) return true;

    const rise = this.terrain.heightAt(x, z) - this.terrain.heightAt(unit.pos.x, unit.pos.z);
    // Climbing is limited; dropping is not — falling off a ledge is allowed.
    return rise / run <= MAX_SLOPE;
  }

  /**
   * Empuja hacia fuera a un cuerpo que ha acabado dentro de un edificio.
   *
   * Radialmente desde el centro del edificio, a su propia velocidad y nunca
   * más de medio metro por tick: desde fuera se ve a la criatura salir
   * andando de la piedra, que es feo pero honesto, en vez de aparecer de
   * golpe al otro lado.
   */
  private evictSolid(unit: UnitState, step: number): void {
    const hit = solidHit(unit.pos.x, unit.pos.z, unit.radius);
    if (!hit) {
      this.evictRock(unit, step);
      return;
    }
    let dx = unit.pos.x - hit.cx;
    let dz = unit.pos.z - hit.cz;
    const len = hypot(dx, dz);
    if (len < 1e-4) {
      // Justo en el centro: no hay dirección hacia fuera, así que se elige
      // una fija. Pasa una vez entre nunca y jamás, y sin esto sería una
      // división por cero.
      dx = 1;
      dz = 0;
    } else {
      dx /= len;
      dz /= len;
    }
    const push = Math.min(hit.depth, Math.max(0.1, unit.stats.moveSpeed * step), 0.5);
    unit.pos.x += dx * push;
    unit.pos.z += dz * push;
  }

  /**
   * Lo mismo para quien ha acabado dentro de un risco: un gancho que lo
   * arrastraba por encima y se ha soltado a medio camino, por ejemplo. Ahí
   * dentro `canStand` le niega todos los pasos, así que sin esto se quedaba de
   * estatua hasta el final, donde nadie lo alcanza.
   */
  private evictRock(unit: UnitState, step: number): void {
    if (unit.kind === UnitKind.Hero || this.terrain.isWalkable(unit.pos.x, unit.pos.z)) return;
    const out = nearestFooting(this.terrain, unit.pos, unit.radius);
    const dx = out.x - unit.pos.x;
    const dz = out.z - unit.pos.z;
    const len = hypot(dx, dz);
    if (len < 1e-4) return;
    const push = Math.min(len, Math.max(0.1, unit.stats.moveSpeed * step), 0.5);
    unit.pos.x += (dx / len) * push;
    unit.pos.z += (dz / len) * push;
  }

  private decelerate(unit: UnitState, step: number): void {
    unit.vel.x *= Math.max(0, 1 - 12 * step);
    unit.vel.z *= Math.max(0, 1 - 12 * step);
  }

  private face(unit: UnitState, at: Vec2, step: number): void {
    unit.facing = rotateToward(unit.facing, angleTo(unit.pos, at), 9 * step);
  }

}

/** Lo que hay de un sitio al tramo de `a` a `b`. */
function strayed(at: Vec2, a: Vec2, b: Vec2): number {
  const dx = b.x - a.x;
  const dz = b.z - a.z;
  const len2 = dx * dx + dz * dz;
  const t = len2 < 1e-6 ? 0 : Math.max(0, Math.min(1, ((at.x - a.x) * dx + (at.z - a.z) * dz) / len2));
  return hypot(at.x - (a.x + dx * t), at.z - (a.z + dz * t));
}

// ── Hero order queue ─────────────────────────────────────────────────────────

export type HeroOrder =
  | { kind: 'move'; pos: Vec2 }
  | { kind: 'attack'; targetId: number }
  /**
   * March toward `pos`, engaging anything hostile met on the way and resuming
   * once it is dead.
   *
   * Distinct from `move`, which only auto-acquires targets already inside
   * attack range: attack-move sweeps a wider radius and *stops* to fight, which
   * is the whole reason a player reaches for it — clearing a lane without
   * having to click each creep.
   */
  | { kind: 'attackMove'; pos: Vec2 };

/**
 * Orders live outside the unit table because they are input, not simulation
 * state: a replay re-issues them rather than restoring them.
 */
export const heroOrders = new Map<number, HeroOrder>();

export function issueOrder(heroId: number, order: HeroOrder): void {
  heroOrders.set(heroId, order);
}

export function clearOrders(): void {
  heroOrders.clear();
}

/** Convenience for the match module: is anything hostile still alive? */
export function countHostiles(units: UnitService): number {
  let n = 0;
  for (const unit of units.all()) {
    if (unit.alive && unit.faction === Faction.Hostile) n++;
  }
  return n;
}
