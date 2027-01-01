/**
 * Bootstrap. Owner: architecture lead.
 *
 * Flow: boot → engine starts with the world already rendering → title screen
 * over the live scene on a slow camera orbit → player enters → HUD.
 *
 * Module registration order is authoritative: simulation modules (order < 800)
 * run before presentation modules. Subsystem agents register their module here
 * and nowhere else.
 */

import * as THREE from 'three';
import { Engine, createMatchState, SIM_STEP } from '@/core/engine';
import { NO_CARD_NOTICE, graphics, readGraphics } from '@/render/hardware';
import { RenderModule } from '@/render/renderer';
import { RtsCamera } from '@/render/camera';
import {
  createWorldModules,
  pickStructure,
  StructuresModule,
  type StructureHit,
} from '@/world';
import { createUnitModules } from '@/units';
import { SHOWCASE_ORIGIN } from '@/units/showcase';
import {
  createGameplay,
  issueOrder,
  soloSetup,
  teamSign,
  xpToNext,
  WAVES_TOTAL,
  HEROES,
  ABILITIES,
  type AbilityDef,
  type AbilityTarget,
  type Command,
  INVOCATIONS,
  INVOCATION_IDS,
  abilityRadius,
  abilityRange,
  type GameplayBundle,
  type InvocationId,
  duoSetup,
  type MatchSetup,
  DRAFT_CARDS,
  EVOLUTIONS,
  ELEMENT_CARD,
  REACTION_TABLE,
  RELIC_SLOTS,
  RELIC_DRAFT_EVERY_WAVES,
  OFFER_SIZE,
  requirementCards,
  requirementMet,
  requirementText,
  type DraftRequirement,
} from '@/gameplay';
import type { NetSession } from '@/net/session';
import { TargetingOverlay } from '@/ui/targeting';
import { installWorldGestures, prefersReducedMotion } from '@/ui/touch';
import { Lobby } from '@/ui/lobby';
import { HeroLook } from '@/ui/heroLook';
import { heroArtKey } from '@/ui/icons';
import { miSkin } from '@/units/skins';
import { HERO_KEYS, type WaitingPlayer } from '@/net/protocol';
import { loadResume, clearResume, markResync } from '@/net/resume';
import { NetOverlay } from '@/ui/netOverlay';
import { SoundGate } from '@/ui/soundGate';
import { playback } from '@/core/playback';
import { createVfxModules } from '@/vfx';
import { effectTuning, REDUCED_DENSITY } from '@/vfx/tuning';
import { AudioModule } from '@/audio/audio';
import { prepareImportedCharacters } from '@/units/build/importedCharacter';
import { preloadParts } from '@/units/build/parts';
import { preloadAuthored } from '@/units/build/authoredCharacter';
import { preloadProps } from '@/world/propGeometry';
import {
  HeroSelect,
  DraftSimulator,
  type HeroCard,
  type CommandSlot,
  type SimCard,
  type SimElement,
  type SimHero,
} from '@/ui';
import { LevelPanel } from '@/ui/levelPanel';
import { DraftPanel } from '@/ui/draft';
import { DraftShelf } from '@/ui/draftShelf';
import { isHostileTo } from '@/gameplay/combat';
import { draftCard } from '@/gameplay/draft';
import { T1_STOCK, T2_STOCK, SUMMON_COOLDOWN, SUMMON_COST } from '@/economy/items';
import type { ShopKind } from '@/economy/economy';
import { landmark, type LandmarkKind } from '@/world/layout';
import { runtimeOf } from '@/gameplay/units';
import { TerrainKey, RenderKey, UiKey, CombatKey } from '@/core/services';
import { UnitKind, type UnitState } from '@/core/contracts';
import { unirCifras } from '@/ui/cifras';
import {
  createUiRoot,
  createHudModel,
  installUiScaling,
  HudModule,
  TitleScreen,
  OptionsPanel,
} from '@/ui';

const TITLE = 'NÚCLEO ETERNO';
const SUBTITLE = 'Supervivencia de héroes · 60 oleadas';
const VERSION = 'Vertical slice · build de desarrollo';

const boot = document.getElementById('boot')!;
const bootBar = boot.querySelector('#boot-bar > i') as HTMLElement;
const bootLabel = document.getElementById('boot-label')!;

function setBootProgress(done: number, total: number, label: string): void {
  bootBar.style.width = `${Math.round((done / total) * 100)}%`;
  bootLabel.textContent = label;
}

