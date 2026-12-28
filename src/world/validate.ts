/**
 * World invariants, checked numerically. Owner: TERRAIN agent.
 *
 * GDD §5 makes two hard promises — the map is mirror-symmetric, and the enemy
 * route is traversable end to end. Both are structural properties of the field
 * build, but "structural" claims rot silently when someone tunes a noise
 * amplitude, so `TerrainModule` runs this under `?qa=1` and *fails the capture
 * harness* (console.error) on any violation. The numbers are also published on
 * `window.__TERRAIN_VALIDATION__` for the report loop to read.
 */

import { CELL, CELLS, LANDMARKS, LEVEL_STEP, MAP_HALF, PLAY_RADIUS, lanePolyline } from './layout';
import { insideSolid, type TerrainFieldData } from './field';
import { cos, hypot, sin } from '@/core/detmath';

export interface WorldValidation {
  ok: boolean;
  issues: string[];
  /** Max |heightAt(x,z) − heightAt(−x,z)| over the sampled grid. */
  symmetryMaxError: number;
  /** Worst height change per metre marched along the lane centreline. */
  maxLaneStepPerMetre: number;
  /** Fraction of lane samples on walkable cells (must be 1). */
  laneWalkableFraction: number;
  /** Landmarks reachable from the spawn portal over walkable cells. */
  reachableLandmarks: string[];
  /**
   * Casillas sin salida que `sealTraps` quitó de `walkable` al construir.
   *
   * No es un defecto: es el arreglo haciendo su trabajo, y por eso no suma al
   * recuento de problemas. Se publica porque el número dice algo que ninguna
   * otra cifra del informe dice --- cuánta superficie del mapa era una trampa
   * de un solo sentido. Si sube mucho después de tocar la elevación, el mapa
   * se está llenando de pozos, aunque ya nadie pueda caerse en ellos.
   */
  trappedCellsSealed: number;
  /**
   * Casillas transitables desde las que NO se llega al Núcleo, ya sellado el
   * mapa. Tiene que ser cero: si no lo es, `sealTraps` no está cerrando todo
   * lo que cree cerrar.
   */
  deadEndsRemaining: number;
  /**
   * Casillas transitables metidas en una ranura: el terreno de alrededor está
   * más de `SUNK_DEPTH` metros por encima en tres de los cuatro lados.
   *
   * Un cuerpo ahí anda por debajo del suelo que lo rodea y el acantilado de
   * delante lo tapa, que es lo que el dueño fotografió como *"un esqueleto
   * caminando bajo tierra hasta el Núcleo"*. No tienen por qué estar sin
   * salida --- un canal hundido puede llegar al Núcleo perfectamente --- así
   * que `sealTraps` no las toca y hacen falta estas dos cifras aparte.
   */
  sunkenCells: number;
  /** De ésas, las que además están en la ruta autorada de los creeps. */
  sunkenOnLane: number;
  /**
   * Casillas hundidas que `sealTraps` ya quitó del mapa.
   *
   * Es la cifra que dice si el arreglo cubre lo que el dueño fotografió. Si
   * `sunkenCells` sale cero y esta sale cero, el mapa nunca tuvo ranuras y lo
   * del esqueleto es otra cosa. Si sale cero y ésta no, las ranuras existían y
   * se han ido con el sellado.
   */
  sunkenSealed: number;
}

/**
 * Cuánto tiene que hundirse una casilla para que un cuerpo en ella se lea como
 * "bajo tierra". Un creep mide del orden de dos metros, así que con 2,2 el
 * terreno de al lado le tapa la cabeza.
 */
const SUNK_DEPTH = 2.2;

/** Mean top-surface height of a cell, from its four terrace corners. */
function cellMeanHeight(field: TerrainFieldData, c: number): number {
  const b = c * 4;
  return (
    ((field.corners[b]! + field.corners[b + 1]! + field.corners[b + 2]! + field.corners[b + 3]!) /
      4) *
    LEVEL_STEP
  );
}

/**
 * Is any cell on a ring around `(x, z)` reachable?
 *
 * Sixteen samples, which at the radii the landmarks use puts a point every
 * metre and a half or so -- fine enough that a gap in the ring would have to
 * be a genuine wall rather than a rounding artefact.
 */
