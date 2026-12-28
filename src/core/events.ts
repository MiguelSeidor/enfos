/**
 * Typed event bus. The only sanctioned channel between simulation and
 * presentation: gameplay emits, VFX/UI/audio listen. Listeners must never mutate
 * simulation state.
 */

import type { DamageType, DefId, EntityId, Level, TeamId, Vec2 } from './contracts';

export interface GameEvents {
  'match:start': { seed: number; mode: string };
  'match:end': { winner: TeamId | null };
  'match:phase': { phase: string; previous: string };

  'wave:announce': { wave: number; modifiers: DefId[]; isBoss: boolean; sudden: boolean };
  /**
   * The intermission has run out and the next wave is one instant away.
   *
   * Announced before anything of that wave exists, so a listener can still
   * stop the world (`holdWorld`) and be sure nothing has walked. The wave
   * module re-reads the hold right after announcing and waits if one was
   * taken, which is how the draft gets its moment without the wave module
   * needing to know the draft exists.
   *
   * Unlike `wave:clear`, this fires ONCE for the whole match: the countdown is
   * a single shared number, so this tick is the same tick on every machine.
   */
  'wave:imminent': { wave: number };
  'wave:start': { wave: number; enemyCount: number };
  /** One team emptied its side of this wave. The other may still be fighting. */
  'wave:clear': { wave: number; duration: number; team: TeamId };

  'unit:spawn': { id: EntityId; defId: DefId; pos: Vec2 };
  'unit:death': { id: EntityId; killerId: EntityId | null; pos: Vec2 };
  /**
   * A kill that paid out, with the corpse's position so the HUD can float the
   * reward over the body. Separate from `economy:gold`, which fires once per
   * hero when a creep dies unclaimed and carries no position.
   */
  'unit:bounty': { pos: Vec2; gold: number; xp: number; heroIds: EntityId[] };
  'unit:damage': {
    targetId: EntityId;
    sourceId: EntityId | null;
    amount: number;
    mitigated: number;
    type: DamageType;
    crit: boolean;
    pos: Vec2;
    /** The ability that dealt it, or null for an auto-attack. */
    abilityId: DefId | null;
  };
  'unit:heal': { targetId: EntityId; sourceId: EntityId | null; amount: number; pos: Vec2 };
  /** A physical attack was dodged. Carries no amount — nothing landed. */
  'unit:miss': { targetId: EntityId; sourceId: EntityId | null; pos: Vec2 };
  'unit:status': { targetId: EntityId; statusId: DefId; applied: boolean; stacks: number };
  'hero:levelUp': { id: EntityId; level: Level; milestone: boolean };
  'hero:xp': { id: EntityId; amount: number; total: number };
  'hero:abilityCast': { id: EntityId; abilityId: DefId; target: Vec2 | EntityId | null };
  'hero:abilityReady': { id: EntityId; abilityId: DefId };
  'hero:talentPicked': { id: EntityId; talentId: DefId; rank: number };
  /**
   * The Espejo roto fired: cast that ability again at the same target, for
   * free, at a fraction of its power.
   *
   * An event rather than a call because the draft module (260) runs before
   * the ability module (450) and importing one from the other would close a
   * cycle. The ability module listens and re-executes; nothing else may.
   */
  'draft:echo': { heroId: EntityId; index: number; scale: number };
  /** Una coraza ha absorbido un golpe, y si se ha roto con él. */
  'unit:ward': { targetId: EntityId; absorbed: number; broken: boolean; pos: Vec2 };
  'hero:itemBought': { id: EntityId; itemId: DefId; cost: number };
  /** A consumable was drunk from the inventory. */
  'hero:itemUsed': { id: EntityId; itemId: DefId };
  /** A fallen hero stood back up at the Core. */
  'hero:revive': { id: EntityId; pos: Vec2 };

  'economy:gold': { heroId: EntityId; delta: number; total: number; reason: string };
  'economy:influence': { heroId: EntityId; delta: number; total: number; reason: string };

  'sabotage:launched': { sabotageId: DefId; fromTeam: TeamId; toTeam: TeamId };
  'sabotage:resolved': { sabotageId: DefId; toTeam: TeamId };

  'core:leak': { team: TeamId; livesLeft: number; enemyDefId: DefId };
  'core:destroyed': { team: TeamId };

  /** A boss crossed a health threshold and entered a new stage. `phase` is 1-based. */
  'boss:phase': { id: EntityId; phase: number; healthFraction: number; announce: string };
  'boss:telegraph': { id: EntityId; abilityId: DefId; pos: Vec2; leadTime: number };

