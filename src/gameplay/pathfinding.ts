/**
 * Grid A* over the walkable surface. Owner: GAMEPLAY.
 *
 * ## Why this exists
 *
 * Heroes used to steer straight at the ordered position. On a terraced map that
 * is not a path: the seek vector pushes into a cliff, `canStand` refuses every
 * candidate step, and the hero grinds against the wall until the player gives a
 * different order. Ordering a move to the far side of the map did nothing at
 * all. This turns an order into a route the hero can actually walk.
 *
 * Creeps are deliberately **not** routed through here — they follow the authored
 * lane, which is the design (GDD §5) and costs nothing. A hundred agents
 * replanning would dominate the tick for a path that never changes.
 *
 * ## Shape of the search
 *
 * The grid is coarser than the terrain field. `NODE` is a bit under the hero's
 * diameter, which keeps the node count low enough to search the whole map
 * inside a frame while still fitting through the lane's narrowest neck. Costs
 * are integer-ish and the heuristic is octile distance, which is admissible for
 * 8-way movement and therefore yields optimal paths.
 *
 * Traversability uses the same rule the mover does — walkable, and the gradient
 * between two adjacent nodes within `maxSlope` — so a path is never returned
 * that `canStand` will then refuse step by step.
 */

import type { Vec2 } from '@/core/contracts';
import type { TerrainService } from '@/core/services';
import { hypot } from '@/core/detmath';
import { solidHit } from '@/world/field';

/** Node spacing in metres. */
const NODE = 2;
/**
 * Hard ceiling on nodes expanded per search.
 *
 * A full-map route is roughly 3,000 nodes; 20,000 leaves generous headroom for
 * a pathological case while bounding the worst frame. Exceeding it returns the
 * best partial route rather than nothing, so an unreachable click still walks
 * the hero as close as the terrain allows instead of freezing them.
 */
const MAX_EXPANSIONS = 20000;

/** Diagonal cost, for octile distance. */
const SQRT2 = Math.SQRT2;

/** Lo que avanza un cuerpo en un paso, a ojo: a 7 m/s son 0,23 m por tic. */
const STRIDE = 0.2;
/** Lo que se separa de los edificios una ruta recta: quien ataja una esquina no pisa la línea justa. */
const BERTH = 0.5;

/**
 * Las maneras de buscar camino, por orden. Se acepta la primera que lleva a la
 * meta y cuyo primer tramo se puede andar desde donde está de pie.
 *
 * - `relaxed`: sin pedir holgura. A quien han empujado contra un acantilado le
 *   vale más una salida estrecha que ninguna.
 * - `afoot`: la casilla mide 2 m y la búsqueda arranca de su centro, que puede
 *   estar al otro lado de un escalón del sitio que pisa el cuerpo. Medido el
 *   2026-12-24: 574 de 23.426 salidas no llevaban a ninguna parte, y Talon cae
 *   en ellas con su E. Se arranca de las casillas a las que se puede ir andando
 *   desde donde está.
 * - `fine`: toda la ruta mirada paso a paso, como la mira quien la anda, y no
 *   cada medio metro.
 */
interface Way {
  relaxed: boolean;
  afoot: boolean;
  fine: boolean;
}
const WAYS: readonly Way[] = [
  { relaxed: false, afoot: false, fine: false },
  { relaxed: false, afoot: true, fine: false },
  { relaxed: true, afoot: false, fine: false },
  { relaxed: true, afoot: true, fine: false },
];
/** Y cuando la ruta corriente ya se ha probado desde aquí y no se avanza. */
const STUCK_WAYS: readonly Way[] = [
  { relaxed: false, afoot: true, fine: true },
  { relaxed: true, afoot: true, fine: true },
  WAYS[1]!,
  WAYS[3]!,
  WAYS[0]!,
];

/**
 * Directions probed around a node to test that a body fits there.
 *
 * Cardinals only. A diagonal probe at the same radius lies further from the
 * centre than the disc actually reaches, so including them rejects corridors
 * that are genuinely wide enough.
 */
const CLEARANCE_PROBES: readonly (readonly [number, number])[] = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
];

/**
 * Las ocho vecinas de una casilla. El orden importa: de él sale qué ruta gana
 * entre dos igual de largas.
 */
