/**
 * Render pipeline. Owner: RENDER agent.
 *
 * ## Pass order, and why it is this order
 *
 * ```
 *  -  PlanarMirror        the scene again, from under the water, when water is in view
 *  0  RenderPass          scene -> linear HDR (half float)
 *  1  N8AOPostPass        GTAO, multiplied into the beauty buffer
 *  -  MistPass            sun and shadow through the low air, at part resolution
 *  2  EffectPass          AtmosphereEffect -> SceneGradeEffect        (still linear HDR)
 *  3  EffectPass          Bloom -> HighlightShoulder -> ToneMapping(ACES)
 *                                -> FilmGrade -> Vignette              (-> LDR)
 *  4  EffectPass          SMAA
 *  5  EffectPass          Sharpen
 * ```
 *
 * The splits are not arbitrary. `postprocessing` merges the effects inside one
 * `EffectPass` into a single shader, chaining each effect's output into the next
 * — but only for effects that read the running colour. Bloom, SMAA and Sharpen
 * each sample `inputBuffer` themselves, so they see the pass *input*, not the
 * running colour. Putting all six effects in one pass, as the v0 baseline did,
 * meant SMAA was blending raw pre-tone-map HDR texels back over the graded
 * image along every edge, and bloom was thresholding un-exposed values. Each of
 * those three effects therefore gets a pass boundary in front of it.
 *
 * Scene-linear grading happens in pass 2 so that pass 3's bloom threshold is
 * expressed in the same exposed units the tone curve will see.
 *
 * `HighlightShoulder` is inside pass 3 rather than pass 2 for the same reason in
 * reverse: it expands the top of the range so lit metal and emitters climb the
 * ACES shoulder, and doing that upstream of the bloom threshold would push the
 * building emissives — which `world/structures.ts` parks just under 1.05 on
 * purpose — over the line and smear them. After bloom, the threshold still sees
 * the un-expanded value. See effects/shoulder.ts.
 *
 * ## What lives on the materials instead
 *
 * Relief and roughness (`art/relief.ts`), light through skin and the sky's rim
 * (`art/bodyShading.ts`), the Core's inner light (`world/crystal.ts`), water and
 * its caustics (`world/water.ts`) and the shadow filter (`softShadows.ts`) are
 * patches on three's own shaders. All of them read their strength from `fx.ts`,
 * so changing tier changes numbers and recompiles nothing.
 *
 * ## Budget
 *
 * Target is a GTX 970 at 1920x1080: <= 14 ms GPU, <= 700 draw calls. Four
 * fullscreen effect passes cost roughly 1.2 ms of that at native resolution,
 * which is the price of getting the colour pipeline correct.
 */

import * as THREE from 'three';
import {
  BloomEffect,
  BlendFunction,
  EffectComposer,
  EffectPass,
  FXAAEffect,
  RenderPass,
  SMAAEffect,
  SMAAPreset,
  ToneMappingEffect,
  ToneMappingMode,
  VignetteEffect,
} from 'postprocessing';
import { N8AOPostPass } from 'n8ao';
import type { GameContext, GameModule, Vec2 } from '@/core/contracts';
import { RenderKey, type RenderService } from '@/core/services';
import { clamp, damp } from '@/core/mathx';
import { LightRig, MOOD_AMBER_STORM, type MoodPreset } from './lighting';
import { FittedShadow } from './shadows';
import { installPlainSky, installSoftShadows } from './softShadows';
import { AtmosphereEffect } from './effects/atmosphere';
import { FilmGradeEffect, SceneGradeEffect } from './effects/grade';
import { HighlightShoulderEffect } from './effects/shoulder';
import { SharpenEffect } from './effects/sharpen';
import { OpaqueOutputEffect } from './effects/opaque';
import { NO_MIRROR, fx, waterBodies, type WaterBody } from './fx';
import { graphics } from './hardware';
import { PlanarMirror } from './mirror';
import { MistPass } from './mist';
import { QualityGovernor, type QualityTier } from './governor';