  /**
   * `followId` anchors the effect's ground shapes to a unit, so they ride it
   * instead of being painted where it stood. Only a standing aura needs this:
   * every other effect in the table is an event at a place, and an impact that
   * followed its victim would be wrong. Particles are never anchored -- sparks
   * left behind a running hero is what sparks do.
   */
  'vfx:request': {
    vfxId: DefId;
    pos: Vec2;
    scale?: number;
    rotation?: number;
    followId?: EntityId;
    /**
     * Whose effect this is, for the camera shake the spec may carry.
     *
     * Only the shake reads it: the shapes and particles are in the world and
     * everybody standing there should see them. The camera is not in the
     * world.
     */
    ownerId?: EntityId;
  };
  /**
   * Orbes que giran alrededor de un cuerpo, uno por acumulación.
   *
   * No es un efecto: es un ESTADO. Todo lo que hay en `vfx:request` ocurre y
   * se acaba --- un impacto, un anillo, una llamarada --- y por eso el motor
   * de efectos no sabe seguir a un cuerpo con nada que no sea una forma en el
   * suelo. Las cargas de Chispa no son ninguna de esas cosas: viven encima de
   * un monstruo que anda, duran hasta que descargan, y su número ES la
   * mecánica (tres orbes significa que el siguiente golpe descarga).
   *
   * Por eso van por su propio evento y no por `vfx:request`. El emisor repite
   * el recuento mientras la carga viva y manda `count: 0` cuando se gasta; el
   * módulo de efectos también suelta los orbes de un cuerpo que muere o que
   * deja de reafirmarse, así que un orbe no puede quedarse pegado para
   * siempre si alguien se olvida de apagarlo.
   */
  'vfx:orbs': { unitId: EntityId; count: number };
  'sfx:request': { sfxId: DefId; pos?: Vec2; volume?: number };
  /**
   * `team` narrows a shake to one side; `heroId` narrows it to one PLAYER.
   *
   * Team was not enough and the owner caught it: a relic is carried by one
   * hero, and in a two-player team the ally's bolts were rattling a camera
   * belonging to somebody who had not bought the thing. A shake is a report
   * on what just happened to YOU, so anything a single hero owns carries the
   * hero and not only the side.
   */
  'camera:shake': { intensity: number; duration: number; team?: TeamId; heroId?: EntityId };

  /**
   * A message for the player. With several players in one simulation most
   * messages concern one of them: `heroId` addresses a hero's owner, `team` a
   * whole team. Neither set means everyone.
   */
  'ui:notify': {
    text: string;
    severity: 'info' | 'warn' | 'danger' | 'reward';
    heroId?: EntityId;
    team?: TeamId;
    /** Es un "no se puede" a algo que el jugador acaba de pedir. */
    refused?: boolean;
  };
  'debug:log': { channel: string; message: string; data?: unknown };
}

export type Listener<T> = (payload: T) => void;

export class EventBus<Events extends object> {
  private readonly listeners = new Map<keyof Events, Set<Listener<never>>>();
  /** Events emitted during the current step, drained by presentation modules. */
  private readonly frameLog: { key: keyof Events; payload: unknown }[] = [];
  private recording = false;

  on<K extends keyof Events>(key: K, listener: Listener<Events[K]>): () => void {
    let set = this.listeners.get(key);
    if (!set) {
      set = new Set();
      this.listeners.set(key, set);
    }
    set.add(listener as Listener<never>);
    return () => {
      set!.delete(listener as Listener<never>);
    };
  }

  once<K extends keyof Events>(key: K, listener: Listener<Events[K]>): () => void {
    const off = this.on(key, (payload) => {
      off();
      listener(payload);
    });
    return off;
  }

  emit<K extends keyof Events>(key: K, payload: Events[K]): void {
    if (this.recording) this.frameLog.push({ key, payload });
    const set = this.listeners.get(key);
    if (!set) return;
    for (const listener of set) {
      (listener as Listener<Events[K]>)(payload);
    }
  }

  /** Enable capture for replay/telemetry tooling. */
  setRecording(on: boolean): void {
    this.recording = on;
    if (!on) this.frameLog.length = 0;
  }

  drainLog(): { key: keyof Events; payload: unknown }[] {
    const out = this.frameLog.slice();
    this.frameLog.length = 0;
    return out;
  }

  clear(): void {
    this.listeners.clear();
    this.frameLog.length = 0;
  }
}