const AROUND: readonly (readonly [number, number])[] = [
  [-1, -1],
  [0, -1],
  [1, -1],
  [-1, 0],
  [1, 0],
  [-1, 1],
  [0, 1],
  [1, 1],
];
/** Para cada diagonal, las dos rectas que tienen que estar libres también. */
const FLANKS: readonly (readonly [number, number] | null)[] = [[3, 1], null, [4, 1], null, null, [3, 6], null, [4, 6]];
/** De esta casilla aún no se ha mirado por dónde se sale. */
const UNSEEN = -1;

/**
 * Minimal binary heap keyed by f-score.
 *
 * A sorted array was the obvious first cut and profiled badly: the open set
 * reaches a few thousand entries on a cross-map route and `splice` on every
 * push made the search quadratic.
 */
class MinHeap {
  private readonly keys: number[] = [];
  private readonly values: number[] = [];

  get size(): number {
    return this.keys.length;
  }

  push(key: number, value: number): void {
    this.keys.push(key);
    this.values.push(value);
    let i = this.keys.length - 1;
    while (i > 0) {
      const parent = (i - 1) >> 1;
      if (this.keys[parent]! <= this.keys[i]!) break;
      this.swap(i, parent);
      i = parent;
    }
  }

  pop(): number {
    const top = this.values[0]!;
    const lastKey = this.keys.pop()!;
    const lastValue = this.values.pop()!;
    if (this.keys.length > 0) {
      this.keys[0] = lastKey;
      this.values[0] = lastValue;
      let i = 0;
      for (;;) {
        const l = i * 2 + 1;
        const r = l + 1;
        let smallest = i;
        if (l < this.keys.length && this.keys[l]! < this.keys[smallest]!) smallest = l;
        if (r < this.keys.length && this.keys[r]! < this.keys[smallest]!) smallest = r;
        if (smallest === i) break;
        this.swap(i, smallest);
        i = smallest;
      }
    }
    return top;
  }

  clear(): void {
    this.keys.length = 0;
    this.values.length = 0;
  }

  private swap(a: number, b: number): void {
    const k = this.keys[a]!;
    this.keys[a] = this.keys[b]!;
    this.keys[b] = k;
    const v = this.values[a]!;
    this.values[a] = this.values[b]!;
    this.values[b] = v;
  }
}

export class PathFinder {
  private readonly open = new MinHeap();
  /** Grid width in nodes. */
  private readonly span: number;
  /**
   * El cuaderno de la búsqueda, por casilla: lo que cuesta llegar, desde cuál y
   * si ya está cerrada. Sólo vale lo apuntado con el número de la búsqueda en
   * curso, y así no hay que borrar quince mil casillas para empezar otra.
   */
  private readonly cost: Float64Array;
  private readonly from: Int32Array;
  private readonly met: Int32Array;
  private readonly shut: Int32Array;
  private turn = 0;
  /**
   * Por dónde se sale de cada casilla, un bit por vecina.
   *
   * El suelo no cambia en toda la partida y la pregunta es cara: se hace una
   * vez. Sin esto, pinchar en un risco dejaba el juego parado hasta 0,6 s,
   * porque para saber que no hay camino hay que recorrer el mapa entero.
   * Medido el 2026-12-26.
   */
  private readonly exits = new Map<string, Int16Array>();

  constructor(
    private readonly terrain: TerrainService,
    private readonly halfExtent: number,
    private readonly maxSlope: number,
    /**
     * How much walkable room a node needs around it, in metres.
     *
     * The planner is a point search; the thing walking the path is a disc. A
     * route that threads the exact edge of a terrace is valid for a point and
     * impossible for a body — the mover's own `canStand` refuses the step as
     * soon as the unit's centre drifts a few centimetres toward the drop, and
     * the hero stops on a path the planner swore was fine. Requiring clearance
     * pushes routes off the lip.
     */
    private readonly clearance: number,
  ) {
    this.span = Math.ceil((halfExtent * 2) / NODE) + 1;
    const nodes = this.span * this.span;
    this.cost = new Float64Array(nodes);
    this.from = new Int32Array(nodes);
    this.met = new Int32Array(nodes);
    this.shut = new Int32Array(nodes);
  }