export type { QualityTier } from './governor';

interface QualitySettings {
  shadowMapSize: number;
  /** Furthest distance from the camera at which shadows are still resolved. */
  shadowRange: number;
  /** Sharp where the caster touches, blurred further away. */
  softShadows: boolean;
  pixelRatioCap: number;
  ao: boolean;
  aoQuality: 'Performance' | 'Low' | 'Medium' | 'High' | 'Ultra';
  aoHalfRes: boolean;
  bloom: boolean;
  smaa: SMAAPreset;
  /** 0 disables the sharpen pass entirely. */
  sharpen: number;
  anisotropy: number;
  /** Relieve y rugosidad de suelo y muros, de 0 a 1. */
  relief: number;
  /** Reflejo del agua, en partes de la resolución. 0: refleja sólo el cielo. */
  mirror: number;
  /** Niebla con volumen: parte de la resolución y pasos por mirada. 0: no hay. */
  mist: number;
  mistSteps: number;
  /** Luz ondulante del agua, y luz que atraviesa la piel. */
  caustics: boolean;
  skin: boolean;
  /**
   * El camino corto, para tarjetas integradas: neblina, color y revelado en una
   * sola pasada, bordes suavizados en la última, y sombras y cielo leídos lo
   * justo. La imagen es casi la misma; lo que se ahorra es recorrer la pantalla
   * seis veces. No admite resplandor, que necesita la imagen a medio hacer.
   */
  short: boolean;
}

const QUALITY: Record<QualityTier, QualitySettings> = {
  low: {
    shadowMapSize: 1024,
    shadowRange: 90,
    softShadows: false,
    pixelRatioCap: 1,
    ao: false,
    aoQuality: 'Performance',
    aoHalfRes: true,
    bloom: false,
    smaa: SMAAPreset.LOW,
    sharpen: 0,
    anisotropy: 1,
    relief: 0,
    mirror: 0,
    mist: 0,
    mistSteps: 0,
    caustics: false,
    skin: false,
    short: true,
  },
  medium: {
    shadowMapSize: 2048,
    shadowRange: 130,
    softShadows: false,
    pixelRatioCap: 1,
    ao: true,
    aoQuality: 'Low',
    aoHalfRes: true,
    bloom: true,
    smaa: SMAAPreset.MEDIUM,
    sharpen: 0.35,
    anisotropy: 4,
    relief: 1,
    mirror: 0,
    mist: 0,
    mistSteps: 0,
    caustics: true,
    skin: true,
    short: false,
  },
  high: {
    shadowMapSize: 3072,
    shadowRange: 160,
    softShadows: true,
    pixelRatioCap: 1.25,
    ao: true,
    aoQuality: 'Medium',
    aoHalfRes: false,
    bloom: true,
    smaa: SMAAPreset.HIGH,
    sharpen: 0.5,
    anisotropy: 8,
    relief: 1,
    mirror: 0.5,
    mist: 0.4,
    mistSteps: 12,
    caustics: true,
    skin: true,
    short: false,
  },
  ultra: {
    shadowMapSize: 4096,
    shadowRange: 200,
    softShadows: true,
    pixelRatioCap: 1.5,
    ao: true,
    aoQuality: 'High',
    aoHalfRes: false,
    bloom: true,
    smaa: SMAAPreset.ULTRA,
    sharpen: 0.55,
    anisotropy: 16,
    relief: 1,
    mirror: 0.75,
    mist: 0.5,
    mistSteps: 20,
    caustics: true,
    skin: true,
    short: false,
  },
};

/**
 * Hard ceiling on the render scale, whatever tier is selected.
 *
 * A phone reports `devicePixelRatio` 3 or 4, and this pipeline runs five
 * fullscreen passes: at native density that is four times the fill cost of a
 * desktop frame on a tenth of the hardware, which is a slideshow. Two is the
 * point past which no one can see the difference at arm's length anyway, so it
 * is the ceiling here and every tier cap is read through it.
 */
