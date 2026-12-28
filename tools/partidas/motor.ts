/**
 * El juego entero, sin navegador.
 *
 * Monta exactamente los mismos módulos que `src/main.ts` en una partida de un
 * jugador --- el mismo `createGameplay`, el mismo motor a 30 Hz --- y sólo
 * cambia lo que dibuja: aquí no hay escena, ni sonido, ni pantalla. El terreno
 * sale del mismo `TerrainFieldData` y del mismo `overlay.json` que carga el
 * juego, así que las paredes, las cuestas y las piedras que tapan un disparo
 * son las de verdad.
 *
 * `node tools/partidas.mjs --contraste` comprueba que esto y el navegador
 * juegan la misma partida tic a tic. Si algún día no coinciden, nada de lo
 * medido aquí vale.
 */

import { Engine, createMatchState } from '@/core/engine';
import { TerrainKey, type TerrainService } from '@/core/services';
import { createGameplay, soloSetup, type Command, type GameplayBundle } from '@/gameplay';
import type { GameModule, HeroState, TeamId, Vec2 } from '@/core/contracts';
import { TerrainFieldData } from '@/world/field';
import { LANE_COUNT, MAP_HALF, lanePolyline } from '@/world/layout';
import { SIGHT_BLOCKERS, type MapOverlay } from '@/world/overlay';

const BLOCKER_CELL = 8;

export interface Partida {
  engine: Engine;
  g: GameplayBundle;
  terrain: TerrainService;
  hero: HeroState;
  /** Encarga una orden para el tic que viene, o para `dentroDe` tics después. */
  manda(cmd: Command, dentroDe?: number): void;
}

/** El mismo índice de coberturas que `TerrainModule.indexBlockers`. */
function coberturas(field: TerrainFieldData, overlay: MapOverlay): (x: number, z: number) => number {
  const grid = new Map<string, { x: number; z: number; r2: number; top: number }[]>();
  for (const prop of overlay.props) {
    const spec = SIGHT_BLOCKERS[prop.kind];
    if (!spec) continue;
    const r = spec.radius * prop.scale;
    const entry = {
      x: prop.x,
      z: prop.z,
      r2: r * r,
      top: field.heightAt(prop.x, prop.z) + spec.height * prop.scale,
    };
    for (let cx = Math.floor((prop.x - r) / BLOCKER_CELL); cx <= Math.floor((prop.x + r) / BLOCKER_CELL); cx++) {
      for (let cz = Math.floor((prop.z - r) / BLOCKER_CELL); cz <= Math.floor((prop.z + r) / BLOCKER_CELL); cz++) {
        const key = `${cx},${cz}`;
        const bucket = grid.get(key);
        if (bucket) bucket.push(entry);
        else grid.set(key, [entry]);
      }
    }
  }
  return (x, z) => {
    const bucket = grid.get(`${Math.floor(x / BLOCKER_CELL)},${Math.floor(z / BLOCKER_CELL)}`);
    if (!bucket) return 0;
    let top = 0;
    for (const b of bucket) {
      const dx = x - b.x;
      const dz = z - b.z;
      if (dx * dx + dz * dz <= b.r2 && b.top > top) top = b.top;
    }
    return top;
  };
}

/**
 * La semilla del suelo es otra que la de la partida: `src/main.ts` levanta el
 * terreno al arrancar, con 20260812, y sólo la dirección con `?seed=` la
 * cambia. Quien juega de verdad pisa siempre el mismo suelo.
 */
export const SUELO = 20260812;

export async function abrePartida(
  heroKey: string,
  seed: number,
  overlay: MapOverlay,
  suelo = SUELO,
  setup = soloSetup(heroKey, seed),
): Promise<Partida> {
  const match = createMatchState(seed, setup.mode);
  const nada = {} as never;
  const engine = new Engine({ scene: nada, camera: nada, renderer: nada, match, seed, present: () => {} });

  const field = new TerrainFieldData(suelo);
  if (Object.keys(overlay.terrain).length > 0) field.applyOverlay(overlay);
  const blockerTop = coberturas(field, overlay);
  const lanes = new Map<string, Vec2[]>();
  for (let route = 0; route < LANE_COUNT; route++) {
    lanes.set(`0:${route}`, lanePolyline(-1, route).map((p) => ({ x: p.x, z: p.z })));
    lanes.set(`1:${route}`, lanePolyline(1, route).map((p) => ({ x: p.x, z: p.z })));
  }
  const terrain: TerrainService = {
    heightAt: (x, z) => field.heightAt(x, z),
    normalAt: (_x, _z, out) => out,
    isWalkable: (x, z) => field.isWalkable(x, z),
    blockerTop,
    lanePath: (team: TeamId, lane: number) => lanes.get(`${team}:${lane}`) ?? [],
    bounds: { minX: -MAP_HALF, maxX: MAP_HALF, minZ: -MAP_HALF, maxZ: MAP_HALF },
  };
  const suelos: GameModule = {
    id: 'terrain',
    order: 100,
    init: (ctx) => ctx.services.register(TerrainKey, terrain),
  };
  engine.add(suelos);
  await engine.initAll();

  engine.resetSimulation(seed);
  const g = createGameplay(setup);
  for (const m of g.modules) await engine.addAndInit(m);

  return {
    engine,
    g,
    terrain,
    hero: g.match.playerHero!,
    manda: (cmd, dentroDe = 0) => g.commands.book(g.commands.nextTick + dentroDe, [{ slot: 0, cmd }]),
  };
}