async function main(): Promise<void> {
  const canvas = document.getElementById('viewport') as HTMLCanvasElement;
  const renderer = new THREE.WebGLRenderer({
    canvas,
    antialias: false, // SMAA runs in the composer
    powerPreference: 'high-performance',
    stencil: false,
    depth: true,
    alpha: false,
  });
  renderer.setSize(window.innerWidth, window.innerHeight, false);
  // Antes que nadie pregunte por la calidad con la que empezar.
  readGraphics(renderer.getContext());
  // Sin tarjeta, sólo cargar ya tarda medio minuto: se dice desde el principio.
  if (graphics.kind === 'software') {
    const note = document.createElement('div');
    note.id = 'boot-note';
    note.textContent = NO_CARD_NOTICE;
    boot.append(note);
  }

  const scene = new THREE.Scene();
  const rtsCamera = new RtsCamera(window.innerWidth / window.innerHeight);

  const params = new URLSearchParams(location.search);
  /**
   * The match seed, and why it is rolled rather than written down.
   *
   * It used to be `Number(params.get('seed') ?? 20260812)`: a constant. Every
   * match anybody ever played without typing `?seed=` into the address bar was
   * the SAME match -- the same wave composition, the same elite promotions,
   * and above all the same three cards on every draft table, because
   * `DraftModule.roll` derives the offer from `draft:<seed>:<hero>:<index>`.
   * The owner reported it from the other side: "SIEMPRE me salen las mismas
   * cartas/reliquias a elegir". He was right, and it was not the weighting.
   *
   * `?seed=N` still pins it, which is what the QA page, the determinism tests
   * and every measured run in docs/BALANCE_TORRETA.md depend on. Without the
   * parameter each match rolls its own, so losing and pressing play again is a
   * new game rather than the same one.
   */
  const pinnedSeed = params.has('seed') ? Number(params.get('seed')) : null;
  const rollSeed = (): number => pinnedSeed ?? (Math.floor(Math.random() * 0x7ffffffe) + 1);
  const seed = pinnedSeed ?? 20260812;
  const isQa = params.get('qa') === '1';
  /** Authoring mode: the map is loaded but no match is started. */
  const isEdit = params.has('edit');
  const showStats = params.get('stats') === '1';
  // Offline 2v2 with an idle team-mate, for looking at the parts of the HUD
  // that only appear when you have one. See `duoSetup`.
  const duo = params.get('duo') === '1';
  // The showcase is the character line-up used for art review. It is off by
  // default now that real waves populate the map; `?showcase=1` brings it back.
  const showcase = params.get('showcase') === '1';
  const heroKey = params.get('hero') ?? 'bulwark';
  const match = createMatchState(seed, '1v1');

  const renderModule = new RenderModule(renderer, scene, rtsCamera.camera);
  const uiRoot = createUiRoot();

  /**
   * Pause plate and its button.
   *
   * Built here rather than in the HUD module because pause is a *session*
   * concern, not a match one: it has to exist before a match starts and survive
   * a HUD rebuild. The engine already supported pausing (`setPaused` zeroes the
   * frame delta while still drawing), so this is only the surface for it.
   */
  const pauseOverlay = document.createElement('div');
  pauseOverlay.className = 'pause-overlay is-hidden';
  pauseOverlay.innerHTML =
    '<div class="pause-plate"><b>PAUSA</b><i>Espacio para continuar</i></div>';
  uiRoot.appendChild(pauseOverlay);

  const pauseButton = document.createElement('button');
  // Hidden until a match exists: on the title screen there is nothing to pause.
  pauseButton.className = 'pause-button is-hidden';
  pauseButton.title = 'Pausar (Espacio)';
  pauseButton.textContent = '❚❚';
  uiRoot.appendChild(pauseButton);

  /**
   * Settings, mid-match.
   *
   * The panel has existed for a long time and Escape has always opened it, but
   * a keyboard shortcut nobody is told about is not a feature -- the owner
   * asked for the button because there was no way to find the music volume
   * without leaving the match. The listener is attached further down, where
   * the panel it opens is actually built.
   */
  const settingsButton = document.createElement('button');
  settingsButton.className = 'pause-button settings-button is-hidden';
  settingsButton.title = 'Ajustes (Esc)';
  settingsButton.textContent = '⚙';
  uiRoot.appendChild(settingsButton);

  /**
   * Surrender, and the plate that asks whether the player means it.
   *
   * Conceding is a `forfeit` command like any other, so online it reaches every
   * machine on the same tick and the match ends the same way everywhere. The
   * confirmation is not ceremony: the button sits next to pause, and a match
   * thrown away by a misclick cannot be taken back.
   */
  const surrenderButton = document.createElement('button');
  surrenderButton.className = 'pause-button surrender-button is-hidden';
  surrenderButton.title = 'Rendirse';
  surrenderButton.textContent = '⚑';
  uiRoot.appendChild(surrenderButton);

  const surrenderOverlay = document.createElement('div');
  surrenderOverlay.className = 'pause-overlay is-hidden';
  surrenderOverlay.innerHTML =
    '<div class="pause-plate"><b>¿RENDIRSE?</b>' +
    '<i>Tu Núcleo caerá y perderás la partida</i>' +
    '<div class="pause-actions">' +
    '<button class="menu-btn is-compact is-danger" data-act="yes">Rendirse</button>' +
    '<button class="menu-btn is-compact" data-act="no">Seguir jugando</button>' +
    '</div></div>';
  uiRoot.appendChild(surrenderOverlay);

  const closeSurrender = (): void => surrenderOverlay.classList.add('is-hidden');
  surrenderButton.addEventListener('click', () => surrenderOverlay.classList.remove('is-hidden'));
  surrenderOverlay.addEventListener('click', (e) => {
    const act = (e.target as HTMLElement).dataset.act;
    // A click on the scrim itself backs out, like every other plate here.
    if (act === 'no' || e.target === surrenderOverlay) return closeSurrender();
    if (act !== 'yes') return;
    closeSurrender();
    sendCommand({ kind: 'forfeit' });
  });
  const netOverlay = new NetOverlay();
  uiRoot.appendChild(netOverlay.root);
  // Declared here, started once the audio module exists: the chip is the one
  // visible sign that the browser is still holding the sound back. The audio
  // module is built much later in this function, so the chip reads it through
  // a hook rather than capturing a module that does not exist yet.
  let audioState: () => string | null = () => null;
  const soundGate = new SoundGate({ state: () => audioState() });
  uiRoot.appendChild(soundGate.root);
  installUiScaling();

  const hudModel = createHudModel();
  seedDemoHud(hudModel);

  const engine = new Engine({
    scene,
    camera: rtsCamera.camera,
    renderer,
    match,
    seed,
    present: (alpha, dt) => renderModule.render(alpha, dt),
  });

  /**
   * What the hero has drafted, kept on screen while they play.
   *
   * Built here rather than beside the draft screen because the HUD needs it
   * when it builds its left column: the shelf goes UNDER the Core's health,
   * stacked, instead of floating over the one panel the player must never
   * lose sight of.
   */
  const draftShelf = new DraftShelf({
    holdings: () => {
      const h = gameplay?.match.playerHero;
      return h ? gameplay!.draft.holdings(h.id) : [];
    },
    evolutions: () => {
      const h = gameplay?.match.playerHero;
      return h ? gameplay!.draft.evolutionsOf(h.id) : [];
    },
  });

  const hudModule = new HudModule({
    mount: uiRoot,
    underCore: draftShelf.root,
    model: hudModel,
    showStats,
    statsSource: () => ({
      fps: engine.stats.fps,
      drawCalls: engine.stats.drawCalls,
      triangles: engine.stats.triangles,
    }),
    playerHeroId: () => gameplay?.match.playerHero?.id ?? null,
    localTeam: () => gameplay?.match.localTeam ?? 0,
    selectedUnitId: () => selectedUnit,
    pickedSummons: () => [...selectedSummons],
    hoveredUnitId: () => hoveredUnit,
    minimap: {
      onSeek: (pos) => {
        rtsCamera.follow(null);
        rtsCamera.setFocus(pos, false);
      },
      getView: () => ({
        focus: { x: rtsCamera.focus.x, z: rtsCamera.focus.z },
        // Half-height of the view where it meets the ground plane. Close enough
        // for a viewport box, and it costs nothing to compute.
        extent:
          rtsCamera.camera.position.distanceTo(rtsCamera.focus) *
          Math.tan((rtsCamera.camera.fov * Math.PI) / 360),
        yaw: rtsCamera.yawAngle,
      }),
    },
    useItem: (itemId) => sendCommand({ kind: 'use', itemId }),
    giveGold: (toId, amount) => sendCommand({ kind: 'giveGold', toId, amount }),
    giveItem: (toId, itemId) => sendCommand({ kind: 'giveItem', toId, itemId }),
    dropItem: (itemId) => sendCommand({ kind: 'drop', itemId }),
    command: (id) => {
      if (id === 'match.leave') {
        // A clean slate: every module, the server connection and the room go
        // with the page, so nothing from this match can leak into the next.
        net?.leave();
        location.reload();
        return;
      }
      const h = gameplay?.match.playerHero;
      if (!h) return;
      const ui = engine.ctx.services.get(UiKey);

      if (id === 'summon.hold') {
        summonOrder('hold');
        return;
      }
      if (id === 'summon.attack') {
        setAttackMove(true);
        return;
      }
      if (id === 'summon.release') {
        selectedSummons.clear();
        return;
      }
      if (id === 'hero.focus') {
        selectedSummons.clear();
        selectedUnit = null;
        rtsCamera.follow(h.id);
        return;
      }
      if (id === 'shop.sabotage') {
        requestShopOpen('sabotage');
        return;
      }
      if (id === 'shop.hero') {
        requestShopOpen('hero');
        return;
      }
      if (id === 'wave.advance') {
        sendCommand({ kind: 'advanceWave' });
        return;
      }
      if (id.startsWith('sell.')) {
        sendCommand({ kind: 'sell', itemId: id.slice(5) });
        return;
      }
      if (id === 'shop.close') {
        closeShop();
        // Focus returns to the hero: the camera follows again and the hero is
        // the selection, so the very next order goes to them rather than to
        // whatever the shop click left selected.
        selectedUnit = null;
        rtsCamera.follow(h.id);
        return;
      }
      if (id.startsWith('invoke.')) {
        // Through the command path like everything else, so it is deterministic
        // and crosses the network: a power that fires locally would desync.
        sendCommand({ kind: 'invoke', id: id.slice(7) as InvocationId });
        return;
      }
      // The conjuring is the one shop row that does not resolve on click: it
      // needs a spot, so the button arms the cursor and the ground click after
      // it carries the purchase.
      if (id === 'buy.sab.summon') {
        closeShop();
        beginSummon();
        return;
      }
      if (id.startsWith('buy.')) {
        // Refusals (no gold, full bag) come back from the simulation as a
        // message addressed to this player.
        sendCommand({ kind: 'buy', itemId: id.slice(4) });
        return;
      }
      if (id.startsWith('ability.')) {
        // Same path the QWER keys take, so a clicked ability and a pressed one
        // cannot diverge — an aimed one arms the cursor either way.
        beginCast(Number(id.slice(8)));
        return;
      }
      if (id === 'levelup') {
        levelPanel.open();
        return;
      }
      if (id === 'order.stop' || id === 'order.hold') {
        // Dropping the hero's order is the stop: movement reads `heroOrders`,
        // so no order leaves the hero standing where it is.
        sendCommand({ kind: 'stop' });
        selectedUnit = null;
        ui.notify(id === 'order.hold' ? 'Manteniendo posición' : 'Detenido', 'info');
        return;
      }
      if (id === 'order.attack') {
        ui.notify('Clic derecho sobre un enemigo para atacar', 'info');
      }
    },
  });

  // Gameplay cannot be built until a hero is chosen, so it joins the engine
  // after the title screen resolves. Everything below is null-guarded until then.
  let gameplay: GameplayBundle | null = null;
  /** The online session, while an online match is being played. */
  let net: NetSession | null = null;
  /** The most recent command any input produced. Read by the QA harness only. */
  let lastCommand: Command | null = null;
  /** True while the server is holding the clock for somebody's pause. */
  let netPaused = false;
  /** Whether that pause is this player's, and so theirs to lift. */
  let netPausedByMe = false;

  /**
   * Every player action that changes the match goes through here, and only
   * here. Solo, it is booked for the next tick; online, it is sent to the
   * server, which folds it into a turn every machine plays at the same tick.
   */
  const sendCommand = (cmd: Command): void => {
    if (!gameplay) return;
    // Kept only so automated input tests can read what an input aimed at,
    // rather than inferring it from where the hero ends up. A hero walks for
    // seconds and stops short of its destination by the arrival radius, so its
    // position answers "did it get there yet", not "where was it sent" - and
    // the two look identical when a test samples on a fixed timer.
    lastCommand = cmd;
    if (net) {
      // Orders given during a pause would all land on the tick play resumes,
      // firing as a burst nobody meant. Leaving is always allowed.
      if (netPaused && cmd.kind !== 'forfeit') return;
      net.send(cmd);
      return;
    }
    const { commands, match: m } = gameplay;
    commands.book(commands.nextTick, [{ slot: m.setup.localSlot, cmd }]);
  };

  /**
   * Los colores de cada jugador, por su asiento. Fuera de la simulación a
   * propósito: dos ordenadores tienen que hacer las mismas cuentas aunque uno
   * no haya podido pintar al otro.
   */
  const skins = new Map<string, string>();

  // Registration order does not matter; Engine sorts by `order`.
  for (const module of createWorldModules()) engine.add(module);
  for (const module of createUnitModules(
    showcase,
    () => gameplay?.match.localTeam ?? 0,
    (hero) => skins.get(hero.ownerId) ?? '',
  )) {
    engine.add(module);
  }
  for (const module of createVfxModules()) engine.add(module);
  engine.add(renderModule);
  engine.add(hudModule);
  const audio = new AudioModule({
    playerHeroId: () => gameplay?.match.playerHero?.id ?? null,
    inMatch: () => gameplay !== null,
    localTeam: () => gameplay?.match.localTeam ?? 0,
  });
  engine.add(audio);
  audioState = () => audio.state;
  soundGate.start();

  // Before initAll, not after: module init builds characters (the showcase does
  // it immediately), character building is synchronous, and a rigid part that
  // arrives late is simply absent from a mesh that has already been assembled
  // and, for creeps, baked into a VAT texture.
  await preloadParts();
  await preloadAuthored();
  // The KayKit dungeon props. Resolves even when the file is absent, so a
  // build without the pack falls back to the procedural shapes.
  await preloadProps();

  await engine.initAll(setBootProgress);

  // Bind any imported meshes to their rigs before a unit can spawn. Doing it
  // here rather than lazily keeps the cost at boot, where a pause is expected,
  // instead of on the frame a wave appears.
  bootLabel.textContent = 'Preparando personajes';
  await prepareImportedCharacters((id, ok) => {
    if (!ok) console.warn(`[boot] ${id}: no imported mesh, using procedural build`);
  });

  // Camera reads terrain height so it never clips into cliffs.
  const terrain = engine.ctx.services.get(TerrainKey);
  rtsCamera.setHeightSampler((x, z) => terrain.heightAt(x, z));
  rtsCamera.setLimits({ minX: -105, maxX: 105, minZ: -105, maxZ: 105 });

  // The title orbits the Core plateau; the hero spawns there once chosen.
  const coreLane = terrain.lanePath(0, 0);
  const menuFocus = coreLane.length > 0
    ? { x: coreLane[coreLane.length - 1]!.x, z: coreLane[coreLane.length - 1]!.z }
    : { x: SHOWCASE_ORIGIN.x, z: SHOWCASE_ORIGIN.z + 6 };
  rtsCamera.poseImmediate(menuFocus, 0.24, 0);

  // A finished match has no seat to come back to: a reload after the end
  // screen should land on the title, not try to rejoin.
  engine.ctx.bus.on('match:end', () => {
    if (net) clearResume();
    // Nothing left to concede or pause once the end screen is up.
    surrenderButton.classList.add('is-hidden');
    surrenderOverlay.classList.add('is-hidden');
    pauseButton.classList.add('is-hidden');
    settingsButton.classList.add('is-hidden');
  });

  /** Lo que diga Opciones. Se rellena al aplicarlas, más abajo. */
  let shakeEnabled = true;
  engine.ctx.bus.on('camera:shake', ({ intensity, duration, team, heroId }) => {
    if (playback.fastForward || !shakeEnabled) return;
    // A shake addressed to a team belongs to that team's screens only: the
    // rival's Core being hit must not rattle this player's camera.
    if (team !== undefined && gameplay && team !== gameplay.match.localTeam) return;
    // And one addressed to a hero belongs to that hero's player. A relic is
    // bought by one person; the ally beside them did not buy it and should not
    // feel it.
    if (heroId !== undefined && gameplay && heroId !== gameplay.match.playerHero?.id) return;
    rtsCamera.shake(intensity, duration);
  });

  /** -1 or +1: which half of the mirrored map is the local player's. */
  const homeSign = (): -1 | 1 => (gameplay ? teamSign(gameplay.match.localTeam) : -1);

  const centreOnHero = (): void => {
    const h = gameplay?.match.playerHero;
    if (!h) return;
    rtsCamera.setFocus({ x: h.pos.x, z: h.pos.z }, false);
    rtsCamera.follow(h.id);
  };

  /**
   * Attack-move: armed by A, consumed by the next click.
   *
   * Held here rather than inside `setupOrders` because both the keyboard and
   * the pointer need it, and the cursor has to reflect it — three consumers,
   * so it belongs to the scope that owns them all.
   */
  let attackMove = false;
  const setAttackMove = (on: boolean): void => {
    attackMove = on;
    // The sword cursor is the whole feedback: without it there is nothing on
    // screen saying the next click means something different.
    document.body.classList.toggle('is-attack-move', on);
  };

  /**
   * Aiming: armed by an aimed ability's key or button, consumed by the next
   * left click, cancelled by right click, Esc, or arming something else.
   *
   * Self-cast abilities never arm it — they fire on the press, as before.
   */
  /**
   * The armed cursor.
   *
   * `index` is an ability slot; `kind: 'summon'` is the conjuring bought from
   * the sabotage shop, which also wants a point on the ground and has no
   * ability behind it. One cursor rather than two, because the player can only
   * be pointing at one thing and Escape has to cancel whichever it is.
   */
  let aiming:
    | { kind: 'ability'; index: number; targeting: 'unit' | 'point'; onAlly: boolean }
    | { kind: 'summon'; targeting: 'point' }
    | null = null;
  const targetingOverlay = new TargetingOverlay(scene, (x, z) => terrain.heightAt(x, z));
  const cancelAim = (): void => {
    aiming = null;
    document.body.classList.remove('is-aiming');
    targetingOverlay.hide();
  };
  const beginCast = (index: number): void => {
    const h = gameplay?.match.playerHero;
    if (!gameplay || !h || !h.alive) return;
    const def = gameplay.abilities.abilitiesFor(h.defId)[index];
    if (!def) return;
    if (def.targeting === 'self') {
      cancelAim();
      sendCommand({ kind: 'cast', index, target: { kind: 'self' } });
      return;
    }
    // Refuse up front rather than arm a cursor for a spell that cannot fire:
    // aiming, clicking and only then hearing "not ready" wastes the player's
    // attention twice.
    const ui = engine.ctx.services.get(UiKey);
    if (gameplay.abilities.cooldownLeft(h.id, def.id) > 0) {
      ui.notify(`${def.name} aún no está lista`, 'warn');
      audio.play('ui.denied');
      return;
    }
    if (h.mana < def.manaCost) {
      ui.notify('Maná insuficiente', 'warn');
      audio.play('ui.denied');
      return;
    }
    setAttackMove(false);
    aiming = { kind: 'ability', index, targeting: def.targeting, onAlly: def.targets === 'ally' };
    document.body.classList.add('is-aiming');
    // The circle has to be the one the hero actually has, or an ability that
    // grew with level is aimed with the ring it had at level 1.
    const lvl = h.level ?? 1;
    targetingOverlay.show(
      def.targeting === 'point' ? abilityRadius(def, lvl) : 0,
      abilityRange(def, lvl),
    );
  };
  const commitAim = (target: AbilityTarget): void => {
    if (aiming?.kind === 'summon') {
      if (target.kind === 'point') sendCommand({ kind: 'summon', pos: target.pos });
    } else if (aiming) {
      sendCommand({ kind: 'cast', index: aiming.index, target });
    }
    cancelAim();
  };

  /**
   * Arms the cursor for a conjuring.
   *
   * The purchase is not made here: `summon` charges the influence when it
   * lands, so a player who arms the cursor and presses Escape has paid
   * nothing. The check below is only so the cursor is not armed for something
   * that cannot happen.
   */
  const beginSummon = (): void => {
    const h = gameplay?.match.playerHero;
    if (!gameplay || !h) return;
    const wait = gameplay.sabotage.summonCooldownLeft(h.id);
    if (wait > 0) {
      engine.ctx.services.get(UiKey).notify(`Aún no puedes convocar, faltan ${Math.ceil(wait)} s`, 'warn');
      audio.play('ui.denied');
      return;
    }
    if (h.influence < SUMMON_COST) {
      engine.ctx.services.get(UiKey).notify('Influencia insuficiente', 'warn');
      audio.play('ui.denied');
      return;
    }
    setAttackMove(false);
    aiming = { kind: 'summon', targeting: 'point' };
    document.body.classList.add('is-aiming');
    targetingOverlay.show(4, 0);
  };

  // Where the cursor meets the ground, found by marching the view ray over the
  // heightfield. Used every frame while aiming, where a mesh raycast against the
  // whole terrain would cost more than the rest of the frame's input handling.
  const aimRay = new THREE.Raycaster();
  const aimNdc = new THREE.Vector2();
  const pointer = { x: 0, y: 0, inside: false };
  const trackPointer = (e: PointerEvent): void => {
    pointer.x = e.clientX;
    pointer.y = e.clientY;
    pointer.inside = true;
  };
  window.addEventListener('pointermove', trackPointer);
  // Also on the way down: a finger has not moved anywhere when it lands, so
  // without this the targeting decal for an armed ability would still be
  // sitting wherever the last gesture left it at the moment of the press.
  window.addEventListener('pointerdown', trackPointer);
  const groundUnderPointer = (): { x: number; z: number } | null => {
    if (!pointer.inside) return null;
    aimNdc.set((pointer.x / window.innerWidth) * 2 - 1, -(pointer.y / window.innerHeight) * 2 + 1);
    aimRay.setFromCamera(aimNdc, rtsCamera.camera);
    const { origin: o, direction: d } = aimRay.ray;
    for (let t = 1; t < 420; t += 1) {
      if (o.y + d.y * t > terrain.heightAt(o.x + d.x * t, o.z + d.z * t)) continue;
      let lo = t - 1;
      let hi = t;
      for (let i = 0; i < 10; i++) {
        const mid = (lo + hi) * 0.5;
        if (o.y + d.y * mid > terrain.heightAt(o.x + d.x * mid, o.z + d.z * mid)) lo = mid;
        else hi = mid;
      }
      return { x: o.x + d.x * hi, z: o.z + d.z * hi };
    }
    return null;
  };
  engine.add({
    id: 'aiming',
    order: 855,
    init: () => {},
    update: () => {
      if (!aiming) return;
      const h = gameplay?.match.playerHero;
      // Una habilidad cae con el héroe; una convocatoria no lo necesita en pie.
      if (!h || (!h.alive && aiming.kind !== 'summon')) {
        cancelAim();
        return;
      }
      targetingOverlay.update(h.pos, aiming.targeting === 'point' ? groundUnderPointer() : null);
    },
  });

  const togglePause = (): void => {
    if (!gameplay) return;
    // Online the clock belongs to the server: ask it to stop for everyone
    // rather than freezing this machine while the rest keep playing. The plate
    // and the button follow the server's answer, in `watchSession`.
    if (net) {
      if (netPaused && !netPausedByMe) {
        engine.ctx.services.get(UiKey).notify('Solo quien ha pausado puede reanudar', 'warn');
        return;
      }
      net.setPaused(!netPaused);
      return;
    }
    engine.setPaused(!engine.isPaused);
    audio.setPaused(engine.isPaused);
    pauseOverlay.classList.toggle('is-hidden', !engine.isPaused);
    pauseButton.textContent = engine.isPaused ? '▶' : '❚❚';
    pauseButton.title = engine.isPaused ? 'Reanudar (Espacio)' : 'Pausar (Espacio)';
  };
  pauseButton.addEventListener('click', togglePause);
  // Clicking the plate itself resumes, which is what a player tries first.
  pauseOverlay.addEventListener('click', () => {
    if (engine.isPaused) togglePause();
  });

  setupInput(
    rtsCamera,
    centreOnHero,
    beginCast,
    (id) => sendCommand({ kind: 'invoke', id }),
    togglePause,
    (on) => {
      const next = on ?? !attackMove;
      if (next) cancelAim();
      setAttackMove(next);
    },
    () => attackMove,
    () => aiming !== null,
    cancelAim,
    () => requestShopOpen('sabotage'),
    () => {
      if (openShopKind === null) return false;
      closeShop();
      return true;
    },
    () => summonOrder('hold'),
    // Wrapped rather than passed by name: this call site runs before the two
    // are declared, and a closure defers the lookup to the keypress.
    (slot) => bindGroup(slot),
    (slot) => recallGroup(slot),
  );
  let selectedUnit: number | null = null;
  let hoveredUnit: number | null = null;
  /**
   * Conjured allies the player has picked out, in selection order.
   *
   * A set of ids rather than the units themselves: a summon can die or expire
   * between the drag that selected it and the order that moves it, and a stale
   * object would be an order sent to a corpse.
   */
  const selectedSummons = new Set<number>();
  /**
   * Control groups, on the digit keys.
   *
   * A slot stores WHAT the focus was, not a camera position and not a unit id
   * where an id would rot:
   *
   *  - the hero is `{ kind: 'hero' }`, resolved to whoever is the player's
   *    hero at the moment of recall, so the binding survives its death and
   *    the respawn that follows;
   *  - a shop is its kind, which is a fact about the map and cannot die;
   *  - a pack of conjured creeps is the list of ids, which is the one thing
   *    here that is genuinely mortal. Recall drops the dead; when the last of
   *    them is gone the slot goes with it.
   *
   * Recall opens the HUD and leaves the camera alone — a player who is
   * watching the rival's Core and presses 1 wants to see their hero's bars,
   * not to be yanked across the map. Pressing the key again, with that slot
   * already the focus, is what moves the view. This is the convention every
   * RTS uses and it beats a double-press window, which has to guess at how
   * fast the player's second press was.
   */
  type GroupFocus =
    | { kind: 'hero' }
    | { kind: 'shop'; shop: ShopKind }
    | { kind: 'summons'; ids: number[] };
  const groups = new Map<number, GroupFocus>();
  let activeGroup: number | null = null;

  /** Binds a digit to whatever the player is commanding right now. */
  const bindGroup = (slot: number): void => {
    const ui = engine.ctx.services.get(UiKey);
    let focus: GroupFocus;
    if (selectedSummons.size > 0) {
      focus = { kind: 'summons', ids: [...selectedSummons] };
    } else if (openShopKind !== null) {
      focus = { kind: 'shop', shop: openShopKind };
    } else {
      focus = { kind: 'hero' };
    }
    groups.set(slot, focus);
    activeGroup = slot;
    const what =
      focus.kind === 'hero'
        ? 'tu héroe'
        : focus.kind === 'shop'
          ? focus.shop === 'hero' ? 'la tienda de pertrechos (T1)' : 'la tienda de influencia (T2)'
          : `${focus.ids.length} convocados`;
    ui.notify(`${slot} — ${what}`, 'info');
  };

  /** Where a slot's focus stands, for the camera. Null if it has gone. */
  const groupAt = (focus: GroupFocus): { x: number; z: number } | null => {
    if (focus.kind === 'hero') {
      const h = gameplay?.match.playerHero;
      return h ? { x: h.pos.x, z: h.pos.z } : null;
    }
    if (focus.kind === 'shop') {
      const mark = landmark(focus.shop === 'hero' ? 'shopProgression' : 'shopSabotage');
      return { x: homeSign() * mark.u, z: mark.v };
    }
    let x = 0;
    let z = 0;
    let n = 0;
    for (const id of focus.ids) {
      const u = engine.ctx.match.units.get(id);
      if (!u?.alive) continue;
      x += u.pos.x;
      z += u.pos.z;
      n++;
    }
    return n > 0 ? { x: x / n, z: z / n } : null;
  };

  /**
   * Is this slot's focus ALREADY on screen?
   *
   * Se mira el estado de verdad, no un "cuál fue el último que toqué". La
   * diferencia no es académica: `bindGroup` dejaba el hueco marcado como el
   * activo, así que la primera pulsación del dígito después de asignarlo
   * caía en la rama de "ya es el foco" y lo único que hacía era mover la
   * cámara. El dueño lo contó tal cual el 12 de diciembre de 2026: Ctrl+1
   * sobre la tienda, luego 1, y la vista iba allí pero la tienda no se abría.
   */
  const groupShowing = (focus: GroupFocus): boolean => {
    if (focus.kind === 'shop') return openShopKind === focus.shop;
    if (focus.kind === 'summons') {
      if (openShopKind !== null) return false;
      if (selectedSummons.size !== focus.ids.length) return false;
      return focus.ids.every((id) => selectedSummons.has(id));
    }
    return openShopKind === null && selectedSummons.size === 0;
  };

  const recallGroup = (slot: number): void => {
    const focus = groups.get(slot);
    if (!focus) return;
    // A pack that has died or run out its minute takes its slot with it.
    if (focus.kind === 'summons') {
      const alive = focus.ids.filter((id) => engine.ctx.match.units.get(id)?.alive);
      if (alive.length === 0) {
        groups.delete(slot);
        if (activeGroup === slot) activeGroup = null;
        return;
      }
      focus.ids = alive;
    }

    // Already on screen: this press is the one that moves the view.
    if (groupShowing(focus)) {
      activeGroup = slot;
      const at = groupAt(focus);
      if (!at) return;
      if (focus.kind === 'hero' && gameplay?.match.playerHero) {
        rtsCamera.follow(gameplay.match.playerHero.id);
      } else {
        rtsCamera.follow(null);
        rtsCamera.setFocus(at, false);
      }
      return;
    }

    activeGroup = slot;
    selectedSummons.clear();
    if (focus.kind === 'summons') {
      for (const id of focus.ids) selectedSummons.add(id);
      closeShop();
    } else if (focus.kind === 'shop') {
      // El mostrador, abierto y con los precios a la vista. Comprar sigue
      // pidiendo estar al lado; mirar, no.
      requestShopOpen(focus.shop);
    } else {
      closeShop();
      selectedUnit = null;
    }
  };

  /** Sends the picked pack an order. Shared by the command card and the keys. */
  const summonOrder = (
    order: 'move' | 'attackMove' | 'attack' | 'hold',
    pos?: { x: number; z: number },
    targetId?: number,
  ): void => {
    const ids = [...selectedSummons].filter((id) => engine.ctx.match.units.get(id)?.alive);
    if (ids.length) sendCommand({ kind: 'herd', ids, order, pos, targetId });
  };
  /** Every conjured ally of the local team that is still standing. */
  const ownSummons = (): number[] => {
    if (!gameplay) return [];
    const team = gameplay.match.localTeam;
    const out: number[] = [];
    for (const unit of engine.ctx.match.units.values()) {
      if (!unit.alive || unit.team !== team) continue;
      if (runtimeOf(unit.id)?.allied) out.push(unit.id);
    }
    return out;
  };
  /** Set once the shop module is registered; clicking a shop calls it. */
  let requestShopOpen: (kind: ShopKind) => void = () => {};
  const worldPointer = setupOrders(
    engine,
    rtsCamera,
    scene,
    () => gameplay?.match.playerHero?.id ?? null,
    (id) => {
      selectedUnit = id;
    },
    (id) => {
      hoveredUnit = id;
    },
    (ground) => {
      // Clicking a shop building opens it, provided the hero is close enough —
      // the range check lives in the economy module, this only reports the click.
      const t1 = landmark('shopProgression');
      const t2 = landmark('shopSabotage');
      const sign = homeSign();
      // Matches the economy's own range check, so a click that opens the card
      // can never be one the economy then refuses to serve.
      const near = (l: { u: number; v: number }): boolean =>
        Math.hypot(ground.x - sign * l.u, ground.z - l.v) < 10;
      if (near(t1)) requestShopOpen('hero');
      else if (near(t2)) requestShopOpen('sabotage');
    },
    (pos) => hudModule.markMoveOrder(pos),
    (kind, sign) => {
      // Only the local player's half is usable: the mirrored site belongs to
      // the other team, and clicking it must not open their shop.
      if (sign !== homeSign()) return false;
      if (kind !== 'shopProgression' && kind !== 'shopSabotage') return false;
      requestShopOpen(kind === 'shopProgression' ? 'hero' : 'sabotage');
      return true;
    },
    (hit) => {
      const structures = engine.getModule('structures') as StructuresModule | undefined;
      structures?.setHighlight(hit && hit.sign === homeSign() ? hit.root : null);
    },
    () => attackMove,
    () => setAttackMove(false),
    (x, y) => hudModule.dropAt(x, y),
    {
      own: ownSummons,
      selected: () => [...selectedSummons],
      select: (ids) => {
        selectedSummons.clear();
        for (const id of ids) selectedSummons.add(id);
        // Picking units out is a change of focus, and the card follows the
        // focus. Without this a band drawn with a shop card open selected
        // creeps the player could not see they had selected.
        if (ids.length) closeShop();
      },
      order: summonOrder,
    },
    sendCommand,
    {
      active: () => aiming?.targeting ?? null,
      onAlly: () => aiming?.kind === 'ability' && aiming.onAlly,
      commit: commitAim,
      cancel: cancelAim,
    },
  );

  setupTouch(
    canvas,
    rtsCamera,
    worldPointer,
    (x, z) => terrain.heightAt(x, z),
    () => {
      // One short pulse when an order is actually booked, and nothing else.
      // Vibration is the only feedback a finger gets for a hit it is covering
      // with its own hand; anything longer than a tick reads as a malfunction,
      // and most desktop browsers and every iOS browser simply do not have it.
      try {
        navigator.vibrate?.(12);
      } catch {
        // Some browsers throw here when the page has no user activation yet.
      }
    },
  );

  // Slow orbit behind the title screen, cancelled the moment play begins.
  let orbiting = true;
  engine.add({
    id: 'camera',
    order: 850,
    init: () => {},
    update: (dt) => {
      if (orbiting) rtsCamera.rotateBy(dt * 0.06);
      rtsCamera.update(dt, gameplay?.match.playerHero?.pos);
    },
  });

  // Mirrors simulation state into the HUD model once per frame. Kept separate
  // from the HUD itself so the UI layer never reaches into gameplay.
  engine.add({
    id: 'hudSync',
    order: 860,
    init: () => {},
    update: () => {
      if (!gameplay) return;
      const h = gameplay.match.playerHero;
      const localTeam = gameplay.match.localTeam;
      const core = match.cores.find((c) => c.team === localTeam);
      hudModel.wave = match.wave;
      hudModel.waveTotal = WAVES_TOTAL;
      hudModel.countdown = gameplay.waves.countdown;
      hudModel.leftToWin = gameplay.waves.leftToWin;
      // Solo only, and only once the lane is actually empty. Both rules are
      // the wave module's; this only asks.
      hudModel.canAdvance =
        gameplay.match.setup.players.length === 1 && gameplay.waves.canSkip(localTeam);
      // 'victory' means some team won; whether that is this player is decided
      // here, from the winner, because every machine shares the same phase.
      hudModel.defeated =
        match.phase === 'defeat' || (match.phase === 'victory' && match.winner !== localTeam);
      hudModel.victorious = match.phase === 'victory' && match.winner === localTeam;
      hudModel.versus = gameplay.match.setup.players.length > 1;
      hudModel.endCause = gameplay.match.endCause;
      hudModel.sabotage = gameplay.sabotage.active().map((s) => ({
        name: s.name,
        against: s.team === localTeam,
        seconds: s.secondsLeft,
      }));
      if (core) {
        hudModel.coreLives = core.lives;
        hudModel.coreMaxLives = core.maxLives;
      }
      if (!h) return;
      const def = HEROES[h.defId];
      hudModel.heroName = def ? `${def.name}, ${def.title}` : h.defId;
      hudModel.heroArt = heroArtKey(h.defId, skins.get(h.ownerId));
      hudModel.invocations = gameplay.invocations.status(h.id);
      hudModel.level = h.level;
      hudModel.health = Math.max(0, h.health);
      hudModel.maxHealth = h.stats.maxHealth;
      hudModel.mana = h.mana;
      hudModel.maxMana = h.stats.maxMana;
      hudModel.xp = h.xp;
      hudModel.xpToNext = xpToNext(h.level);
      hudModel.gold = h.gold;
      hudModel.influence = h.influence;
      hudModel.reviveCountdown = gameplay.match.reviveCountdown;
      hudModel.inventory = gameplay.economy
        .inventory(h)
        .map(({ item, count }) => ({ name: item.name, icon: item.icon, count, itemId: item.id }));

      // Items on the field. Only this team's, and only while there are any:
      // the common case is none, and the HUD then draws nothing at all.
      hudModel.drops = [];
      for (const drop of gameplay.economy.drops) {
        if (drop.team !== h.team) continue;
        hudModel.drops.push({
          id: drop.id,
          name: gameplay.economy.nameOf(drop.itemId),
          pos: drop.pos,
          // The economy's own test, so a marker lighting up is a promise the
          // pick-up will keep.
          inRange: gameplay.economy.inReach(h, drop),
        });
      }

      // Team-mates, for the panel that hands them gold and items. Rebuilt per
      // frame rather than cached: it is at most three entries, and the HUD
      // compares the values it writes, so the cost is the allocation alone.
      hudModel.allies = [];
      for (const mate of match.heroes.values()) {
        if (mate.id === h.id || mate.team !== h.team) continue;
        const mateDef = HEROES[mate.defId];
        hudModel.allies.push({
          id: mate.id,
          name: mateDef ? mateDef.name : mate.defId,
          art: heroArtKey(mate.defId, skins.get(mate.ownerId)),
          health: Math.max(0, mate.health),
          maxHealth: mate.stats.maxHealth,
          alive: mate.alive,
        });
      }

      // Read from the resolved block, not from the base: this has to include
      // items and active buffs or the panel would contradict what the hero
      // actually hits for.
      hudModel.stats.attackDamage = h.stats.attackDamage;
      hudModel.stats.attackSpeed = h.stats.attackSpeed;
      hudModel.stats.armor = h.stats.armor;
      hudModel.stats.spellPower = h.stats.spellPower;
      hudModel.stats.moveSpeed = h.stats.moveSpeed;
      // Everything modifiers added: resolved minus base. Attribute points count
      // as bonus too — they are spent, not innate — which is why this is taken
      // against `baseStats` rather than against the level-1 block.
      hudModel.statBonus.attackDamage = h.stats.attackDamage - h.baseStats.attackDamage;
      hudModel.statBonus.attackSpeed = h.stats.attackSpeed - h.baseStats.attackSpeed;
      hudModel.statBonus.armor = h.stats.armor - h.baseStats.armor;
      hudModel.statBonus.spellPower = h.stats.spellPower - h.baseStats.spellPower;
      hudModel.statBonus.moveSpeed = h.stats.moveSpeed - h.baseStats.moveSpeed;
      const allocated = gameplay.progression.allocated(h.id);
      hudModel.attributes.power = allocated.power;
      hudModel.attributes.vitality = allocated.vitality;
      hudModel.attributes.focus = allocated.focus;
      hudModel.attributePoints = gameplay.progression.unspent(h.id);

      const defs = gameplay.abilities.abilitiesFor(h.defId);
      // Rebuild only when the ability set itself changes; the HUD compares by
      // key+icon, so mutating cooldowns in place avoids a DOM rebuild per frame.
      if (hudModel.abilities.length !== defs.length) {
        hudModel.abilities = defs.map((a) => ({
          key: a.key,
          name: `${a.name} — ${a.description}`,
          icon: a.icon,
          art: a.id,
          cooldown: a.cooldown,
          cooldownLeft: 0,
        }));
      }
      for (let i = 0; i < defs.length; i++) {
        hudModel.abilities[i]!.cooldownLeft = gameplay.abilities.cooldownLeft(h.id, defs[i]!.id);
      }

      // ── Command card: a shop's stock when one is open, the conjured pack's
      //    orders when one is picked out, the hero's orders otherwise. Rebuilt
      //    into the same array each tick; the HUD diffs by slot id and only
      //    touches the DOM when the set actually changes.
      const slots: CommandSlot[] = [];
      // Drop the dead before counting: a pack whose last member expired must
      // give the card back to the hero rather than hold an empty selection.
      for (const id of [...selectedSummons]) {
        if (!engine.ctx.match.units.get(id)?.alive) selectedSummons.delete(id);
      }
      // La nota es de la tienda; las demás cartas la apagan al entrar.
      hudModel.command.note = null;
      hudModel.command.shop = openShopKind !== null;
      if (openShopKind === null && selectedSummons.size > 0) {
        hudModel.command.title = `Convocados · ${selectedSummons.size}`;
        slots.push({
          id: 'summon.hold',
          kind: 'order',
          label: 'Mantener posición',
          icon: 'shield',
          hotkey: 'H',
          tooltip:
            'Se quedan donde están y pelean con lo que se les acerque, sin perseguir a nadie.',
        });
        slots.push({
          id: 'summon.attack',
          kind: 'order',
          label: 'Atacar en movimiento',
          icon: 'sword',
          hotkey: 'A',
          tooltip:
            'Marchan hasta donde señales peleando con lo que encuentren. ' +
            'Clic derecho sobre un enemigo los manda a por él; sobre el suelo, caminan sin buscar pelea.',
        });
        slots.push({
          id: 'summon.release',
          kind: 'order',
          label: 'Soltar',
          icon: 'close',
          tooltip: 'Deja de mandarlos y devuelve el clic derecho al héroe.',
        });
      } else if (openShopKind !== null) {
        const stock = openShopKind === 'hero' ? T1_STOCK : T2_STOCK;
        hudModel.command.title =
          openShopKind === 'hero' ? 'T1 · Pertrechos' : 'T2 · Sabotaje';
        // Bajo el título, no dentro: es la diferencia entre una carta que no
        // funciona y una carta que te dice por qué. Y el nombre del sitio no
        // cambia porque estés lejos.
        // Dos palabras: la línea es estrecha y cualquier frase se parte en
        // dos. El porqué entero lo lleva cada botón apagado en su aviso.
        hudModel.command.note = shopInReach ? null : 'Solo mirar';
        // First slot, not last: the card scrolls, and a close button that
        // scrolls out of reach is not a close button.
        slots.push({
          id: 'shop.close',
          kind: 'order',
          label: 'Cerrar tienda',
          icon: 'close',
          tooltip: 'Vuelve a las órdenes del héroe.',
        });
        // What the player is carrying, offered back at half price, ABOVE the
        // stock rather than below it.
        //
        // In the same card as the stock rather than in a panel of its own: the
        // counter is where you sell things, the card IS the counter, and a
        // second window would be a second thing to find. Only the hero shop --
        // the sabotage chamber sells actions, and an action that has already
        // been fired cannot be handed back.
        //
        // First because the card scrolls and the stock is two dozen rows long.
        // Below them, selling would be a feature you had to go looking for;
        // above, it is nine rows at most and it is what you came to the
        // counter carrying.
        if (openShopKind === 'hero') {
          for (const held of gameplay.economy.inventory(h)) {
            const refund = Math.floor(held.item.cost * 0.5);
            slots.push({
              id: `sell.${held.item.id}`,
              kind: 'sell',
              label: `Vender · ${held.item.name}`,
              icon: held.item.icon,
              art: held.item.id,
              tooltip:
                `Lo devuelves al mostrador por ${refund} de oro, la mitad de lo que costó.` +
                (held.count > 1 ? ` Llevas ${held.count}; se vende uno.` : ''),
              cost: refund,
              currency: 'gold',
              disabled: !shopInReach,
              reason: 'Acércate a la tienda',
            });
          }
        }
        for (const item of stock) {
          const purse = item.currency === 'gold' ? h.gold : h.influence;
          const held = gameplay.economy.owned(h, item.id);
          // Gear is unique, so an owned piece reads as owned rather than as
          // merely unaffordable — those are different reasons to grey out.
          const owned = item.kind === 'gear' && held > 0;
          const wait = item.id === 'sab.summon' ? gameplay.sabotage.summonCooldownLeft(h.id) : 0;
          const counterplay = 'counterplay' in item ? ` Contramedida: ${String(item.counterplay)}` : '';
          slots.push({
            id: `buy.${item.id}`,
            kind: 'item',
            label: item.name,
            icon: item.icon,
            art: item.id,
            tooltip: item.description + counterplay,
            cost: item.cost,
            currency: item.currency,
            cooldown: item.id === 'sab.summon' ? SUMMON_COOLDOWN : undefined,
            cooldownLeft: wait,
            // Never greyed out for want of a rival. A sabotage with nobody to
            // aim at refuses itself in `SabotageModule.launch`, before the
            // purchase is charged, and says so in its own words — which is
            // better than a dead button, because the player who presses it
            // learns what the thing needs.
            // Tres motivos distintos para estar apagado, y el jugador merece
            // saber cuál: ya lo llevas, no te llega, o estás lejos. Lejos va
            // primero porque es el único que se arregla andando.
            disabled: !shopInReach || owned || wait > 0 || purse < item.cost,
            reason: !shopInReach
              ? 'Acércate a la tienda para comprar'
              : owned
                ? 'Ya lo llevas'
                : `Te faltan ${Math.ceil(item.cost - purse)} de ${item.currency === 'influence' ? 'influencia' : 'oro'}`,
            highlight: owned,
          });
        }
      } else {
        hudModel.command.title = 'Órdenes';
        for (let i = 0; i < defs.length; i++) {
          const a = defs[i]!;
          slots.push({
            // Index, not id: `AbilityModule.request` is index-based.
            id: `ability.${i}`,
            kind: 'ability',
            label: a.name,
            icon: a.icon,
            art: a.id,
            // Description only. The tooltip renders `label` as its heading, so
            // prefixing the name here printed it twice.
            tooltip: a.description,
            hotkey: a.key,
            cooldown: a.cooldown,
            cooldownLeft: gameplay.abilities.cooldownLeft(h.id, a.id),
            manaCost: a.manaCost,
            aim: aimLabel(a),
            // Lit while its cursor is armed or the hero is walking in to cast
            // it, so the player can see which spell the next click belongs to.
            highlight:
              (aiming?.kind === 'ability' && aiming.index === i) ||
              gameplay.abilities.pendingCast(h.id) === i,
            // Not enough mana is a different refusal from being on cooldown,
            // and the button has to say which.
            disabled: !h.alive || h.mana < a.manaCost,
            reason: h.alive ? `Necesitas ${Math.ceil(a.manaCost - h.mana)} de maná más` : 'Tu héroe ha caído',
          });
        }
        // The player's own powers, in the same row as the kit.
        //
        // They used to sit under the purse as a pair of square buttons. They
        // are abilities from where the player stands -- aimed at nothing, on a
        // cooldown, fired under pressure -- so they belong where the hand
        // already is, and every hero gets the same two in the same place.
        for (const inv of gameplay.invocations.status(h.id)) {
          const running = inv.activeLeft > 0;
          slots.push({
            id: `invoke.${inv.id}`,
            kind: 'ability',
            label: inv.name,
            icon: inv.icon,
            art: `invoke.${inv.id}`,
            tooltip: `${inv.description} Cuesta ${inv.cost} de oro.`,
            hotkey: inv.key,
            // Shown as a cooldown so the card draws the same sweep it draws for
            // a spell; while the effect runs, the number counts that down
            // instead, because that is the deadline the player is playing to.
            cooldown: running ? INVOCATIONS[inv.id].duration : INVOCATIONS[inv.id].cooldown,
            cooldownLeft: running ? inv.activeLeft : inv.cooldownLeft,
            cost: inv.cost,
            currency: 'gold',
            highlight: running,
            // Con el héroe caído solo queda la tienda de sabotaje.
            disabled: !h.alive || inv.cooldownLeft > 0 || !inv.affordable,
            reason: !h.alive
              ? 'Tu héroe ha caído'
              : inv.cooldownLeft > 0
                ? 'Aún no está lista'
                : 'Oro insuficiente',
          });
        }
        // The yellow cross. Present always so the card's shape does not jump,
        // but only lit and clickable when there is something to spend.
        const unspent = gameplay.progression.unspent(h.id);
        slots.push({
          id: 'levelup',
          kind: 'levelup',
          label: 'Subir atributo',
          icon: 'plus',
          tooltip:
            unspent > 0
              ? `Tienes ${unspent} punto(s) sin repartir. Clic para abrir la ventana de atributos.`
              : 'Sube de nivel para ganar puntos de atributo.',
          disabled: unspent === 0,
          reason: 'Sin puntos que repartir',
          highlight: unspent > 0,
        });
        slots.push(
          { id: 'order.attack', kind: 'order', label: 'Atacar', icon: 'sword', hotkey: 'A',
            tooltip: 'Atacar — clic derecho sobre un enemigo' },
          { id: 'order.stop', kind: 'order', label: 'Detener', icon: 'stop', hotkey: 'S',
            tooltip: 'Detener — cancela la orden actual' },
          { id: 'order.hold', kind: 'order', label: 'Mantener posición', icon: 'shield', hotkey: 'H',
            tooltip: 'Mantener posición — no persigue objetivos' },
        );
      }
      hudModel.command.slots = slots;
    },
  });

  const onResize = (): void => {
    engine.ctx.services.get(RenderKey).resize(window.innerWidth, window.innerHeight);
  };
  window.addEventListener('resize', onResize);
  onResize();

  engine.start();

  boot.classList.add('hidden');
  setTimeout(() => boot.remove(), 600);

  /** Builds the match for the chosen hero and hands control to the player. */
  /**
   * Builds the match and hands control to the player.
   *
   * A hero key starts a solo match; a `MatchSetup` with a session starts an
   * online one. Either way the simulation is reset to tick 0 with the match's
   * seed and held still while the modules initialise: `addAndInit` awaits, and
   * a frame that simulated a half-built match would put this machine a tick
   * ahead of every other one before the match had even begun.
   */
  const startMatch = async (arg: string | MatchSetup, session: NetSession | null = null): Promise<void> => {
    if (gameplay) return;
    const setup = typeof arg === 'string' ? soloSetup(HEROES[arg] ? arg : 'bulwark', rollSeed()) : arg;
    for (const p of setup.players) {
      const skin = (setup.online ? p.skin : p.slot === setup.localSlot ? miSkin(p.heroKey) : '') ?? '';
      skins.set(`slot:${p.slot}`, skin);
      heroLook.retrata(p.heroKey, skin);
    }
    heroLook.cierraEscena();
    engine.setStepLimit(0);
    engine.resetSimulation(setup.seed);
    match.mode = setup.mode;
    net = session;
    gameplay = createGameplay(setup);
    for (const module of gameplay.modules) await engine.addAndInit(module);
    hudModule.setHomeTeam(gameplay.match.localTeam);
    if (session) {
      watchSession(session);
      session.begin(engine, gameplay.commands);
    } else {
      engine.setStepLimit(Infinity);
    }

    orbiting = false;
    title.hide();
    hudModule.show();
    pauseButton.classList.remove('is-hidden');
    settingsButton.classList.remove('is-hidden');
    surrenderButton.classList.remove('is-hidden');

    const h = gameplay.match.playerHero;
    // Zoomed in close on the hero so the player can actually see who they are
    // playing, and following so they do not lose them on the first pan.
    if (h) {
      rtsCamera.poseImmediate({ x: h.pos.x, z: h.pos.z }, 0.12, 0);
      rtsCamera.follow(h.id);
    } else {
      rtsCamera.poseImmediate(menuFocus, 0.3, 0);
    }

    engine.ctx.services
      .get(UiKey)
      .notify('Clic derecho para mover · la primera oleada se acerca', 'info');
  };

  /**
   * Shows what the network is doing while it stops play: a rival who dropped,
   * this client reconnecting, or a rejoin replaying the match. Toasts mark the
   * moments a rival drops and comes back.
   */
  const watchSession = (session: NetSession): void => {
    const ui = engine.ctx.services.get(UiKey);
    const toMenu = { label: 'Volver al menú', run: () => { session.leave(); location.reload(); } };
    let waitingOn = new Map<number, string>();
    let selfState: 'ok' | 'lost' | 'catchingUp' = 'ok';
    let lastWaiting: WaitingPlayer[] = [];

    const render = (): void => {
      if (selfState !== 'ok') return;
      const others = lastWaiting.filter((p) => p.slot !== session.setup.localSlot);
      const away = others.find((p) => p.reason === 'disconnected');
      const loading = others.find((p) => p.reason === 'loading');
      // A pause stops the match for everyone, so it is shown to everyone —
      // with the button only on the plate of whoever called it.
      const paused = lastWaiting.find((p) => p.reason === 'paused');
      netPaused = paused !== undefined;
      netPausedByMe = paused?.slot === session.setup.localSlot;
      audio.setPaused(netPaused);
      pauseButton.textContent = netPaused ? '▶' : '❚❚';
      // The very first wait — everyone building the match — is too short to
      // be worth a plate; only waits after play has begun are shown. A
      // disconnect outranks a pause: it is the one with a deadline.
      if (away) {
        const s = Math.max(0, away.secondsLeft);
        netOverlay.show(
          `ESPERANDO A ${away.name.toUpperCase()}`,
          `Se ha desconectado · pierde la partida si no vuelve en ${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`,
        );
      } else if (loading && session.turn > 0) {
        netOverlay.show(`${loading.name.toUpperCase()} VUELVE`, 'Se ha reconectado y se está poniendo al día…');
      } else if (paused) {
        const s = Math.max(0, paused.secondsLeft);
        const clock = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
        const mine = paused.slot === session.setup.localSlot;
        netOverlay.show(
          'PAUSA',
          mine
            ? `Has pausado la partida · se reanuda sola en ${clock}`
            : `${paused.name} ha pausado la partida · ${clock}`,
          mine ? { action: { label: 'Reanudar', run: () => session.setPaused(false) } } : {},
        );
      } else {
        netOverlay.hide();
      }
    };

    session.events = {
      onWaiting: (players) => {
        lastWaiting = players;
        const now = new Map<number, string>();
        for (const p of players) {
          if (p.reason === 'disconnected' && p.slot !== session.setup.localSlot) now.set(p.slot, p.name);
        }
        for (const [slot, name] of now) if (!waitingOn.has(slot)) ui.notify(`${name} se ha desconectado`, 'danger');
        for (const [slot, name] of waitingOn) if (!now.has(slot)) ui.notify(`${name} ha vuelto a la partida`, 'reward');
        waitingOn = now;
        render();
      },
      onConnectionLost: (attempt) => {
        selfState = 'lost';
        netOverlay.show('CONEXIÓN PERDIDA', `Reconectando con el servidor… (intento ${attempt})`, { action: toMenu });
      },
      onReconnected: () => {
        selfState = 'ok';
        ui.notify('Conexión recuperada', 'reward');
        render();
      },
      onReconnectFailed: (reason) => {
        selfState = 'lost';
        netOverlay.show('NO SE PUDO RECONECTAR', reason, { action: toMenu });
      },
      onCatchUp: (progress) => {
        if (progress >= 1) {
          selfState = 'ok';
          render();
          return;
        }
        selfState = 'catchingUp';
        netOverlay.show('VOLVIENDO A LA PARTIDA', 'Recuperando lo que ha pasado mientras no estabas…', { progress });
      },
      onPlayerLeft: (name) => ui.notify(`${name} ha abandonado la partida`, 'warn'),
      onPaused: ({ slot, name, paused }) => {
        if (slot === session.setup.localSlot) return;
        ui.notify(paused ? `${name} ha pausado la partida` : `${name} ha reanudado la partida`, 'info');
      },
      onResync: ({ tick, mine, attempt }) => {
        console.warn(`[net] resync at tick ${tick} (attempt ${attempt}, mine: ${mine})`);
        if (!mine) {
          ui.notify('Un jugador se ha desincronizado · recuperando', 'warn');
          return;
        }
        selfState = 'catchingUp';
        netOverlay.show('RESINCRONIZANDO', 'Tu partida se había desviado · recuperándola desde el último punto común');
        // The seat token stays — it is what gets this player their hero back —
        // and the flag tells the rejoin to start from the last state every
        // machine agreed on, not from this browser's newest one.
        markResync();
        window.setTimeout(() => location.reload(), 600);
      },
      onDesync: (tick) => {
        console.error(`[net] desync at tick ${tick}`);
        selfState = 'lost';
        netOverlay.show(
          'PARTIDA DESINCRONIZADA',
          'Las máquinas dejaron de calcular la misma partida y no se ha podido recuperar',
          { action: toMenu },
        );
      },
    };
  };

  /** Which shop's stock the command card is showing, or null for hero orders. */
  let openShopKind: 'hero' | 'sabotage' | null = null;

  /**
   * Whether the hero is close enough to actually BUY from the open shop.
   *
   * Mirar y comprar son dos cosas distintas. El mostrador se abre desde donde
   * sea --- el jugador quiere ver qué hay y lo que cuesta antes de cruzar el
   * mapa --- pero el dinero sólo cambia de manos al lado del edificio. Esto
   * es lo que pidió el dueño el 12 de diciembre de 2026 y lo que el módulo
   * de economía ya imponía por su cuenta: `economy.buy` rechaza una compra
   * lejana con "Acércate a la tienda", así que enseñar la carta de lejos no
   * puede colar una compra.
   */
  let shopInReach = false;

  // The shop opens only when the player asks for it, and stays open until the
  // player closes it. Opening on proximity alone popped the panel open the
  // instant the match started, because the hero spawns on the base terrace
  // next to T1.
  //
  // "Open" now means the command card switches to the shop's stock rather than
  // a list panel appearing: a scrolling list of rows is a menu, and this is an
  // RTS — stock belongs in the same grid the hero's orders use.
  //
  // Walking away USED to close it. Ya no: alejarse apaga los botones y lo dice
  // en el título, pero deja la lista a la vista. Cerrar la carta al dar un
  // paso convertía el escaparate en algo que sólo se podía leer pegado al
  // mostrador, y los precios son justo lo que hay que saber ANTES de ir.
  //
  // Which shop was asked for is remembered, rather than re-derived from where
  // the hero stands: sabotage is usable from anywhere now, and deriving it
  // would open the hero shop instead whenever the player happened to be
  // standing at the counter when they pressed S.
  let shopRequested: ShopKind | null = null;
  engine.add({
    id: 'shopSync',
    order: 865,
    init: () => {},
    update: () => {
      if (!gameplay) return;
      const hero = gameplay.match.playerHero;
      // Caído no se compra en el mostrador del héroe, pero sabotear sí se puede:
      // esa tienda se queda abierta y se puede abrir durante la cuenta atrás.
      if (!hero || (!hero.alive && shopRequested === 'hero')) shopRequested = null;
      shopInReach = shopRequested !== null && gameplay.economy.canUse(hero, shopRequested);
      openShopKind = shopRequested;
    },
  });
  requestShopOpen = (kind) => {
    shopRequested = kind;
  };
  /** Shared by the card's close button, by Escape and by the digit keys. */
  const closeShop = (): void => {
    shopRequested = null;
    openShopKind = null;
    shopInReach = false;
  };

  const levelPanel = new LevelPanel({
    unspent: () => {
      const h = gameplay?.match.playerHero;
      return h ? gameplay!.progression.unspent(h.id) : 0;
    },
    allocated: () => {
      const h = gameplay?.match.playerHero;
      return h
        ? gameplay!.progression.allocated(h.id)
        : { power: 0, vitality: 0, focus: 0, reach: 0 };
    },
    spend: (attribute) => {
      // Applied by the simulation on the next tick; the panel refreshes itself
      // from the real point count, so reporting success here is only a hint.
      if (!gameplay?.match.playerHero) return false;
      sendCommand({ kind: 'attribute', attribute });
      return true;
    },
    level: () => gameplay?.match.playerHero?.level ?? 1,
  });
  uiRoot.appendChild(levelPanel.root);

  /**
   * The draft screen.
   *
   * Nothing is paused for it. The simulation holds itself while an offer is
   * open (see `DraftModule` and `holdWorld`), which is what lets the pick
   * travel as an ordinary command: an engine that is not ticking cannot run
   * the command that would let it tick again.
   */
  const draftPanel = new DraftPanel({
    pick: (cardId) => sendCommand({ kind: 'draftPick', cardId }),
    dealt: () => audio.play('ui.cards'),
  });
  uiRoot.appendChild(draftPanel.root);

  engine.add({
    id: 'levelSync',
    order: 866,
    init: () => {},
    update: () => {
      levelPanel.refresh();
      draftShelf.refresh();

      const hero = gameplay?.match.playerHero;
      const offer = hero ? gameplay!.draft.offerFor(hero.id) : null;
      if (!offer || !hero) {
        draftPanel.show(null, { heading: '', note: '', cards: [] });
        return;
      }
      draftPanel.countdown(
        offer.until === undefined ? null : Math.max(0, Math.ceil((offer.until - engine.ctx.clock.tick) * SIM_STEP)),
      );
      // The key is what makes this cheap: an unchanged offer redraws nothing,
      // so the cards' entrance animation is not restarted sixty times a second.
      draftPanel.show(`${hero.id}:${offer.index}`, {
        heading: offer.relicsOnly ? 'Reliquia' : 'Elige',
        // The match's own counter still reads the wave just survived; the one
        // about to arrive is the next, and that is what the player is choosing
        // for.
        note: offer.relicsOnly
          ? `Antes de la oleada ${engine.ctx.match.wave + 1} · solo reliquias`
          : `Antes de la oleada ${engine.ctx.match.wave + 1}`,
        cards: offer.cards.flatMap((id) => {
          const card = draftCard(id);
          if (!card) return [];
          return [{
            card,
            rank: gameplay!.draft.rankOf(hero.id, id) + 1,
            evolution: gameplay!.draft.completesEvolution(hero.id, id),
          }];
        }),
      });
    },
  });

  // The server validates hero picks against the protocol's list. A hero added
  // to the game but not to that list could never be picked online; one removed
  // from the game but left there would crash every client at match start.
  const heroKeys = Object.keys(HEROES).sort().join(',');
  if (heroKeys !== [...HERO_KEYS].sort().join(',')) {
    console.error(`[net] HERO_KEYS (${HERO_KEYS.join(',')}) out of sync with HEROES (${heroKeys})`);
  }

  const heroCards = buildHeroCards();
  const heroSelect = new HeroSelect(heroCards);
  heroSelect.root.classList.add('is-hidden');
  uiRoot.appendChild(heroSelect.root);

  const heroLook = new HeroLook((id) => heroCards.find((c) => c.id === id)?.name ?? id);
  heroSelect.onLook = (heroId) => heroLook.open(heroId);
  heroLook.onChange = (hero, skin) => {
    heroSelect.repaint(hero, skin);
    lobby.skinChanged(hero);
  };

  // The planner. Built once and kept: a plan the player was halfway through is
  // still there when they open it again, which is most of what makes it worth
  // opening at all.
  const simulator = new DraftSimulator({
    heroes: buildSimHeroes(heroCards),
    cards: buildSimCards(),
    evolutions: EVOLUTIONS.map((e) => ({
      id: e.id,
      name: e.name,
      description: e.description,
      relic: e.relic,
      card: e.card,
      cardRank: e.cardRank,
    })),
    reactions: REACTION_TABLE.map((r) => ({
      a: r.a as SimElement,
      b: r.b as SimElement,
      name: r.name,
      text: r.text,
    })),
    rules: {
      relicSlots: RELIC_SLOTS,
      relicDraftEvery: RELIC_DRAFT_EVERY_WAVES,
      offerSize: OFFER_SIZE,
      totalWaves: WAVES_TOTAL,
      // Wave 1 deals nothing: nothing has been survived before it.
      firstWave: 2,
      // The tree's rule, by reference. See SimRules: the planner must not own
      // a second copy of it.
      requirementMet: (requires, ranks) =>
        requirementMet(requires as DraftRequirement | undefined, ranks, (id) => draftCard(id)?.maxRank ?? 0),
      requirementText: (requires) => requirementText(requires as DraftRequirement | undefined),
      // Y las aristas, por el mismo camino: el dibujo del árbol sale de la
      // misma tabla que el juego usa para decidir qué reparte.
      requirementCards: (requires) => requirementCards(requires as DraftRequirement | undefined),
    },
  });
  uiRoot.appendChild(simulator.root);
  heroSelect.onSimulator = (heroId) => simulator.open(heroId);

  // Every control in here drives something below; see options.ts.
  const render = engine.ctx.services.get(RenderKey);
  const options = new OptionsPanel(render, (s, changed) => {
    // Only when it is the quality that changed. Every control lands here, and
    // dragging a volume slider was rebuilding the shadow map on each step.
    if (!changed || changed === 'quality' || changed === 'autoQuality') {
      render.setQuality(s.quality, s.autoQuality);
    }
    rtsCamera.edgeScrollEnabled = s.edgeScroll;
    rtsCamera.panSpeed = s.panSpeed;
    effectTuning.user = s.effects === 'reduced' ? REDUCED_DENSITY : 1;
    shakeEnabled = s.cameraShake;
    hudModule.applySettings({ minimap: s.minimap, damageNumbers: s.damageNumbers });
    audio.setLevels({
      master: s.masterVolume,
      sfx: s.sfxVolume,
      ambient: s.ambientVolume,
      music: s.musicVolume,
    });
  });
  uiRoot.appendChild(options.root);
  options.apply();

  // Same toggle Escape performs, so the button and the key cannot disagree
  // about what state the panel is in.
  settingsButton.addEventListener('click', () => {
    if (options.isOpen) options.close();
    else options.open();
  });

  const lobby = new Lobby(heroCards, {
    onStart: (setup, session) => {
      title.setHidden(true);
      void startMatch(setup, session);
    },
    onBack: () => title.setHidden(false),
    onLook: (hero) => heroLook.open(hero),
  });
  uiRoot.appendChild(lobby.root);
  uiRoot.appendChild(heroLook.root);

  const title = new TitleScreen(TITLE, SUBTITLE, VERSION);
  title.on('online', () => {
    title.setHidden(true);
    lobby.open();
  });
  title.on('play', () => {
    // The title has to step aside, not just sit behind: both screens are full
    // -bleed overlays and the menu would otherwise render over the hero cards.
    title.setHidden(true);
    for (const { id } of heroCards) {
      const skin = miSkin(id);
      heroLook.retrata(id, skin);
      heroSelect.repaint(id, skin);
    }
    void heroSelect.open().then((chosen) => startMatch(duo ? duoSetup(chosen, rollSeed()) : chosen));
  });
  title.on('options', () => {
    title.setHidden(true);
    options.open();
  });
  // Reached from the title, so closing goes back to it — but only while the
  // match has not started; mid-match the options are opened with Esc and
  // closing must return to the game, not raise a menu over it.
  options.onClose = () => {
    if (!gameplay) title.setHidden(false);
  };
  heroSelect.onCancel = () => title.setHidden(false);
  uiRoot.appendChild(title.root);

  window.addEventListener('keydown', (e) => {
    // A handled Escape already meant "cancel the armed spell or attack-move";
    // opening the options on top of that would answer one keypress twice.
    if (e.key !== 'Escape' || !gameplay || e.defaultPrevented) return;
    if (options.isOpen) options.close();
    else options.open();
  });

  // QA captures must never be blocked by a menu waiting for a click.
  if (isQa) await startMatch(heroKey);

  // An online match this browser was in and never finished — the page was
  // reloaded, or the window closed. Take the seat back before showing the menu.
  const pendingRejoin = !isQa && !isEdit ? loadResume() : null;
  if (pendingRejoin) {
    title.setHidden(true);
    netOverlay.show('VOLVIENDO A LA PARTIDA', 'Conectando con el servidor…');
    lobby.rejoin(pendingRejoin).catch((error: Error) => {
      netOverlay.hide();
      title.setHidden(false);
      engine.ctx.services.get(UiKey).notify(`No se pudo volver a la partida: ${error.message}`, 'warn');
    });
  }

  // Editing needs the map, not the game. The title screen is a full-bleed
  // overlay that swallows every click, and the camera stays in its slow menu
  // orbit until a match begins — so with the editor open and no match, the
  // panel appeared but nothing could be clicked or navigated. Drop straight to
  // a free camera over the base and leave the simulation unstarted.
  if (isEdit) {
    title.hide();
    orbiting = false;
    rtsCamera.follow(null);
    // High and pulled back: an author wants to see what they are editing, and
    // the gameplay zoom frames a hero, not a region.
    rtsCamera.poseImmediate({ x: -48, z: 30 }, 0.85, 0);
    engine.ctx.services.get(UiKey).notify('Modo editor — la partida no se inicia', 'info');
  }

  // Exposed for automated visual QA and the review loop. En lo publicado no
  // sale: con esto cualquiera le cambia el oro a su partida desde la consola, y
  // en línea eso no le da ventaja (cada ordenador hace sus cuentas), pero sí
  // descuadra la partida de los dos.
  if (!import.meta.env.DEV && !isQa) return;
  (window as unknown as { __GAME__: unknown }).__GAME__ = {
    engine,
    camera: rtsCamera,
    renderer,
    scene,
    stats: engine.stats,
    hudModel,
    startMatch,
    // Exposed for automated movement/pathing tests: without an order entry
    // point a headless test can only teleport units, which proves nothing about
    // whether the terrain actually blocks them.
    issueOrder,
    /** Sends a command exactly as the input handlers do: booked solo, or to the server online. */
    send: sendCommand,
    /** What the last input aimed at. See `sendCommand`. */
    get lastCommand() {
      return lastCommand;
    },
    /**
     * Conjured allies, and which of them the player has picked out. Exposed
     * for the same reason `issueOrder` is: without it a test of the rubber
     * band can only watch for creeps that move, which cannot tell an empty
     * selection from an order that was never obeyed.
     */
    get summons() {
      return { own: ownSummons(), selected: [...selectedSummons] };
    },
    get net() {
      return net;
    },
    /**
     * El estado interno de un cuerpo: su rango, su carril, si está atascado.
     *
     * Expuesto para las pruebas y por el mismo motivo que `issueOrder`: el
     * rango de élite y el de General no están en `UnitState`, viven en el
     * registro del módulo de unidades, y sin esto una prueba sólo puede
     * adivinarlo por el tamaño --- que depende del monstruo de base, así que
     * adivina mal. Lo usa `tools/generales-check.mjs`.
     */
    unitRuntime: (id: number) => runtimeOf(id),
    /**
     * Pide abrir un mostrador, por el mismo camino que el clic en el edificio.
     *
     * Expuesto para `tools/tiendas-check.mjs`: sin esto una prueba tendría que
     * acertarle con el ratón a un edificio que está al otro lado del mapa, y
     * lo que se quiere medir es la carta, no la puntería.
     */
    openShop: (kind: ShopKind) => requestShopOpen(kind),
    /** Si se puede estar de pie en un punto. Para las pruebas de nacimiento. */
    isWalkable: (x: number, z: number) => engine.ctx.services.get(TerrainKey).isWalkable(x, z),
    audio,
    get gameplay() {
      return gameplay;
    },
  };
}