const MAX_PIXEL_RATIO = 2;

/**
 * True where the primary pointer cannot hover: phones, tablets, anything driven
 * by fingers. Used for defaults only - nothing about input behaviour is decided
 * from it, since a laptop with a touchscreen has both.
 */
export function isCoarsePointer(): boolean {
  return typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;
}

/**
 * Quality tier to boot with on this device.
 *
 * A desktop with its own graphics card gets `high`. One that draws with the
 * processor's gets what that can hold: see `hardware.ts`. A touch device starts
 * lower because the
 * expensive parts of the frame are the ones it can least afford and least
 * shows off: AO and bloom are fill-rate bound, and at phone size the frame is
 * too small for either to read. The options screen overrides this and the
 * override is what persists, so this is only the first-run guess.
 */
export function defaultQualityTier(): QualityTier {
  if (graphics.kind === 'software' || graphics.kind === 'basic') return 'low';
  if (!isCoarsePointer()) return graphics.kind === 'integrated' ? 'medium' : 'high';
  // Tablets have the screen area and usually the thermal headroom for the
  // middle tier; a phone-sized viewport gets the cheap one.
  const shortSide = Math.min(window.innerWidth, window.innerHeight);
  return shortSide < 600 ? 'low' : 'medium';
}

/**
 * El resplandor, que se puede apagar de verdad.
 *
 * `EffectPass` llama a `update` de todos sus efectos aunque el sombreador no los
 * use, así que en `low` se seguían desenfocando cinco copias de la imagen para
 * tirarlas.
 */
class GatedBloomEffect extends BloomEffect {
  active = true;

  override update(
    renderer: THREE.WebGLRenderer,
    inputBuffer: THREE.WebGLRenderTarget,
    deltaTime?: number,
  ): void {
    if (this.active) super.update(renderer, inputBuffer, deltaTime);
  }
}

/** Lo ancha que se ve el agua, en radio partido por distancia: desde cuándo refleja y desde cuándo del todo. */
const MIRROR_FROM = 0.1;
const MIRROR_FULL = 0.15;

/** Material texture slots worth an anisotropic sampler. */
const ANISOTROPIC_SLOTS = [
  'map',
  'normalMap',
  'roughnessMap',
  'metalnessMap',
  'aoMap',
  'emissiveMap',
  'bumpMap',
  'alphaMap',
  'displacementMap',
] as const;

export class RenderModule implements GameModule {
  readonly id = 'render';
  readonly order = 900;
  /** A la vista para `tools/calidad-check.mjs`. */
  readonly fx = fx;

  private composer!: EffectComposer;
  private aoPass?: N8AOPostPass;
  private bloom!: GatedBloomEffect;
  private smaa!: SMAAEffect;
  private sharpen!: SharpenEffect;
  private sharpenPass!: EffectPass;
  /** Lo de las pasadas 2 y 3, en una. Ver `short`. */
  private shortPass!: EffectPass;
  private longPasses: EffectPass[] = [];
  private fxaa!: FXAAEffect;
  private atmosphere!: AtmosphereEffect;
  private mist!: MistPass;
  private sceneGrade!: SceneGradeEffect;
  private shoulder!: HighlightShoulderEffect;
  private filmGrade!: FilmGradeEffect;
  private lights!: LightRig;
  private shadow!: FittedShadow;
  private readonly mirror = new PlanarMirror();
  private mirrorScale = 0;
  private readonly frustum = new THREE.Frustum();
  private readonly viewProjection = new THREE.Matrix4();
  private readonly waterSize = new THREE.Vector3();