  /** Mira el suelo entero de antemano, para que no le toque a la primera orden. */
  survey(): void {
    for (const relaxed of [false, true]) {
      this.relaxed = relaxed;
      const exits = this.exitsTable();
      for (let iz = 0; iz < this.span; iz++) {
        for (let ix = 0; ix < this.span; ix++) {
          if (this.terrain.isWalkable(this.toWorld(ix), this.toWorld(iz))) this.exitsFrom(ix, iz, exits);
        }
      }
    }
    this.relaxed = false;
  }

  /** La tabla de salidas de esta manera de buscar. */
  private exitsTable(): Int16Array {
    const key = `${this.relaxed}${this.fine ? this.body : ''}`;
    let table = this.exits.get(key);
    if (!table) {
      table = new Int16Array(this.span * this.span).fill(UNSEEN);
      this.exits.set(key, table);
    }
    return table;
  }

  private exitsFrom(ix: number, iz: number, table: Int16Array): number {
    const node = this.pack(ix, iz);
    const known = table[node]!;
    if (known !== UNSEEN) return known;
    const x = this.toWorld(ix);
    const z = this.toWorld(iz);
    let steps = 0;
    for (let n = 0; n < 8; n++) {
      const nx = ix + AROUND[n]![0];
      const nz = iz + AROUND[n]![1];
      if (nx < 0 || nz < 0 || nx >= this.span || nz >= this.span) continue;
      if (this.canStep(x, z, this.toWorld(nx), this.toWorld(nz))) steps |= 1 << n;
    }
    // Diagonals may not cut a corner between two blocked orthogonals, or a unit
    // clips the inside edge of a cliff and the mover refuses the step the path
    // promised.
    let mask = steps;
    for (let n = 0; n < 8; n++) {
      const flank = FLANKS[n];
      if (flank && (!(steps & (1 << flank[0])) || !(steps & (1 << flank[1])))) mask &= ~(1 << n);
    }
    table[node] = mask;
    return mask;
  }

  /** Si a esta casilla se entra desde alguna de las de alrededor. */
  private enterable(ix: number, iz: number, exits: Int16Array): boolean {
    if (ix < 0 || iz < 0 || ix >= this.span || iz >= this.span) return false;
    for (let n = 0; n < 8; n++) {
      const nx = ix - AROUND[n]![0];
      const nz = iz - AROUND[n]![1];
      if (nx < 0 || nz < 0 || nx >= this.span || nz >= this.span) continue;
      if (!this.terrain.isWalkable(this.toWorld(nx), this.toWorld(nz))) continue;
      if (this.exitsFrom(nx, nz, exits) & (1 << n)) return true;
    }
    return false;
  }

  /**
   * La casilla desde la que se entra en un sitio: la suya o, si el centro de la
   * suya cae en piedra, una de las de alrededor.
   */
  approach(goal: Vec2, body: number): Vec2 | null {
    const exits = this.exitsTable();
    const gx = this.toIndex(goal.x);
    const gz = this.toIndex(goal.z);
    for (let n = -1; n < 8; n++) {
      const ix = gx + (n < 0 ? 0 : AROUND[n]![0]);
      const iz = gz + (n < 0 ? 0 : AROUND[n]![1]);
      const node = { x: this.toWorld(ix), z: this.toWorld(iz) };
      if (this.enterable(ix, iz, exits) && this.clear(node, goal, body)) return node;
    }
    return null;
  }

  /**
   * El sitio al que se puede ir más cerca de donde se ha pinchado: el mismo
   * punto, si vale. Pinchar en mitad de un risco o del río es querer ir al pie,
   * y pinchar en un edificio, a la pared por ese lado.
   */
  nearest(spot: Vec2, body: number): Vec2 {
    let goal = spot;
    const wall = solidHit(spot.x, spot.z, body);
    if (wall) {
      const dx = spot.x - wall.cx;
      const dz = spot.z - wall.cz;
      const deep = hypot(dx, dz);
      const out = deep < 1e-4 ? 1 : (deep + wall.depth + 0.02) / deep;
      goal = { x: wall.cx + dx * out, z: wall.cz + dz * out };
    }
    if (this.approach(goal, body)) return goal;

    const exits = this.exitsTable();
    const gx = this.toIndex(goal.x);
    const gz = this.toIndex(goal.z);
    let best: Vec2 | null = null;
    let far = Infinity;
    // Por anillos, y alguno más después de dar con uno: la esquina de un anillo
    // queda más lejos que el lado del siguiente.
    for (let r = 0, last = this.span; r <= last; r++) {
      for (let dz = -r; dz <= r; dz++) {
        for (let dx = -r; dx <= r; dx += Math.abs(dz) === r ? 1 : 2 * r) {
          const x = this.toWorld(gx + dx);
          const z = this.toWorld(gz + dz);
          const d = hypot(x - goal.x, z - goal.z);
          if (d >= far || !this.enterable(gx + dx, gz + dz, exits)) continue;
          far = d;
          best = { x, z };
          last = Math.min(last, Math.ceil((r + 1) * SQRT2));
        }
      }
    }
    return best ? this.toward(best, goal, body) : goal;
  }