/**
 * Hero cards for the selection screen.
 *
 * Vitals and ability costs are read from the gameplay definitions rather than
 * retyped, so a balance change cannot leave the selection screen advertising
 * numbers the game no longer uses.
 */
/** "Área de 5,5 m · alcance 16 m" — how an aimed ability is placed. */
function aimLabel(a: AbilityDef): string | undefined {
  const m = (n: number): string => `${n.toLocaleString('es-ES')} m`;
  if (a.targeting === 'point') return `Área de ${m(a.radius)} · alcance ${m(a.range)}`;
  if (a.targeting === 'unit') return `Sobre un ${a.targets === 'ally' ? 'aliado o tú' : 'enemigo'} · alcance ${m(a.range)}`;
  return undefined;
}

/**
 * The draft catalogue, flattened for the planner.
 *
 * Read off `DRAFT_CARDS` rather than retyped, including every rank's text:
 * `describe(r)` is the string the real draft screen prints, so the planner and
 * the game cannot disagree about what a card does. The element tag is derived
 * from `ELEMENT_CARD`, which is the same map the engine applies charges with.
 */
function buildSimCards(): SimCard[] {
  const elementOf = new Map<string, SimElement>();
  for (const [element, cardId] of Object.entries(ELEMENT_CARD)) {
    elementOf.set(cardId, element as SimElement);
  }
  return DRAFT_CARDS.map((card) => ({
    id: card.id,
    name: card.name,
    family: card.family,
    icon: card.icon,
    maxRank: card.maxRank,
    rankText: Array.from({ length: card.maxRank }, (_, i) => unirCifras(card.describe(i + 1))),
    // The branch tag, so the planner can colour a node by its element. Taken
    // from the card itself for the twenty branch nodes and from ELEMENT_CARD
    // for the four gates, which is the map the engine charges with.
    element: card.element ?? elementOf.get(card.id),
    // The tree, handed over as data. The planner enforces it in `lockReason`;
    // a planner that offered a node the game would not offer teaches a build
    // that cannot be drafted.
    requires: card.requires,
  }));
}