  private tier: QualityTier = defaultQualityTier();
  /** Parte de la resolución que se dibuja. Sólo baja de 1 el ajuste automático. */
  private scale = 1;
  /**
   * The tier the player chose is a ceiling rather than a setting: the governor
   * may run under it when the frame cannot keep up, and climbs back when it
   * can, but never above.
   */
  private readonly governor = new QualityGovernor(this.tier);
  private mood: MoodPreset = MOOD_AMBER_STORM;
  private readonly projVec = new THREE.Vector3();
  private width = 1920;
  private height = 1080;
  /** Exposure is eased so wave transitions and ability flashes do not pop. */
  private targetExposure = MOOD_AMBER_STORM.grade.exposure;
  private currentExposure = MOOD_AMBER_STORM.grade.exposure;

  constructor(
    private readonly renderer: THREE.WebGLRenderer,
    private readonly scene: THREE.Scene,
    private readonly camera: THREE.PerspectiveCamera,
  ) {
    installSoftShadows();
    installPlainSky();
    // Set before any other module's init() runs, so every procedurally generated
    // texture is created with the tier's anisotropy already applied. This is the
    // only hook that reaches textures owned by other folders without touching
    // their code.
    THREE.Texture.DEFAULT_ANISOTROPY = Math.min(
      QUALITY[this.tier].anisotropy,
      renderer.capabilities.getMaxAnisotropy(),
    );
  }

  init(ctx: GameContext): void {
    this.width = Math.max(1, this.renderer.domElement.width);
    this.height = Math.max(1, this.renderer.domElement.height);

    this.setupRenderer();
    this.lights = new LightRig(this.scene, this.renderer, this.mood);
    this.shadow = new FittedShadow(this.lights.key);
    this.setupComposer();
    this.applyQuality(this.tier);

    const self = this;
    const service: RenderService = {
      scene: this.scene,
      camera: this.camera,
      setQuality: (tier, automatic) => {
        this.governor.enabled = automatic;
        this.applyQuality(this.governor.choose(tier).tier);
      },
      get quality(): QualityTier {
        return self.tier;
      },
      get requestedQuality(): QualityTier {
        return self.governor.requested;
      },
      get renderScale(): number {
        return self.scale;
      },
      resize: (w, h) => this.resize(w, h),
      render: (alpha, dt) => this.render(alpha, dt),
      project: (pos, height, out) => this.project(pos, height, out),
    };
    ctx.services.register(RenderKey, service);
  }

  private setupRenderer(): void {
    const r = this.renderer;
    r.outputColorSpace = THREE.SRGBColorSpace;
    r.toneMapping = THREE.NoToneMapping; // handled in the composer for HDR fidelity
    r.shadowMap.enabled = true;
    r.shadowMap.type = THREE.PCFSoftShadowMap;
    r.setClearColor(0x0a0f16, 1);
    // The composer runs several passes per frame and each would clear the
    // counters, leaving only the final fullscreen triangle. The engine resets
    // once per frame instead, so the numbers cover the whole pipeline.
    r.info.autoReset = false;

    // Aerial perspective is a post-process now: it needs depth, height and a view
    // direction, none of which FogExp2 has. Leaving scene.fog set would tint
    // everything a second time.
    this.scene.fog = null;
  }