  /** De un sitio hacia otro en línea recta, hasta donde se llega andando. */
  private toward(from: Vec2, to: Vec2, body: number): Vec2 {
    const steps = Math.ceil(hypot(to.x - from.x, to.z - from.z) / STRIDE);
    let at = from;
    for (let i = 1; i <= steps; i++) {
      const next = { x: from.x + ((to.x - from.x) * i) / steps, z: from.z + ((to.z - from.z) * i) / steps };
      if (!this.clear(at, next, body)) break;
      at = next;
    }
    return at;
  }

  /**
   * La misma ruta sin las esquinas que sobran: desde cada punto, recto al más
   * lejano al que se pueda ir andando con sitio de sobra.
   *
   * La rejilla sólo sabe ir en ocho direcciones. Medido el 2026-12-26: dos de
   * cada tres veces que se pinchaba en campo abierto el héroe salía torcido, y
   * andaba un 9 % de más.
   */
  straighten(start: Vec2, path: readonly Vec2[], body: number): Vec2[] {
    const out: Vec2[] = [];
    let at = start;
    let i = 0;
    while (i < path.length) {
      let j = path.length - 1;
      while (j > i && !this.roomy(at, path[j]!, body)) j--;
      at = path[j]!;
      out.push(at);
      i = j + 1;
    }
    return out;
  }

  /** Recto de un sitio a otro sin rozar una pared ni el borde de una terraza. */
  private roomy(from: Vec2, to: Vec2, body: number): boolean {
    if (!this.clear(from, to, body + BERTH)) return false;
    const steps = Math.ceil(hypot(to.x - from.x, to.z - from.z));
    // Junto a los extremos no se pide sitio: quien pincha pegado a una pared va a
    // la pared.
    for (let i = 2; i < steps - 1; i++) {
      const t = i / steps;
      if (!this.hasRoom(from.x + (to.x - from.x) * t, from.z + (to.z - from.z) * t)) return false;
    }
    return true;
  }

  private pack(ix: number, iz: number): number {
    return iz * this.span + ix;
  }

  private toIndex(v: number): number {
    return Math.round((v + this.halfExtent) / NODE);
  }

  private toWorld(i: number): number {
    return i * NODE - this.halfExtent;
  }

  /**
   * Same rule the mover applies, sampled along the leg.
   *
   * Endpoint-only testing is not equivalent and the difference is not subtle.
   * The height field is interpolated, so a 2 m leg that starts and ends on a
   * cliff face gains 2.6 m over 2 m — slope 1.3, correctly rejected — but a leg
   * that merely *crosses* the lip gains little end to end while passing through
   * a section far steeper than the cap. The planner approved those, the mover
   * refused them a fraction of a metre in, and the hero stopped dead partway
   * along a route the planner insisted was fine.
   *
   * `SAMPLE` is well under the mover's own step so the planner is never more
   * permissive than the thing that has to walk it.
   */
  /**
   * Is there room for a body of `clearance` radius centred here?
   *
   * Four cardinal probes, not eight: a diagonal probe at the same radius sits
   * further from the centre than the disc actually reaches, which rejects legal
   * corridors. Cardinals under-approximate slightly, which is the safe
   * direction for a test whose failure mode is a hero stuck against a wall.
   */
  private hasRoom(x: number, z: number): boolean {
    const r = this.clearance;
    if (r <= 0 || this.relaxed) return true;

    // Walkability is not enough, and assuming it was is what let routes hug the
    // shoulder of a ramp: the shoulder is perfectly walkable ground that
    // happens to sit a metre from a 2.8 m drop. The hero, steering at a
    // waypoint two nodes away, drifted onto it and then could not climb back,
    // because `canStand` rejects the gradient it was now facing. So the probes
    // check the gradient too, in both directions — the top of a cliff snags a
    // body as readily as the foot of one.
    const here = this.terrain.heightAt(x, z);
    const limit = this.maxSlope * r;
    for (const [dx, dz] of CLEARANCE_PROBES) {
      const px = x + dx * r;
      const pz = z + dz * r;
      if (!this.terrain.isWalkable(px, pz)) return false;
      if (Math.abs(this.terrain.heightAt(px, pz) - here) > limit) return false;
    }
    return true;
  }