function ringReachable(
  field: TerrainFieldData,
  reachable: Uint8Array,
  x: number,
  z: number,
  radius: number,
): boolean {
  for (let i = 0; i < 16; i++) {
    const a = (i / 16) * Math.PI * 2;
    const c = field.cellIndex(x + cos(a) * radius, z + sin(a) * radius);
    if (reachable[c]) return true;
  }
  return false;
}

export function validateWorld(field: TerrainFieldData): WorldValidation {
  const issues: string[] = [];

  // ── 1. Mirror symmetry of the walkable surface ────────────────────────────
  let symmetryMaxError = 0;
  for (let z = -PLAY_RADIUS; z <= PLAY_RADIUS; z += 2.5) {
    for (let x = 0.5; x <= PLAY_RADIUS; x += 2.5) {
      const d = Math.abs(field.heightAt(x, z) - field.heightAt(-x, z));
      if (d > symmetryMaxError) symmetryMaxError = d;
    }
  }
  if (symmetryMaxError > 1e-3) {
    issues.push(`symmetry broken: max height mismatch ${symmetryMaxError.toFixed(4)}m`);
  }

  // ── 2. Lane traversability, both teams ────────────────────────────────────
  let maxLaneStepPerMetre = 0;
  let laneSamples = 0;
  let laneWalkable = 0;
  for (const sign of [-1, 1] as const) {
    const path = lanePolyline(sign);
    let prevH = field.heightAt(path[0]!.x, path[0]!.z);
    for (let s = 0; s < path.length - 1; s++) {
      const a = path[s]!;
      const b = path[s + 1]!;
      const len = hypot(b.x - a.x, b.z - a.z);
      const steps = Math.max(1, Math.ceil(len));
      for (let k = 1; k <= steps; k++) {
        const t = k / steps;
        const x = a.x + (b.x - a.x) * t;
        const z = a.z + (b.z - a.z) * t;
        const h = field.heightAt(x, z);
        const step = Math.abs(h - prevH) / (len / steps);
        if (step > maxLaneStepPerMetre) maxLaneStepPerMetre = step;
        prevH = h;
        // The tail of every lane runs into the Core, and the Core is solid.
        // That is the footprint doing its job, not a hole in the route: a
        // creep stops and leaks at CORE_LEAK_RANGE, six metres out, and never
        // needs a step inside. Counting those samples as defects put eight
        // lines of red in the log at every single start, which is how a real
        // blockage gets missed later.
        if (insideSolid(x, z)) continue;
        laneSamples++;
        if (field.isWalkable(x, z)) laneWalkable++;
        else issues.push(`lane not walkable at (${x.toFixed(1)}, ${z.toFixed(1)})`);
      }
    }
  }
  const laneWalkableFraction = laneSamples === 0 ? 0 : laneWalkable / laneSamples;
  if (maxLaneStepPerMetre > 1.0) {
    issues.push(
      `lane crosses a step of ${maxLaneStepPerMetre.toFixed(2)}m/m — a cliff, not a ramp`,
    );
  }

  // ── 3. Landmark connectivity over walkable cells ──────────────────────────
  // BFS with a height-step gate: two adjacent walkable cells connect when their
  // terrace surfaces meet (ramps), not when a cliff separates them.
  const total = CELLS * CELLS;
  const reachable = new Uint8Array(total);
  const queue = new Int32Array(total);
  const spawn = LANDMARKS.find((l) => l.kind === 'spawnPortal')!;
  const startCell = field.cellIndex(-spawn.u, spawn.v);
  let qh = 0;
  let qt = 0;
  if (field.walkable[startCell]) {
    reachable[startCell] = 1;
    queue[qt++] = startCell;
  } else {
    issues.push('spawn portal pad is not walkable');
  }
  const MAX_STEP = 1.6; // metres; a full cliff step is LEVEL_STEP = 2.6
  while (qh < qt) {
    const c = queue[qh++]!;
    const i = c % CELLS;
    const j = (c / CELLS) | 0;
    const h = cellMeanHeight(field, c);
    const neigh = [
      i > 0 ? c - 1 : -1,
      i < CELLS - 1 ? c + 1 : -1,
      j > 0 ? c - CELLS : -1,
      j < CELLS - 1 ? c + CELLS : -1,
    ];
    for (const n of neigh) {
      if (n < 0 || reachable[n] || !field.walkable[n]) continue;
      if (Math.abs(cellMeanHeight(field, n) - h) > MAX_STEP) continue;
      reachable[n] = 1;
      queue[qt++] = n;
    }
  }

  const reachableLandmarks: string[] = [];
  for (const l of LANDMARKS) {
    for (const sign of [-1, 1] as const) {
      const name = `${l.kind}${sign < 0 ? '-' : '+'}`;
      // What has to be reachable is the APPROACH, not the middle.
      //
      // A structure with a footprint is solid at its centre on purpose — that
      // is what stops units walking through the Core and the shops — so a
      // flood fill can never arrive there and every one of them was reported
      // unreachable at every start. What a player actually needs is to get
      // within reach of the counter, so the test is a ring just outside the
      // footprint: if any cell of it is reachable, the landmark is.
      const ok = l.solid
        ? ringReachable(field, reachable, sign * l.u, l.v, l.solid + 1.5)
        : reachable[field.cellIndex(sign * l.u, l.v)] === 1;
      if (ok) {
        reachableLandmarks.push(name);
      } else if (sign < 0) {
        // Team + is a mirror copy; report the authored half once.
        issues.push(`landmark ${l.kind} unreachable from spawn portal`);
      }
    }
  }

  // ── 4. Landmark pads must be flat and at their authored level ─────────────
  for (const l of LANDMARKS) {
    if (l.kind === 'combatZone') continue;
    const lvl = field.levelAt(-l.u, l.v);
    if (lvl !== l.level) {
      issues.push(`landmark ${l.kind} pad level ${lvl}, authored ${l.level}`);
    }
    const slope = field.slopeAt(-l.u, l.v);
    if (slope > 0.2) {
      issues.push(`landmark ${l.kind} pad not flat (slope ${slope.toFixed(2)} rad)`);
    }
  }

  // ── 5. Nada transitable sin salida ────────────────────────────────────────
  //
  // Se corre sobre el mapa YA sellado, así que el número correcto es cero. No
  // comprueba que `sealTraps` hiciera algo --- eso lo dice `field.trapped` ---
  // sino que lo que dejó está cerrado de verdad.
  const escapes = field.escapeSet();
  let deadEndsRemaining = 0;
  for (let c = 0; c < total; c++) {
    if (field.walkable[c] && !escapes[c]) deadEndsRemaining++;
  }
  if (deadEndsRemaining > 0) {
    issues.push(`${deadEndsRemaining} walkable cells cannot reach either Core`);
  }

  // ── 6. Nada transitable hundido bajo el terreno de al lado ────────────────
  let sunkenCells = 0;
  let sunkenOnLane = 0;
  let sunkenSealed = 0;
  for (let c = 0; c < total; c++) {
    // Se miran las que quedan transitables Y las que el sellado se llevó: las
    // segundas ya no son transitables, y sin contarlas no se sabría si había
    // ranuras o no.
    const sealed = field.trappedMask[c] === 1;
    if (!field.walkable[c] && !sealed) continue;
    const i = c % CELLS;
    const j = (c / CELLS) | 0;
    const h = cellMeanHeight(field, c);
    let walls = 0;
    const neigh = [
      i > 0 ? c - 1 : -1,
      i < CELLS - 1 ? c + 1 : -1,
      j > 0 ? c - CELLS : -1,
      j < CELLS - 1 ? c + CELLS : -1,
    ];
    for (const n of neigh) {
      // El borde del mapa cuenta como pared: una casilla contra el borde está
      // tan encerrada como una contra un acantilado.
      if (n < 0 || cellMeanHeight(field, n) - h > SUNK_DEPTH) walls++;
    }
    if (walls < 3) continue;
    if (sealed) {
      sunkenSealed++;
      continue;
    }
    sunkenCells++;
    const x = -MAP_HALF + (i + 0.5) * CELL;
    const z = -MAP_HALF + (j + 0.5) * CELL;
    if (field.laneMask[c] > 0.5) {
      sunkenOnLane++;
      issues.push(`sunken lane cell at (${x.toFixed(0)}, ${z.toFixed(0)})`);
    }
  }

  return {
    ok: issues.length === 0,
    issues,
    symmetryMaxError,
    maxLaneStepPerMetre,
    laneWalkableFraction,
    reachableLandmarks,
    trappedCellsSealed: field.trapped,
    deadEndsRemaining,
    sunkenCells,
    sunkenOnLane,
    sunkenSealed,
  };
}