  private setupComposer(): void {
    this.composer = new EffectComposer(this.renderer, {
      frameBufferType: THREE.HalfFloatType,
      multisampling: 0,
    });
    this.composer.addPass(new RenderPass(this.scene, this.camera));

    this.aoPass = new N8AOPostPass(this.scene, this.camera, this.width, this.height);
    this.aoPass.configuration.aoRadius = 3.2;
    this.aoPass.configuration.distanceFalloff = 1.4;
    this.aoPass.configuration.intensity = 2.6;
    this.aoPass.configuration.denoiseSamples = 8;
    // Transparency awareness off, and this one line is worth three times the
    // frame rate.
    //
    // Measured on a paused field of 51 creeps: with it the frame sits at 35.6
    // ms and without it at 12.3, which is within noise of turning ambient
    // occlusion off entirely (11.8). None of the pass's other knobs move it at
    // all -- eight samples cost the same as sixty-four, and half resolution
    // saves one millisecond -- because the cost is not sampling. The
    // transparency-aware path re-renders the scene into two more targets, one
    // with depth writes and one without, so it scales with how much is on the
    // field and ignores every quality setting there is.
    //
    // What it buys is occlusion that reads transparent surfaces correctly.
    // Compared frame to frame at wave 14 the two images are indistinguishable:
    // this scene's transparent things are the Core crystal, which is lit from
    // inside, and particle effects, which nobody expects to occlude.
    this.aoPass.configuration.transparencyAware = false;
    this.aoPass.configuration.denoiseRadius = 12;
    // Occlusion tinted toward the shadow colour rather than pure black, so
    // creases pick up the same cool cast as cast shadows do.
    this.aoPass.configuration.color = new THREE.Color(0x0d1420);
    this.composer.addPass(this.aoPass);

    this.mist = new MistPass(this.camera, this.lights.key);
    this.composer.addPass(this.mist);

    // ── Pass 2: still scene-linear HDR ──
    this.atmosphere = new AtmosphereEffect(this.camera, this.mood.atmosphere);
    this.atmosphere.setSunDirection(this.lights.sunDirection);
    this.sceneGrade = new SceneGradeEffect();
    this.sceneGrade.apply(this.mood.grade);
    const linear = new EffectPass(this.camera, this.atmosphere, this.sceneGrade);
    this.composer.addPass(linear);

    // ── Pass 3: HDR -> display ──
    // The threshold is above 1.0 on purpose. After the scene grade, a lit surface
    // tops out near 1.0; only genuine emitters exceed it. That makes this an
    // emissive-only bloom without needing a selection list of objects owned by
    // other subsystems, and it is why the frame does not smear.
    // Intensity pulled back from 0.85. The threshold is unchanged and must stay
    // unchanged — world/structures.ts tunes its emissives against 1.05 — but at
    // 0.85 anything that did cross it threw a halo wide enough to swallow the
    // hero's helmet, which is bloom being used as a smear rather than as an
    // accent. Lower intensity keeps the emitters reading as emitters and gives
    // the silhouette its edge back.
    this.bloom = new GatedBloomEffect({
      intensity: 0.55,
      luminanceThreshold: 1.05,
      luminanceSmoothing: 0.1,
      mipmapBlur: true,
      radius: 0.55,
      levels: 5,
    });

    // Must stay between bloom and the tone map. See the header and shoulder.ts.
    this.shoulder = new HighlightShoulderEffect(this.mood.grade.shoulder);

    const tone = new ToneMappingEffect({ mode: ToneMappingMode.ACES_FILMIC });

    this.filmGrade = new FilmGradeEffect();
    this.filmGrade.apply(this.mood.grade);

    // Reach, not depth, was the problem with the previous 0.32/0.62. The effect
    // multiplies by `smoothstep(0.8, offset * 0.799, d * (darkness + offset))`,
    // which held full brightness only inside d = 0.27 and had already dimmed the
    // frame edges to 0.66x and the corners to 0.15x. On a top-down camera the
    // subject is spread across the whole frame rather than centred, so that was
    // not a vignette, it was a 60% crop with a soft edge — and it was destroying
    // the highlights it happened to land on. The `junction` shot's only sunlit
    // ground sits low-left, and it could not cross 90% luminance because the
    // vignette was taking a third of it back.
    //
    // These numbers hold full brightness out to d = 0.46, leave the frame edges
    // at 0.97x, and still close the true corners down to 0.29x.
    const vignette = new VignetteEffect({
      blendFunction: BlendFunction.NORMAL,
      offset: 0.55,
      darkness: 0.4,
    });

    const develop = new EffectPass(this.camera, this.bloom, this.shoulder, tone, this.filmGrade, vignette);
    this.composer.addPass(develop);

    // Los mismos efectos, encadenados sin parar en el resplandor.
    this.shortPass = new EffectPass(
      this.camera,
      this.atmosphere,
      this.sceneGrade,
      this.shoulder,
      tone,
      this.filmGrade,
      vignette,
    );
    this.composer.addPass(this.shortPass);

    // ── Pass 4: AA on the finished LDR image ──
    // TAA was evaluated and rejected: this camera is damped rather than snapped,
    // so it is in near-continuous sub-pixel motion, and unit meshes are
    // instanced with per-frame transforms and no velocity buffer. Reprojection
    // would ghost every moving unit against a static ground — exactly the case
    // TAA handles worst — to fix shimmer that SMAA plus the fitted shadow snap
    // already remove.
    this.smaa = new SMAAEffect({ preset: SMAAPreset.HIGH });
    const smaaPass = new EffectPass(this.camera, this.smaa);
    this.composer.addPass(smaaPass);
    this.longPasses = [linear, develop, smaaPass];

    // ── Pass 5: recover the detail SMAA softened ──
    this.sharpen = new SharpenEffect(QUALITY[this.tier].sharpen);
    this.sharpenPass = new EffectPass(this.camera, this.sharpen);
    this.composer.addPass(this.sharpenPass);

    // ── Pass 6: opaque output ──
    // Must be last and must never be disabled. Two reasons:
    //  1. Nothing upstream writes alpha, so the chain hands the default
    //     framebuffer a fully transparent image (see effects/opaque.ts).
    //  2. EffectComposer marks the *last pass in the list* as renderToScreen
    //     whether or not it is enabled. The sharpen pass above turns itself off
    //     on the low tier, which would leave nothing presenting to the screen.
    // A permanently enabled terminal pass fixes both.
    // En el camino corto suaviza además los bordes, y ahorra otras tres pasadas.
    this.fxaa = new FXAAEffect({ blendFunction: BlendFunction.DST });
    this.composer.addPass(new EffectPass(this.camera, this.fxaa, new OpaqueOutputEffect()));
  }