/** The four heroes with their kit, for the planner's right-hand column. */
function buildSimHeroes(cards: HeroCard[]): SimHero[] {
  return cards.map((card) => ({
    id: card.id,
    name: card.name,
    title: card.title,
    abilities: card.abilities.map((a) => ({
      key: a.key,
      name: a.name,
      description: a.description,
      icon: a.icon,
    })),
  }));
}

function buildHeroCards(): HeroCard[] {
  const flavour: Record<string, { role: string; blurb: string; palette: { primary: number; accent: number } }> = {
    bulwark: {
      role: 'Tanque · Control',
      blurb:
        'Aguanta la línea y obliga a la oleada a pelear con él. Su grito arrastra la atención de los enemigos lejos del Núcleo.',
      palette: { primary: 0x2a3550, accent: 0xc8a253 },
    },
    oracle: {
      role: 'Hechicera · Control y daño de área',
      blurb:
        'Frágil pero letal a distancia. Encadena relámpagos entre enemigos, congela y aturde zonas que ella elige, y remata con un meteoro.',
      palette: { primary: 0x3b2a52, accent: 0xb98ce0 },
    },
    talon: {
      role: 'Tiradora · Daño sostenido',
      blurb:
        'Su daño sale del arco, no del maná. Atraviesa filas enteras con una sola flecha, deja trampas donde la oleada tiene que pasar, y se aparta de un paso cuando la alcanzan.',
      palette: { primary: 0x24402c, accent: 0xc9b06a },
    },
    vesper: {
      role: 'Sanadora · Apoyo y daño sagrado',
      blurb:
        'Cura peleando: la luz que arranca de un enemigo va a parar al aliado más herido. Consagra el suelo, escuda a quien aguanta la línea y, cuando todo se tuerce, rompe el alba sobre la oleada.',
      palette: { primary: 0x3a3320, accent: 0xe6c469 },
    },
  };

  return Object.entries(HEROES).map(([id, def]) => {
    const extra = flavour[id] ?? {
      role: 'Héroe',
      blurb: '',
      palette: { primary: 0x2a3550, accent: 0xc8a253 },
    };
    return {
      id,
      name: def.name,
      title: def.title,
      role: extra.role,
      blurb: extra.blurb,
      palette: extra.palette,
      vitals: {
        health: Math.round(def.stats.maxHealth),
        mana: Math.round(def.stats.maxMana),
        damage: Math.round(def.stats.attackDamage),
        armor: Math.round(def.stats.armor),
        range: Math.round(def.stats.attackRange),
      },
      abilities: (ABILITIES[id] ?? []).map((a) => ({
        key: a.key,
        name: a.name,
        description: a.description,
        icon: a.icon,
        art: a.id,
        cooldown: a.cooldown,
        manaCost: a.manaCost,
      })),
    };
  });
}