  private canStep(fromX: number, fromZ: number, toX: number, toZ: number): boolean {
    if (!this.terrain.isWalkable(toX, toZ)) return false;
    // Los edificios por el disco, igual que el que va a andar la ruta.
    //
    // `isWalkable` los mira sobre una rejilla de 4 m y el que camina los mira
    // sobre su propio cuerpo (ver `canStand` en `movement.ts`). Mientras el
    // planificador fuera el más permisivo de los dos aprobaba rutas que rozan
    // la columna del núcleo, y el que las andaba se quedaba clavado a medio
    // metro de la pared: la misma pega que la nota de arriba cuenta de las
    // pendientes, con otra geometría.
    if (solidHit(toX, toZ, Math.max(this.clearance, 0.5))) return false;
    if (!this.hasRoom(toX, toZ)) return false;
    const run = hypot(toX - fromX, toZ - fromZ);
    if (run < 1e-4) return true;

    const steps = Math.max(1, Math.ceil(run / (this.fine ? STRIDE : 0.5)));
    let prevX = fromX;
    let prevZ = fromZ;
    let prevH = this.terrain.heightAt(fromX, fromZ);
    for (let i = 1; i <= steps; i++) {
      const t = i / steps;
      const x = fromX + (toX - fromX) * t;
      const z = fromZ + (toZ - fromZ) * t;
      if (!this.terrain.isWalkable(x, z)) return false;
      if (this.fine && solidHit(x, z, this.body)) return false;
      const h = this.terrain.heightAt(x, z);
      const subRun = hypot(x - prevX, z - prevZ);
      if (subRun > 1e-4 && (h - prevH) / subRun > this.maxSlope) return false;
      prevX = x;
      prevZ = z;
      prevH = h;
    }
    return true;
  }

  /**
   * Routes from `start` to `goal`.
   *
   * Returns waypoints in world space, excluding the start. An empty array means
   * the goal is the current node — the caller should simply not move.
   *
   * When the goal is unreachable the search still returns the route to whatever
   * it got closest to. A click on a cliff top should walk to the foot of the
   * cliff, not be silently discarded.
   *
   * `body` es el radio de quien la va a recorrer. `stuck`, que ya se ha probado
   * una ruta desde aquí y el cuerpo no avanza.
   */
  find(start: Vec2, goal: Vec2, body = 0.9, stuck = false): Vec2[] {
    let best: Vec2[] | null = null;
    this.body = body;
    for (const way of stuck ? STUCK_WAYS : WAYS) {
      this.relaxed = way.relaxed;
      this.fine = way.fine;
      const path = this.search(start, goal, way.afoot);
      this.relaxed = false;
      this.fine = false;
      const goes = this.leaves(start, goal, path);
      if (goes && (path.length === 0 || this.clear(start, path[0]!, body))) return path;
      if (!best || best.length === 0 || (goes && !this.leaves(start, goal, best))) best = path;
    }
    return best ?? [];
  }

  /**
   * La ruta hasta el punto exacto, con él al final. Si no se llega, hasta lo más
   * cerca que se pueda.
   */
  to(start: Vec2, goal: Vec2, body: number, stuck = false): Vec2[] {
    const door = this.approach(goal, body);
    const path = this.reaching(goal, body, this.find(start, door ?? goal, body, stuck));
    if (path[path.length - 1] === goal || !door || this.sameNode(door, goal)) return path;
    // Esa casilla da al punto pero no se llega a ella; puede que a otra sí.
    const other = this.reaching(goal, body, this.find(start, goal, body, stuck));
    return other[other.length - 1] === goal ? other : path;
  }