  /**
   * Drops the tier when the frame cannot hold, and climbs back when it can.
   *
   * Measured on 2026-10-04 with 52 creeps on the field: the post chain is what
   * costs, not the creatures. Dropping from the top tier to the bottom took the
   * frame from about 44 ms to 12.7, while hiding every authored mesh saved 13
   * and turning off the whole shadow map saved 5. Ambient occlusion and bloom
   * are paid per pixel rather than per creature, so they do not grow with the
   * wave -- the frame is already near the budget and the wave pushes it over.
   * That is exactly the shape a governor fixes: give the picture back the
   * moment the field clears.
   *
   * `dt` rather than a measured render time on purpose. Under vsync a frame
   * that takes 5 ms still arrives every 16.7, so render time cannot tell a
   * comfortable frame from a tight one, while `dt` growing past the refresh is
   * precisely the thing the player feels as a stutter.
   *
   * It moves through `applyQuality` and never touches the passes directly,
   * because that is where the composer's buffers are resized to follow the
   * pixel ratio. Reaching past it is what drew the whole scene twice, offset.
   */
  private governQuality(dt: number): void {
    const rung = this.governor.step(dt);
    if (rung) this.applyQuality(rung.tier, rung.scale);
  }

  applyQuality(tier: QualityTier, scale = 1): void {
    this.tier = tier;
    this.scale = scale;
    const q = QUALITY[tier];

    const ratioBefore = this.renderer.getPixelRatio();
    this.renderer.setPixelRatio(
      Math.min(window.devicePixelRatio || 1, q.pixelRatioCap, MAX_PIXEL_RATIO) * scale,
    );
    // Changing the pixel ratio resizes the canvas drawing buffer, and the
    // composer's buffers do not follow on their own: they were allocated at the
    // drawing buffer size in effect the last time anything called `resize`.
    // Compositing a 2000x1125 buffer onto a 2400x1350 canvas draws the entire
    // scene at the wrong scale, which reads as a second copy of every object
    // offset to one side -- creeps, buildings, the Core, all of it. Only the
    // tier whose cap happens to match the allocation looks correct, so on one
    // machine the clean tier is low and on another it is high, and it got
    // blamed on whichever character was added most recently.
    //
    // Each tier caps the ratio differently, so this fires on every tier change
    // on any display with scaling, and `resize` is where sizing lives.
    if (this.renderer.getPixelRatio() !== ratioBefore) this.resize(this.width, this.height);
    this.shadow.configure(q.shadowMapSize, q.shadowRange, q.softShadows, q.short);
    this.lights.setPlainSky(q.short);
    this.applyAnisotropy(q.anisotropy);
    fx.relief.value = q.relief;
    fx.caustics.value = q.caustics ? 1 : 0;
    fx.skin.value = q.skin ? 1 : 0;
    fx.lightBodies.value = q.short;
    this.mirrorScale = q.mirror;
    this.mist.configure(q.mist, q.mistSteps);
    this.atmosphere.mist = q.mist > 0 ? this.mist : null;

    if (this.aoPass) {
      this.aoPass.enabled = q.ao;
      this.aoPass.setQualityMode(q.aoQuality);
      this.aoPass.configuration.halfRes = q.aoHalfRes;
    }

    // BlendFunction.DST drops the effect from the merged shader; `active` is
    // what stops the blur chain behind it, which runs regardless.
    this.bloom.active = q.bloom;
    this.bloom.blendMode.blendFunction = q.bloom ? BlendFunction.SCREEN : BlendFunction.DST;

    this.smaa.applyPreset(q.smaa);
    for (const pass of this.longPasses) pass.enabled = !q.short;
    this.shortPass.enabled = q.short;
    this.fxaa.blendMode.blendFunction = q.short ? BlendFunction.SRC : BlendFunction.DST;

    this.sharpen.amount = q.sharpen;
    this.sharpenPass.enabled = q.sharpen > 0;
  }