/**
 * Placeholder HUD values.
 *
 * Combat, economy and progression do not exist yet, so nothing can populate the
 * model for real. These numbers make the panels reviewable and are replaced the
 * moment those subsystems land — they are not simulated gameplay and must not be
 * read as such.
 */
function seedDemoHud(model: ReturnType<typeof createHudModel>): void {
  model.heroName = 'Bulwark, Guardián del Vado';
  model.level = 7;
  model.health = 1840;
  model.maxHealth = 2260;
  model.mana = 410;
  model.maxMana = 620;
  model.xp = 3200;
  model.xpToNext = 5400;
  model.gold = 1275;
  model.influence = 340;
  model.wave = 8;
  model.waveTotal = 60;
  model.countdown = 24;
  model.coreLives = 9;
  model.coreMaxLives = 12;
  model.abilities = [
    { key: 'Q', name: 'Embate de escudo', icon: 'shield-bash', cooldown: 8, cooldownLeft: 0 },
    { key: 'W', name: 'Grito de anclaje', icon: 'anchor-shout', cooldown: 14, cooldownLeft: 5.2 },
    { key: 'E', name: 'Muro de contención', icon: 'bulwark-wall', cooldown: 20, cooldownLeft: 0 },
    { key: 'R', name: 'Bastión inquebrantable', icon: 'unbroken', cooldown: 90, cooldownLeft: 61 },
  ];
}