  /** Remata una ruta con el punto pinchado, si desde su final se puede ir andando. */
  reaching(goal: Vec2, body: number, path: Vec2[]): Vec2[] {
    const last = path[path.length - 1];
    if (last && this.clear(last, goal, body)) path.push(goal);
    return path;
  }

  private sameNode(a: Vec2, b: Vec2): boolean {
    return this.toIndex(a.x) === this.toIndex(b.x) && this.toIndex(a.z) === this.toIndex(b.z);
  }

  /**
   * La salida de quien ha ido a parar a un rincón del que no se sale andando,
   * casi siempre una tira de suelo al pie de un escalón más estrecha que una
   * casilla: la ruta desde la casilla buena más cercana, con ella la primera.
   * Para llegar a ella hay que trepar, y de eso se encarga quien anda.
   */
  rescue(start: Vec2, goal: Vec2, body: number): Vec2[] {
    const sx = this.toIndex(start.x);
    const sz = this.toIndex(start.z);
    const near: { x: number; z: number; far: number }[] = [];
    for (let dz = -3; dz <= 3; dz++) {
      for (let dx = -3; dx <= 3; dx++) {
        const x = this.toWorld(sx + dx);
        const z = this.toWorld(sz + dz);
        if (!this.terrain.isWalkable(x, z) || solidHit(x, z, body) || !this.hasRoom(x, z)) continue;
        near.push({ x, z, far: hypot(x - start.x, z - start.z) });
      }
    }
    near.sort((a, b) => a.far - b.far);
    for (const { x, z } of near.slice(0, 8)) {
      const node = { x, z };
      const path = this.search(node, goal);
      if (this.leaves(node, goal, path)) return [node, ...path];
    }
    return [];
  }

  /** ¿Puede un cuerpo ir andando en línea recta de un sitio a otro? */
  clear(from: Vec2, to: Vec2, body: number): boolean {
    const far = hypot(to.x - from.x, to.z - from.z);
    if (far < 1e-4) return true;
    const steps = Math.max(1, Math.ceil(far / STRIDE));
    const run = far / steps;
    let before = this.terrain.heightAt(from.x, from.z);
    for (let i = 1; i <= steps; i++) {
      const x = from.x + ((to.x - from.x) * i) / steps;
      const z = from.z + ((to.z - from.z) * i) / steps;
      if (!this.terrain.isWalkable(x, z) || solidHit(x, z, body)) return false;
      const h = this.terrain.heightAt(x, z);
      if ((h - before) / run > this.maxSlope) return false;
      before = h;
    }
    return true;
  }

  /**
   * Si la ruta lleva a alguna parte: a la meta, o lejos de aquí y al pie de
   * ella, que es lo que toca cuando se pincha en lo alto de un acantilado.
   */
  private leaves(start: Vec2, goal: Vec2, path: Vec2[]): boolean {
    const last = path[path.length - 1];
    // Sin puntos y en la misma casilla que la meta es que ya ha llegado.
    if (!last) return this.toIndex(start.x) === this.toIndex(goal.x) && this.toIndex(start.z) === this.toIndex(goal.z);
    if (this.toIndex(last.x) === this.toIndex(goal.x) && this.toIndex(last.z) === this.toIndex(goal.z)) return true;
    return (
      hypot(last.x - start.x, last.z - start.z) > 2 * NODE &&
      hypot(last.x - goal.x, last.z - goal.z) < 6 * NODE
    );
  }

  private relaxed = false;
  private fine = false;
  private body = 0.9;