  /**
   * Changes the sampler on the textures already in the GPU.
   *
   * It used to flag every one with `needsUpdate`, which is three's way of
   * applying it and sends the whole image up again: on an automatic change that
   * was every texture on the map in one frame, in the middle of the wave that
   * had made the frame slow in the first place.
   */
  private applyAnisotropy(level: number): void {
    const value = Math.min(level, this.renderer.capabilities.getMaxAnisotropy());
    THREE.Texture.DEFAULT_ANISOTROPY = value;
    const gl = this.renderer.getContext() as WebGL2RenderingContext;
    const ext = gl.getExtension('EXT_texture_filter_anisotropic');
    const seen = new Set<THREE.Texture>();
    this.scene.traverse((obj) => {
      const material = (obj as THREE.Mesh).material;
      if (!material) return;
      const list = Array.isArray(material) ? material : [material];
      for (const m of list) {
        const record = m as unknown as Record<string, unknown>;
        for (const slot of ANISOTROPIC_SLOTS) {
          const tex = record[slot];
          if (!(tex instanceof THREE.Texture) || seen.has(tex)) continue;
          seen.add(tex);
          if (tex.anisotropy === value) continue;
          tex.anisotropy = value;
          const uploaded = (this.renderer.properties.get(tex) as { __webglTexture?: WebGLTexture })
            .__webglTexture;
          // Not uploaded yet: it will be created with the new value.
          if (!uploaded || !ext) continue;
          this.renderer.state.bindTexture(gl.TEXTURE_2D, uploaded);
          gl.texParameterf(gl.TEXTURE_2D, ext.TEXTURE_MAX_ANISOTROPY_EXT, Math.max(1, value));
        }
      }
    });
  }

  setMood(mood: MoodPreset): void {
    this.mood = mood;
    this.lights.applyMood(mood);
    this.atmosphere.apply(mood.atmosphere);
    this.atmosphere.setSunDirection(this.lights.sunDirection);
    this.sceneGrade.apply(mood.grade);
    this.shoulder.apply(mood.grade.shoulder);
    this.filmGrade.apply(mood.grade);
    this.targetExposure = mood.grade.exposure;
    this.currentExposure = mood.grade.exposure;
  }