/**
 * The world seen through a single pointer, whatever kind of pointer it is.
 *
 * The mouse handlers below drive themselves; this is the same set of decisions
 * exposed by name so the touch gestures can reach them without a second copy of
 * the picking, the ordering rules or the armed-ability bookkeeping. Every path
 * still ends at `send`, so touch input produces commands and nothing else.
 */
interface WorldPointer {
  /**
   * A tap: commits an armed ability, spends an armed attack-move, and
   * otherwise gives the order a right click would. True if an order was sent.
   */
  tap(screenX: number, screenY: number): boolean;
  /** A long press: the attack-move order. True if an order was sent. */
  longPress(screenX: number, screenY: number): boolean;
  /** Press-down feedback: outlines whatever is under the finger. */
  preview(screenX: number, screenY: number): void;
  /** Drops that feedback. */
  clearPreview(): void;
}

/**
 * Right-click orders, RTS style: on a hostile unit it is an attack order, on
 * open ground it is a move order.
 *
 * Picking raycasts the terrain mesh for ground and does a screen-space proximity
 * test for units. Testing units by projected distance rather than by mesh
 * intersection is deliberate — creeps render through instanced VAT batches with
 * GPU-side skinning, so their CPU geometry is a bind-pose that no longer matches
 * what is on screen and a raycast against it would miss.
 */