  /**
   * `afoot`: en vez de salir del centro de la casilla donde está, sale de las
   * casillas de alrededor a las que se llega andando desde su sitio exacto.
   */
  private search(start: Vec2, goal: Vec2, afoot = false): Vec2[] {
    const sx = this.toIndex(start.x);
    const sz = this.toIndex(start.z);
    const gx = this.toIndex(goal.x);
    const gz = this.toIndex(goal.z);
    if (sx === gx && sz === gz) return [];

    this.open.clear();
    const { cost, from, met, shut } = this;
    const turn = ++this.turn;
    const exits = this.exitsTable();

    const startKey = this.pack(sx, sz);
    const goalKey = this.pack(gx, gz);
    met[startKey] = turn;
    cost[startKey] = 0;
    from[startKey] = -1;
    this.open.push(this.heuristic(sx, sz, gx, gz), startKey);

    // Tracked so an unreachable goal still produces useful movement.
    let bestKey = startKey;
    let bestH = this.heuristic(sx, sz, gx, gz);
    let expansions = 0;

    if (afoot) {
      this.open.clear();
      shut[startKey] = turn;
      for (let dz = -2; dz <= 2; dz++) {
        for (let dx = -2; dx <= 2; dx++) {
          const nx = sx + dx;
          const nz = sz + dz;
          if ((dx === 0 && dz === 0) || nx < 0 || nz < 0 || nx >= this.span || nz >= this.span) continue;
          const x = this.toWorld(nx);
          const z = this.toWorld(nz);
          if (!this.clear(start, { x, z }, this.body) || !this.hasRoom(x, z)) continue;
          const key = this.pack(nx, nz);
          const g = hypot(x - start.x, z - start.z);
          met[key] = turn;
          cost[key] = g;
          from[key] = startKey;
          const h = this.heuristic(nx, nz, gx, gz);
          if (h < bestH) {
            bestH = h;
            bestKey = key;
          }
          this.open.push(g + h, key);
        }
      }
    }

    while (this.open.size > 0 && expansions < MAX_EXPANSIONS) {
      const current = this.open.pop();
      if (current === goalKey) return this.reconstruct(current);
      if (shut[current] === turn) continue;
      shut[current] = turn;
      expansions++;

      const cx = current % this.span;
      const cz = (current - cx) / this.span;
      const g = cost[current]!;
      const ways = this.exitsFrom(cx, cz, exits);

      for (let n = 0; n < 8; n++) {
        if (!(ways & (1 << n))) continue;
        const nx = cx + AROUND[n]![0];
        const nz = cz + AROUND[n]![1];
        const neighbourKey = this.pack(nx, nz);
        if (shut[neighbourKey] === turn) continue;

        const tentative = g + (FLANKS[n] ? SQRT2 : 1) * NODE;
        if (met[neighbourKey] === turn && tentative >= cost[neighbourKey]!) continue;

        met[neighbourKey] = turn;
        cost[neighbourKey] = tentative;
        from[neighbourKey] = current;
        const h = this.heuristic(nx, nz, gx, gz);
        if (h < bestH) {
          bestH = h;
          bestKey = neighbourKey;
        }
        this.open.push(tentative + h, neighbourKey);
      }
    }

    return this.reconstruct(bestKey);
  }

  /** Octile distance: admissible for 8-way movement, so A* stays optimal. */
  private heuristic(ax: number, az: number, bx: number, bz: number): number {
    const dx = Math.abs(ax - bx);
    const dz = Math.abs(az - bz);
    return (Math.max(dx, dz) + (SQRT2 - 1) * Math.min(dx, dz)) * NODE;
  }

  /**
   * Walks `from` back to the start, then simplifies.
   *
   * Raw grid output is one waypoint every 2 m, most of them collinear. Dropping
   * the collinear ones cuts the list by an order of magnitude and, more
   * importantly, stops the hero from visibly stair-stepping along diagonals.
   */
  private reconstruct(endKey: number): Vec2[] {
    const keys: number[] = [endKey];
    let cursor = endKey;
    while (this.from[cursor]! >= 0) {
      cursor = this.from[cursor]!;
      keys.push(cursor);
    }
    keys.reverse();
    // Index 0 is the node the unit is standing on.
    keys.shift();

    const out: Vec2[] = [];
    let prevDx = NaN;
    let prevDz = NaN;
    let prevX = NaN;
    let prevZ = NaN;
    for (let i = 0; i < keys.length; i++) {
      const key = keys[i]!;
      const ix = key % this.span;
      const iz = (key - ix) / this.span;
      const x = this.toWorld(ix);
      const z = this.toWorld(iz);
      if (i > 0) {
        const dx = Math.sign(x - prevX);
        const dz = Math.sign(z - prevZ);
        if (dx === prevDx && dz === prevDz) {
          // Collinear with the previous leg: replace rather than append.
          out[out.length - 1] = { x, z };
          prevX = x;
          prevZ = z;
          continue;
        }
        prevDx = dx;
        prevDz = dz;
      }
      out.push({ x, z });
      prevX = x;
      prevZ = z;
    }
    return out;
  }
}