  update(dt: number): void {
    this.governQuality(dt);
    fx.time.value += dt;
    this.lights.followCamera(this.camera);
    this.camera.updateMatrixWorld();
    this.shadow.update(this.camera, this.lights.sunDirection);

    this.currentExposure = damp(this.currentExposure, this.targetExposure, 3, dt);
    this.sceneGrade.exposure = this.currentExposure;
  }

  /** Scene-linear exposure multiplier. Eased over ~1/3 s. */
  setExposure(value: number): void {
    this.targetExposure = clamp(value, 0.2, 12);
  }

  /**
   * El agua que más sitio ocupa en la pantalla, o ninguna.
   *
   * Sólo se refleja una por fotograma. Una fuente vista desde lejos no llega a
   * tener reflejo que mirar, y no paga por él.
   */
  private waterInView(): WaterBody | null {
    this.viewProjection.multiplyMatrices(this.camera.projectionMatrix, this.camera.matrixWorldInverse);
    this.frustum.setFromProjectionMatrix(this.viewProjection);
    let best: WaterBody | null = null;
    let most = MIRROR_FROM;
    for (const body of waterBodies) {
      const across = body.box.getSize(this.waterSize).length() * 0.5;
      const size = across / Math.max(1, body.box.distanceToPoint(this.camera.position));
      if (size <= most || !this.frustum.intersectsBox(body.box)) continue;
      most = size;
      best = body;
    }
    fx.mirrorFade.value = clamp((most - MIRROR_FROM) / (MIRROR_FULL - MIRROR_FROM), 0, 1);
    return best;
  }

  private reflectWater(): void {
    const water = this.mirrorScale > 0 ? this.waterInView() : null;
    fx.mirrorHeight.value = NO_MIRROR;
    if (!water) return;
    const hide = [this.lights.sky, ...waterBodies.map((body) => body.mesh)];
    const height = water.box.max.y;
    this.mirror.render(this.renderer, this.scene, this.camera, height, this.mirrorScale, hide);
    fx.mirrorHeight.value = height;
  }

  render(_alpha: number, dt: number): void {
    // EffectComposer sets `autoClear = false` in its constructor, on the
    // assumption that every pass clears its own output. N8AOPostPass is a
    // third-party pass and does not: it blends into whatever the target already
    // holds, so with clearing disabled the occlusion term re-applies to the
    // previous frame's result and the image saturates to white within a second.
    //
    // This was invisible for a long time because the headless capture harness
    // screenshots after a fixed settle and the bug is frame-order dependent, so
    // captures kept coming back correct while a normal window went white. Forcing
    // the clear back on each frame is safe — every other pass draws a fullscreen
    // triangle that covers the target completely.
    this.renderer.autoClear = true;
    this.reflectWater();
    this.composer.render(dt);
  }

  resize(width: number, height: number): void {
    this.width = width;
    this.height = height;
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(width, height, false);
    // Hands every pass the drawing buffer's size, which is not the window's as
    // soon as the pixel ratio is not 1. The ambient occlusion pass was then
    // being resized a second time with the window's, and on any screen with
    // scaling it worked at the wrong resolution.
    this.composer.setSize(width, height);
  }

  project(pos: Vec2, height: number, out: { x: number; y: number }): boolean {
    this.projVec.set(pos.x, height, pos.z).project(this.camera);
    out.x = (this.projVec.x * 0.5 + 0.5) * this.width;
    out.y = (-this.projVec.y * 0.5 + 0.5) * this.height;
    return this.projVec.z < 1;
  }

  /** Diagnostics for the QA harness: how fine the shadow map currently is. */
  get shadowTexelSize(): number {
    return this.shadow.texelWorldSize;
  }

  dispose(): void {
    this.mirror.dispose();
    this.composer.dispose();
    this.lights.dispose();
  }
}