function setupOrders(
  engine: Engine,
  cam: RtsCamera,
  scene: THREE.Scene,
  heroId: () => number | null,
  setSelected: (id: number | null) => void,
  setHovered: (id: number | null) => void,
  onGroundClick: (pos: { x: number; z: number }) => void,
  /** A move order was issued to this spot; the world overlay marks it. */
  onMoveOrder: (pos: { x: number; z: number }) => void,
  /**
   * A building was clicked, identified by landmark and map half. Returns true
   * if the click meant something there - only a shop on the player's own half
   * does. A finger has no second button to fall back on, so the tap needs to
   * know whether the building consumed it or whether it should still be an
   * order; the mouse has a right click for that and ignores the answer.
   */
  onStructureClick: (kind: LandmarkKind, sign: number) => boolean,
  /** The building under the cursor, or null. Drives the hover highlight. */
  onStructureHover: (hit: StructureHit | null) => void,
  /** True while attack-move is armed by the A key. */
  attackMoveArmed: () => boolean,
  /** Clears the armed state once a click has consumed it. */
  disarmAttackMove: () => void,
  /** The dropped item under a screen point, or null. */
  dropAt: (x: number, y: number) => number | null,
  /** Picking conjured allies out of the field and sending them somewhere. */
  summons: {
    own: () => number[];
    selected: () => number[];
    select: (ids: number[]) => void;
    order: (
      order: 'move' | 'attackMove' | 'attack' | 'hold',
      pos?: { x: number; z: number },
      targetId?: number,
    ) => void;
  },
  /** Sends a player command into the match. */
  send: (cmd: Command) => void,
  /** An aimed ability waiting for its target. */
  aim: {
    active: () => 'unit' | 'point' | null;
    /** La habilidad armada va sobre alguien de tu equipo. */
    onAlly: () => boolean;
    commit: (target: AbilityTarget) => void;
    cancel: () => void;
  },
): WorldPointer {
  const raycaster = new THREE.Raycaster();
  const ndc = new THREE.Vector2();
  const projected = { x: 0, y: 0 };

  /**
   * Screen-space hit test against a unit's body.
   *
   * Two things here were wrong and both made the cursor miss what it was
   * plainly over:
   *
   * 1. `project` takes an **absolute** world Y, not a height above the unit.
   *    Passing a flat 1.2 anchored every hit box at sea level while the units
   *    stand on terraces 5 m and more above it, so the grab region sat below
   *    the body — on the base terrace, entirely off it.
   * 2. A fixed 46 px radius is only ever right at one zoom. Zoomed out it
   *    swallowed neighbouring creeps; zoomed in it was smaller than the model.
   *
   * The anchor is now the unit's chest (ground + 55% of its height) and the
   * radius is derived by projecting the top of its head, so the region tracks
   * the on-screen silhouette at every zoom.
   */
  /**
   * Rubber-band selection over conjured allies.
   *
   * Only over those: the hero is driven by right-click and has never been part
   * of a selection, and a box that swept it up would change how the whole game
   * is played. Hostile creeps are nobody's to command.
   *
   * The band is a plain fixed-position div rather than something drawn on the
   * world canvas, because it lives in screen space and never has to agree with
   * anything in the scene.
   */
  const band = document.createElement('div');
  band.className = 'drag-select is-hidden';
  document.body.appendChild(band);
  let dragFrom: { x: number; y: number } | null = null;
  let dragging = false;

  const drawBand = (x: number, y: number): void => {
    if (!dragFrom) return;
    const left = Math.min(dragFrom.x, x);
    const top = Math.min(dragFrom.y, y);
    band.style.transform = `translate(${left}px, ${top}px)`;
    band.style.width = `${Math.abs(x - dragFrom.x)}px`;
    band.style.height = `${Math.abs(y - dragFrom.y)}px`;
  };

  /**
   * Conjured allies whose bodies project inside the band.
   *
   * The corner comes in as an argument rather than off `dragFrom`, which the
   * release handler has already cleared by the time it asks. Reading the field
   * there made this return an empty list every time: the band drew, the band
   * hid, and nothing was ever selected.
   */
  const inBand = (from: { x: number; y: number }, x: number, y: number): number[] => {
    const render = engine.ctx.services.get(RenderKey);
    const terrain = engine.ctx.services.get(TerrainKey);
    const lo = { x: Math.min(from.x, x), y: Math.min(from.y, y) };
    const hi = { x: Math.max(from.x, x), y: Math.max(from.y, y) };
    const out: number[] = [];
    for (const id of summons.own()) {
      const unit = engine.ctx.match.units.get(id);
      if (!unit) continue;
      const ground = terrain.heightAt(unit.pos.x, unit.pos.z);
      // Mid-body, the same anchor `pickUnit` grabs by.
      if (!render.project(unit.pos, ground + unit.radius * 2.6 * 0.55, projected)) continue;
      if (projected.x < lo.x || projected.x > hi.x) continue;
      if (projected.y < lo.y || projected.y > hi.y) continue;
      out.push(id);
    }
    return out;
  };

  /**
   * Qué cuenta como blanco. Los héroes de tu equipo se saltan, y tú también,
   * para que un clic en medio de la pelea no se quede en ellos; salvo con una
   * habilidad que va sobre un aliado, que es justo a quien busca.
   */
  const clickable = (me: UnitState, unit: UnitState): boolean => {
    if (aim.onAlly()) return !isHostileTo(me, unit);
    return unit.kind !== UnitKind.Hero || isHostileTo(me, unit);
  };

  /** El blanco de una habilidad. A un aliado no se le marca en rojo. */
  const aimAt = (id: number): void => {
    if (!aim.onAlly()) setSelected(id);
    aim.commit({ kind: 'unit', id });
  };

  const pickUnit = (screenX: number, screenY: number): number | null => {
    const mine = heroId();
    const me = mine === null ? undefined : engine.ctx.match.units.get(mine);
    const render = engine.ctx.services.get(RenderKey);
    const terrain = engine.ctx.services.get(TerrainKey);
    let best: number | null = null;
    let bestScore = Infinity;
    for (const unit of engine.ctx.match.units.values()) {
      if (!unit.alive || (me && !clickable(me, unit))) continue;

      const ground = terrain.heightAt(unit.pos.x, unit.pos.z);
      // `radius` is the collision footprint; bodies are roughly 2.6× as tall
      // as they are wide, which matches the models the units module builds.
      const bodyHeight = unit.radius * 2.6;
      if (!render.project(unit.pos, ground + bodyHeight * 0.55, projected)) continue;
      const cx = projected.x;
      const cy = projected.y;

      // Second projection gives the body's on-screen half-height in pixels.
      if (!render.project(unit.pos, ground + bodyHeight, projected)) continue;
      const halfPx = Math.hypot(projected.x - cx, projected.y - cy);
      // Floor and ceiling: a distant creep must still be clickable, and a very
      // close one must not claim half the screen.
      const grab = Math.min(70, Math.max(14, halfPx * 1.15));

      const dx = cx - screenX;
      const dy = cy - screenY;
      const d2 = dx * dx + dy * dy;
      if (d2 > grab * grab) continue;
      // Normalised so a small creep the cursor is dead-centre on beats a large
      // one merely clipped at the edge of its box.
      const score = d2 / (grab * grab);
      if (score < bestScore) {
        bestScore = score;
        best = unit.id;
      }
    }
    return best;
  };

  /** Real-geometry hit test against the buildings. */
  const pickStructureAt = (screenX: number, screenY: number): StructureHit | null => {
    ndc.x = (screenX / window.innerWidth) * 2 - 1;
    ndc.y = -(screenY / window.innerHeight) * 2 + 1;
    raycaster.setFromCamera(ndc, cam.camera);
    return pickStructure(raycaster, scene);
  };

  const pickGround = (screenX: number, screenY: number): { x: number; z: number } | null => {
    ndc.x = (screenX / window.innerWidth) * 2 - 1;
    ndc.y = -(screenY / window.innerHeight) * 2 + 1;
    raycaster.setFromCamera(ndc, cam.camera);
    const ground = scene.getObjectByName('terrain.ground');
    if (!ground) return null;
    const hits = raycaster.intersectObject(ground, false);
    const hit = hits[0];
    return hit ? { x: hit.point.x, z: hit.point.z } : null;
  };

  window.addEventListener('contextmenu', (e) => e.preventDefault());

  // The band is armed on every world left-press and only becomes a drag once
  // the pointer has actually travelled. Below that threshold the press stays
  // the click it always was, handled in the listener below.
  window.addEventListener('pointermove', (e) => {
    if (!dragFrom) return;
    if (!dragging && Math.abs(e.clientX - dragFrom.x) + Math.abs(e.clientY - dragFrom.y) < 8) return;
    dragging = true;
    band.classList.remove('is-hidden');
    drawBand(e.clientX, e.clientY);
  });
  window.addEventListener('pointerup', (e) => {
    if (!dragFrom) return;
    const was = dragging;
    const from = dragFrom;
    dragFrom = null;
    dragging = false;
    band.classList.add('is-hidden');
    if (!was) return;
    summons.select(inBand(from, e.clientX, e.clientY));
  });

  window.addEventListener('pointerdown', (e) => {
    // Mouse only. A finger has no buttons to distinguish a select from an
    // order, so touch is recognised as gestures first and arrives through the
    // `WorldPointer` entry points below; letting it through here as well would
    // fire a move order at the start of every camera drag.
    if (e.pointerType !== 'mouse') return;
    // Clicks that land on a HUD panel belong to the HUD, not the world.
    if ((e.target as HTMLElement | null)?.closest('.ui-root *')) return;
    const id = heroId();
    if (id === null) return;

    const targetId = pickUnit(e.clientX, e.clientY);

    // An armed spell owns the click: left aims it, right calls it off. Checked
    // before everything else for the same reason attack-move is — the player
    // has already said what the next click is for.
    const aiming = aim.active();
    if (aiming !== null) {
      if (e.button === 2) {
        aim.cancel();
        return;
      }
      if (e.button !== 0) return;
      if (aiming === 'unit') {
        // A miss keeps the spell armed: clicking beside a creep should not
        // cost the player the whole gesture.
        if (targetId === null) return;
        aimAt(targetId);
        return;
      }
      const ground = pickGround(e.clientX, e.clientY);
      if (ground) aim.commit({ kind: 'point', pos: ground });
      return;
    }

    if (e.button === 0) {
      // Arm the rubber band. It becomes a selection only if the pointer moves;
      // a plain click falls through to everything below unchanged.
      dragFrom = { x: e.clientX, y: e.clientY };

      // Attack-move consumes this click entirely: on a unit it is an attack, on
      // open ground it is a march that engages whatever it meets. It is checked
      // before selection and before buildings, because an armed attack-move
      // means the player has already said what this click is for.
      if (attackMoveArmed()) {
        // Whoever has the focus owns the order. With a conjured pack picked
        // out, `A` is THEIR attack-move and the hero does nothing at all —
        // pressing it used to march the hero instead, which is the one thing
        // a player holding a pack of creeps does not want.
        if (summons.selected().length) {
          if (targetId !== null && !summons.own().includes(targetId)) {
            summons.order('attack', undefined, targetId);
          } else {
            const ground = pickGround(e.clientX, e.clientY);
            if (ground) {
              summons.order('attackMove', ground);
              onMoveOrder(ground);
            }
          }
          disarmAttackMove();
          return;
        }
        if (targetId !== null) {
          setSelected(targetId);
          send({ kind: 'attack', targetId });
        } else {
          const ground = pickGround(e.clientX, e.clientY);
          if (ground) {
            setSelected(null);
            send({ kind: 'attackMove', pos: ground });
            onMoveOrder(ground);
          }
        }
        disarmAttackMove();
        return;
      }

      // A click on one conjured ally picks out that one; on open ground it
      // drops the selection. Both before the usual selection work, because a
      // player who is herding is not choosing an attack target.
      const onSummon = targetId !== null && summons.own().includes(targetId);
      if (onSummon) {
        summons.select([targetId!]);
        return;
      }
      if (summons.selected().length && targetId === null) summons.select([]);

      // An item on the ground is picked up by clicking it. Before selection,
      // because the marker is small and whatever is behind it is not what the
      // player aimed at.
      const dropId = dropAt(e.clientX, e.clientY);
      if (dropId !== null) {
        send({ kind: 'pickUp', dropId });
        return;
      }

      // Left click selects. Selecting an enemy also makes it the attack target,
      // so a single click is enough to pick who to hit; clicking a building
      // opens it; clicking empty ground clears the selection.
      setSelected(targetId);
      if (targetId !== null) {
        send({ kind: 'attack', targetId });
        return;
      }
      // Buildings are tested before the ground, and against their real
      // geometry. Opening a shop used to mean clicking the *terrain* within a
      // radius of the landmark, so the building itself was not a click target
      // and the ground in front of it was.
      const structure = pickStructureAt(e.clientX, e.clientY);
      if (structure) {
        onStructureClick(structure.kind, structure.sign);
        return;
      }
      const ground = pickGround(e.clientX, e.clientY);
      if (ground) onGroundClick(ground);
      return;
    }

    if (e.button !== 2) return;
    // A selection owns the right click. This is the standard RTS reading and
    // the one the player described: pick five, send them, pick the other five,
    // send those. The hero gets its orders back the moment the selection is
    // dropped with a click on open ground.
    if (summons.selected().length) {
      // On a body it is an attack order, on open ground a march — the same
      // reading the hero's own right click has, so one habit serves both.
      if (targetId !== null && !summons.own().includes(targetId)) {
        summons.order('attack', undefined, targetId);
        return;
      }
      const spot = pickGround(e.clientX, e.clientY);
      if (spot) {
        summons.order('move', spot);
        onMoveOrder(spot);
      }
      return;
    }
    if (targetId !== null) {
      setSelected(targetId);
      send({ kind: 'attack', targetId });
      return;
    }
    const ground = pickGround(e.clientX, e.clientY);
    if (ground) {
      setSelected(null);
      send({ kind: 'move', pos: ground });
      onMoveOrder(ground);
    }
  });

  // Hover feedback goes to the world overlay as an outline, not to the cursor.
  // Swapping the pointer to a crosshair broke the interface's own language: one
  // pointer everywhere, and the *target* reacts to being hovered.
  window.addEventListener('pointermove', (e) => {
    // Hover is a mouse idea. A finger that "hovers" is a finger already
    // pressing, and touch gets its outline from `preview` on the way down.
    if (e.pointerType !== 'mouse') return;
    if ((e.target as HTMLElement | null)?.closest('.ui-root *')) {
      setHovered(null);
      onStructureHover(null);
      document.body.classList.remove('is-targeting', 'is-usable');
      return;
    }
    const hovered = pickUnit(e.clientX, e.clientY);
    setHovered(hovered);
    // Units win over buildings: a creep standing in a shop doorway is the thing
    // you meant to click.
    const structure = hovered === null ? pickStructureAt(e.clientX, e.clientY) : null;
    onStructureHover(structure);

    // Sword cursor over anything attackable, driven from the same pick the
    // outline uses so the two can never disagree. A building is not attackable,
    // so it gets the hand instead — the cursor has to say which verb applies.
    document.body.classList.toggle('is-targeting', hovered !== null);
    document.body.classList.toggle('is-usable', structure !== null);
  });

  void engine.ctx.services.tryGet(CombatKey);

  return {
    tap: (screenX, screenY) => {
      if (heroId() === null) return false;
      const targetId = pickUnit(screenX, screenY);

      // An armed spell owns the tap, exactly as it owns the next left click.
      const aiming = aim.active();
      if (aiming !== null) {
        if (aiming === 'unit') {
          // A miss keeps the spell armed, same as with the mouse: a fat-finger
          // beside a creep must not cost the player the whole cast.
          if (targetId === null) return false;
          aimAt(targetId);
          return true;
        }
        const point = pickGround(screenX, screenY);
        if (!point) return false;
        aim.commit({ kind: 'point', pos: point });
        return true;
      }

      if (attackMoveArmed()) {
        disarmAttackMove();
        if (targetId !== null) {
          setSelected(targetId);
          send({ kind: 'attack', targetId });
          return true;
        }
        const point = pickGround(screenX, screenY);
        if (!point) return false;
        setSelected(null);
        send({ kind: 'attackMove', pos: point });
        onMoveOrder(point);
        return true;
      }

      // Nothing armed, so the tap is the right click: attack what it landed on,
      // otherwise walk there.
      if (targetId !== null) {
        setSelected(targetId);
        send({ kind: 'attack', targetId });
        return true;
      }
      // A shop swallows the tap because opening it is plainly what was meant.
      // Every other building falls through to the order below: the base is ringed
      // with walls, towers and the Core, and a tap that lands on one of them has
      // to still move the hero or the whole area reads as dead screen.
      const structure = pickStructureAt(screenX, screenY);
      if (structure && onStructureClick(structure.kind, structure.sign)) return false;
      const ground = pickGround(screenX, screenY);
      if (!ground) return false;
      setSelected(null);
      send({ kind: 'move', pos: ground });
      onMoveOrder(ground);
      // The shop's own doorway counts too. With no second button to spare,
      // tapping the ground in front of a shop should both walk there and open
      // it rather than make the player find the roof.
      onGroundClick(ground);
      return true;
    },

    longPress: (screenX, screenY) => {
      if (heroId() === null) return false;
      // An armed ability is already waiting for a tap; a long press on top of
      // that would be a second meaning for the same finger. Declining here
      // leaves the press alive, so the release still casts.
      if (aim.active() !== null) return false;
      const targetId = pickUnit(screenX, screenY);
      if (targetId !== null) {
        setSelected(targetId);
        send({ kind: 'attack', targetId });
        return true;
      }
      const ground = pickGround(screenX, screenY);
      if (!ground) return false;
      setSelected(null);
      send({ kind: 'attackMove', pos: ground });
      onMoveOrder(ground);
      disarmAttackMove();
      engine.ctx.services.get(UiKey).notify('Ataque en movimiento', 'info');
      return true;
    },

    preview: (screenX, screenY) => {
      const hovered = pickUnit(screenX, screenY);
      setHovered(hovered);
      onStructureHover(hovered === null ? pickStructureAt(screenX, screenY) : null);
    },

    clearPreview: () => {
      setHovered(null);
      onStructureHover(null);
    },
  };
}

/**
 * Finger control of the world.
 *
 * The gestures themselves are recognised in `ui/touch.ts`; this is what they
 * mean. Everything here is either a camera move or a call into `WorldPointer`,
 * which is the same code the mouse runs - there is no second ordering path and
 * no way for touch to reach the simulation except as a command.
 *
 * The pan is done by grabbing a point on the ground and keeping it under the
 * finger, rather than by converting pixels to a speed. It is the difference
 * between moving a map and steering a camera, and it is the only version that
 * survives the camera pitching and rotating: the arithmetic is the same at
 * every zoom because it is answered by the projection rather than by a
 * constant someone tuned.
 */
function setupTouch(
  canvas: HTMLElement,
  cam: RtsCamera,
  world: WorldPointer,
  groundHeight: (x: number, z: number) => number,
  confirmOrder: () => void,
): void {
  const raycaster = new THREE.Raycaster();
  const ndc = new THREE.Vector2();
  let grabX = 0;
  let grabZ = 0;
  let grabbed = false;

  /**
   * Where a screen point meets the ground plane the camera is looking at.
   *
   * A plane and not the terrain mesh on purpose. A mesh raycast jumps from a
   * hilltop to the valley behind it as the ray crosses a ridge, which during a
   * drag is a teleport, and it can miss entirely past the map edge, which is a
   * dead finger under a live gesture.
   *
   * The plane is the one through the *current* focus, resampled every call, and
   * that detail is load-bearing. The camera's whole rig rides the terrain under
   * the focus, so raising that height raises the eye and the target together:
   * the offset from the focus to where a given pixel lands on the plane through
   * it is the same at any height. Pinning the plane at the height the gesture
   * started at breaks that invariance and closes a feedback loop instead -
   * dragging across a terrace edge moves the focus onto ground 8 m higher, the
   * eye rises, the same pixel now reaches much further across the frozen plane,
   * and the correction that follows drags the focus straight back off the edge.
   * Measured on the ridge east of the base, that loop made the camera shudder
   * between two points a full 90 px apart on every pointer event.
   */
  const planeAt = (screenX: number, screenY: number): { x: number; z: number } | null => {
    const planeY = groundHeight(cam.focus.x, cam.focus.z);
    ndc.x = (screenX / window.innerWidth) * 2 - 1;
    ndc.y = -(screenY / window.innerHeight) * 2 + 1;
    raycaster.setFromCamera(ndc, cam.camera);
    const { origin: o, direction: d } = raycaster.ray;
    // This camera always looks down, but a ray running parallel to the plane
    // has no intersection and must not be divided by.
    if (d.y > -1e-4) return null;
    const t = (planeY - o.y) / d.y;
    if (t <= 0) return null;
    return { x: o.x + d.x * t, z: o.z + d.z * t };
  };

  const beginGrab = (screenX: number, screenY: number): void => {
    const point = planeAt(screenX, screenY);
    grabbed = point !== null;
    if (point) {
      grabX = point.x;
      grabZ = point.z;
    }
    // Takes the camera over from a glide still in flight, from its current
    // position: catching a moving view has to feel like catching it, not like
    // waiting for it to stop.
    cam.beginDrag();
  };

  /** Moves the camera so the grabbed world point sits under the finger again. */
  const dragToward = (screenX: number, screenY: number): void => {
    if (!grabbed) return;
    const point = planeAt(screenX, screenY);
    if (!point) return;
    cam.dragBy(grabX - point.x, grabZ - point.z);
  };

  installWorldGestures(canvas, {
    pressStart: (x, y) => {
      // A finger on the glass stops the world, before anything else is decided
      // about what the finger meant. Letting a glide run on under a press makes
      // the view feel like it is still being thrown while the player is plainly
      // holding it, and an order tapped during one lands somewhere they were
      // no longer looking.
      cam.cancelMomentum();
      world.preview(x, y);
    },
    pressCancel: () => world.clearPreview(),
    tap: (x, y) => {
      if (world.tap(x, y)) confirmOrder();
    },
    longPress: (x, y) => {
      const ordered = world.longPress(x, y);
      if (ordered) confirmOrder();
      return ordered;
    },
    dragStart: beginGrab,
    dragMove: dragToward,
    dragEnd: () => cam.endDrag({ instant: prefersReducedMotion() }),
    pinchStart: beginGrab,
    pinchMove: (x, y, ratio, twist) => {
      // Decomposed: the zoom and the twist are applied on their own axes, then
      // one translation puts the grabbed point back under the fingers. That
      // re-anchor is simultaneously what centres the pinch between the fingers
      // and what lets the pair pan while they zoom, so the two can never fight
      // over the same delta.
      cam.zoomByRatio(ratio);
      if (twist !== 0) cam.rotateBy(twist, true);
      cam.syncPose();
      dragToward(x, y);
    },
    // No momentum out of a pinch: two fingers never leave the glass together,
    // and the last few milliseconds of one-finger drift would fling the view.
    pinchEnd: () => cam.endDrag({ momentum: false }),
  });
}

/**
 * Pixels from the window edge that trigger edge-scrolling.
 *
 * 12 was too tight to hit reliably: on a maximised window the usable band is
 * only a few pixels before the cursor leaves the client area entirely.
 */
const EDGE_MARGIN = 28;

/**
 * Widened margin for the *other* axis once one axis is already scrolling.
 *
 * With a single margin, the only place a diagonal can happen is the
 * `EDGE_MARGIN × EDGE_MARGIN` square where two edges overlap — 28 px across,
 * which is effectively unhittable. Widening the perpendicular axis turns each
 * corner into a large L-shaped region: hold the top edge anywhere within
 * `CORNER_MARGIN` of the left side and you get a clean up-left diagonal.
 */
const CORNER_MARGIN = 190;

/**
 * Signed scroll strength for one axis, ramped rather than binary.
 *
 * Returns 0 outside the margin and approaches ±1 at the very edge, so the
 * camera eases in instead of snapping to full speed the instant the cursor
 * crosses a threshold.
 */
function edgeAxis(pos: number, size: number, margin: number): number {
  if (margin <= 0) return 0;
  if (pos <= margin) return -(1 - pos / margin);
  if (pos >= size - margin) return 1 - (size - pos) / margin;
  return 0;
}

const ABILITY_KEYS = ['KeyQ', 'KeyW', 'KeyE', 'KeyR'];

/**
 * Player powers, by key code. Built from the definitions so the letter printed
 * on the button and the letter that fires it are the same one.
 */
const INVOCATION_KEYS: Record<string, InvocationId> = Object.fromEntries(
  INVOCATION_IDS.map((id) => [`Key${INVOCATIONS[id].key}`, id]),
) as Record<string, InvocationId>;

/**
 * The physical key, which keeps QWER in place on any layout. Some input paths
 * (remote desktops, on-screen keyboards, automation) deliver an empty `code`;
 * those fall back to the character so the hotkeys still work there.
 */
function codeOf(e: KeyboardEvent): string {
  if (e.code) return e.code;
  if (e.key === ' ') return 'Space';
  if (/^[a-z]$/i.test(e.key)) return `Key${e.key.toUpperCase()}`;
  return e.key;
}

function setupInput(
  cam: RtsCamera,
  focusHero: () => void,
  castAbility: (index: number) => void,
  /** Fires one of the player's own powers. */
  invoke: (id: InvocationId) => void,
  togglePause: () => void,
  /** Arms or disarms attack-move. Omit the argument to flip it. */
  toggleAttackMove: (on?: boolean) => void,
  attackMoveArmed: () => boolean,
  aimArmed: () => boolean,
  cancelAim: () => void,
  /** Opens the sabotage shop, which needs no building to stand at. */
  openSabotage: () => void,
  /**
   * Cierra el mostrador si estaba abierto; devuelve si había algo que cerrar.
   *
   * Hace falta porque la carta de la tienda ya no se cierra al alejarse: el
   * jugador puede mirar el escaparate desde el otro lado del mapa, y entonces
   * necesita una tecla para volver a sus órdenes. Escape es la que todo el
   * mundo prueba primero.
   */
  closeShopIfOpen: () => boolean,
  /** Roots the conjured pack where it stands. Does nothing with none picked. */
  holdSummons: () => void,
  /** Ctrl+digit: binds that slot to whatever has the player's orders. */
  bindGroup: (slot: number) => void,
  /** Digit: brings that slot's HUD back, or its view on a second press. */
  recallGroup: (slot: number) => void,
): void {
  const keys = new Set<string>();
  /**
   * A player typing into a field is not pressing hotkeys. Without this the
   * bindings swallow every letter that happens to be one: a four-letter room
   * code like QFVW arrives in the lobby as "V", because Q and W are abilities
   * and F recentres the camera, and all three call preventDefault before the
   * character can reach the input.
   */
  const typing = (e: Event): boolean => {
    const t = e.target as HTMLElement | null;
    if (!t) return false;
    return t.isContentEditable || t.tagName === 'INPUT' || t.tagName === 'TEXTAREA';
  };
  window.addEventListener('keydown', (e) => {
    if (e.repeat || typing(e)) return;
    const code = codeOf(e);
    keys.add(code);
    // Space pauses. It used to recentre the camera on the hero; that moved to
    // F, because pause is the binding a player reaches for without thinking and
    // recentring has no such convention.
    if (code === 'Space') {
      togglePause();
      e.preventDefault();
      return;
    }
    // The old space behaviour, kept on a key of its own: the standard RTS
    // escape hatch after panning somewhere else.
    if (code === 'KeyF') {
      focusHero();
      e.preventDefault();
      return;
    }
    // Control groups. Ctrl+digit binds, digit recalls. Checked before the
    // letter keys because a digit is never one of them, and before `repeat`
    // would matter: a held digit recalls once and then does nothing new.
    if (code.startsWith('Digit')) {
      const slot = Number(code.slice(5));
      if (slot >= 1 && slot <= 9) {
        if (e.ctrlKey || e.metaKey) bindGroup(slot);
        else recallGroup(slot);
        e.preventDefault();
        return;
      }
    }
    // Hold position, for a conjured pack. H is the RTS convention and it is
    // free here; with nothing picked out it simply does nothing.
    if (code === 'KeyH') {
      holdSummons();
      e.preventDefault();
      return;
    }
    // The sabotage shop, from anywhere on the field. S for sabotaje; the
    // hero shop has no key because its stock has to be carried home anyway.
    if (code === 'KeyS') {
      openSabotage();
      e.preventDefault();
      return;
    }
    // Attack-move. Arms a targeting mode; the next click either attacks what is
    // under it or, on open ground, sends the hero attacking toward that point.
    if (code === 'KeyA') {
      toggleAttackMove();
      e.preventDefault();
      return;
    }
    // Escape, en orden: primero el apuntado, luego el ataque en movimiento,
    // luego el mostrador, y sólo si no había nada de eso, las opciones.
    if (code === 'Escape' && aimArmed()) {
      cancelAim();
      e.preventDefault();
      return;
    }
    if (code === 'Escape' && attackMoveArmed()) {
      toggleAttackMove(false);
      e.preventDefault();
      return;
    }
    if (code === 'Escape' && closeShopIfOpen()) {
      e.preventDefault();
      return;
    }
    const ability = ABILITY_KEYS.indexOf(code);
    if (ability >= 0) {
      castAbility(ability);
      e.preventDefault();
      return;
    }
    // Player powers. Routed through the same string the card's buttons send, so
    // the key and the click cannot drift apart: one handler, one path to the
    // simulation.
    const invocation = INVOCATION_KEYS[code];
    if (invocation) {
      invoke(invocation);
      e.preventDefault();
    }
  });
  window.addEventListener('keyup', (e) => keys.delete(codeOf(e)));

  // Edge scrolling. Tracked on the window rather than the canvas so it keeps
  // working while the cursor is over a HUD panel at the screen edge.
  let pointerX = -1;
  let pointerY = -1;
  let pointerTracked = false;
  window.addEventListener('pointermove', (e) => {
    // Mouse only. A finger reports a position solely while it is pressing, and
    // that position stays on record after it lifts, so a drag that ended near
    // the edge of the screen would leave the camera scrolling off the map by
    // itself, for ever. Touch pans with the drag gesture instead.
    if (e.pointerType !== 'mouse') return;
    pointerX = e.clientX;
    pointerY = e.clientY;
    pointerTracked = true;
  });
  // Deliberately NOT clearing the pointer on pointerleave. Pushing the cursor
  // against the edge of a maximised window takes it out of the client area, so
  // treating "left the page" as "stop scrolling" kills the scroll at exactly the
  // moment the player is asking for it. The last position is kept, which keeps
  // the edge held; focus loss below is what actually stops it.
  window.addEventListener('blur', () => {
    pointerTracked = false;
    keys.clear();
  });
  window.addEventListener('focus', () => {
    // Position is stale after an alt-tab; wait for a real move before resuming.
    pointerTracked = false;
  });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) pointerTracked = false;
  });
  /**
   * Is the pointer over something the player is trying to scroll?
   *
   * The wheel zooms the camera, and it used to do so everywhere on the page,
   * cancelling the event as it went. That silently killed the scroll of every
   * panel in the game -- the Simulator's three columns, the shop, any list
   * long enough to need it. A panel that cannot scroll is a panel whose bottom
   * half does not exist.
   *
   * The test is "can this actually scroll", not "is this UI": a HUD plate the
   * player happens to be hovering has nothing to scroll, so the wheel should
   * still zoom through it. Only a real scrollport takes the wheel, and it
   * takes it whether or not it is already at its end -- running off the bottom
   * of a list and having the camera lurch instead is worse than nothing
   * happening.
   */
  const scrollportUnder = (target: EventTarget | null): boolean => {
    let node = target instanceof Element ? target : null;
    while (node && node !== document.body) {
      if (node.scrollHeight > node.clientHeight) {
        const how = getComputedStyle(node).overflowY;
        if (how === 'auto' || how === 'scroll') return true;
      }
      node = node.parentElement;
    }
    return false;
  };

  window.addEventListener(
    'wheel',
    (e) => {
      if (scrollportUnder(e.target)) return;
      cam.zoomBy(Math.sign(e.deltaY));
      e.preventDefault();
    },
    { passive: false },
  );

  // Middle-drag rotate. Mouse only by construction, since a finger has no
  // middle button, but stated rather than implied: touch rotates by twisting.
  let rotating = false;
  let lastX = 0;
  window.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'mouse' && e.button === 1) {
      rotating = true;
      lastX = e.clientX;
    }
  });
  window.addEventListener('pointerup', () => {
    rotating = false;
  });
  window.addEventListener('pointermove', (e) => {
    if (!rotating) return;
    cam.rotateBy((e.clientX - lastX) * -0.006);
    lastX = e.clientX;
  });

  let last = performance.now();
  const tick = (): void => {
    const now = performance.now();
    const dt = Math.min((now - last) / 1000, 0.1);
    last = now;
    let dx = 0;
    let dz = 0;
    // Arrow keys only. WASD is not available for panning: Q/W/E/R are the
    // ability bar, and a key cannot both cast a spell and move the camera.
    if (keys.has('ArrowUp')) dz -= 1;
    if (keys.has('ArrowDown')) dz += 1;
    if (keys.has('ArrowLeft')) dx -= 1;
    if (keys.has('ArrowRight')) dx += 1;

    if (cam.edgeScrollEnabled && pointerTracked && dx === 0 && dz === 0) {
      // Clamping first means a cursor that has been pushed past the window edge
      // still counts as holding that edge.
      const w = window.innerWidth;
      const h = window.innerHeight;
      const px = Math.max(0, Math.min(w, pointerX));
      const py = Math.max(0, Math.min(h, pointerY));

      // Pass 1 with the narrow margin decides which axes are engaged at all.
      const baseX = edgeAxis(px, w, EDGE_MARGIN);
      const baseY = edgeAxis(py, h, EDGE_MARGIN);

      // Pass 2 widens the perpendicular axis for whichever axis is engaged, so
      // corners become large L-shaped regions instead of a 28 px square.
      dx = edgeAxis(px, w, baseY !== 0 ? CORNER_MARGIN : EDGE_MARGIN);
      dz = edgeAxis(py, h, baseX !== 0 ? CORNER_MARGIN : EDGE_MARGIN);
    }

    // Clamp the input vector to unit length so a diagonal is not sqrt(2) times
    // faster than a straight edge. Shorter vectors pass through untouched, which
    // is what keeps the ramped edge response analog.
    const magnitude = Math.hypot(dx, dz);
    if (magnitude > 1) {
      dx /= magnitude;
      dz /= magnitude;
    }

    // pan() clears follow on its own, so any manual movement detaches the
    // camera from the hero until Space re-arms it.
    if (dx !== 0 || dz !== 0) cam.pan(dx, dz, dt);
    requestAnimationFrame(tick);
  };
  tick();
}

main().catch((err: unknown) => {
  console.error('[boot] fatal', err);
  bootLabel.textContent = 'Error de arranque — ver consola';
});
