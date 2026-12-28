/**
 * Billboard particle renderer and pool. Owner: VFX.
 *
 * One `InstancedBufferGeometry` per blend mode, rebuilt on the CPU every frame
 * and uploaded as five tightly packed attribute arrays. Two draw calls cover
 * every spark, ember, shard, dust puff and projectile head in the game, which is
 * the only way 40 ranged creeps and a boss nova can share a 700-call budget.
 *
 * Two blend modes, not one:
 *
 * - **glow** (additive) — anything that emits light. Colours are allowed above
 *   1.0 so the bloom threshold at 1.05 picks out cores and leaves the rest alone.
 * - **soft** (alpha) — dust and smoke. Additive smoke reads as glowing gas; a
 *   physical slam needs particles that *darken* the ground behind them.
 *
 * Particles are a fixed pre-allocated array with an O(1) free list, so a burst
 * never allocates (GDD §18). Exhaustion recycles the oldest particle rather than
 * dropping the newest — a late burst is the one the player is looking at.
 */

import * as THREE from 'three';
import { visualRng } from '@/core/rng';
import { GROUND_HEIGHT } from './ground';
import type { FilmSystem } from './films';
import { SPRITE, SPRITE_COUNT, type HeightFieldTexture } from './sprites';

export const BLEND_GLOW = 0;
export const BLEND_SOFT = 1;

/**
 * Interruptor de medición, SOLO para `tools/congelacion-check.mjs --sinArreglo`.
 *
 * Puesto a `true` devuelve el `acquire` de antes, el que barría el anillo
 * entero buscando un hueco. Existe para poder poner un número al "antes" y al
 * "después" en vez de fiarme de la memoria. En una partida siempre es `false`.
 */
const MEDIR_SIN_ARREGLO =
  typeof window !== 'undefined' &&
  (window as unknown as { __SIN_ARREGLO__?: boolean }).__SIN_ARREGLO__ === true;

const VERT = /* glsl */ `
attribute vec3 iPos;
attribute vec3 iVel;
attribute vec3 iColor;
attribute vec4 iParams;   // x size, y rotation, z alpha, w velocity stretch
attribute float iLayer;

varying vec2 vUv;
varying vec3 vColor;
varying float vAlpha;
varying float vLayer;
varying float vAbove;

uniform vec2 uMelt;   // x: metros de fundido por metro de tamaño; y: cuánto se alza
${GROUND_HEIGHT}

void main() {
  vUv = uv;
  vColor = iColor;
  vAlpha = iParams.z;
  vLayer = iLayer;

  // Rows of the view matrix are the camera basis in world space.
  vec3 camRight = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
  vec3 camUp    = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
  vec3 camFwd   = vec3(viewMatrix[0][2], viewMatrix[1][2], viewMatrix[2][2]);

  float c = cos(iParams.y);
  float s = sin(iParams.y);
  vec2 p = vec2(position.x * c - position.y * s, position.x * s + position.y * c);

  vec3 right = camRight;
  vec3 up = camUp;

  // Velocity stretch. A tracer that stays a round dot reads as a floating bead;
  // elongating it along its own motion is what makes it read as speed.
  float stretch = iParams.w;
  float vl = length(iVel);
  if (stretch > 0.001 && vl > 0.0001) {
    vec3 dir = iVel / vl;
    vec3 side = cross(dir, camFwd);
    float sl = length(side);
    // Near-parallel to the view axis the side vector collapses; fall back to a
    // plain billboard rather than producing a degenerate sliver.
    if (sl > 0.15) {
      right = side / sl;
      up = dir * (1.0 + stretch);
      p = position.xy;
    }
  }

  vec3 at = iPos;
  // Una nube a ras de suelo enseñaba media: la otra mitad quedaba enterrada.
  // Se alza lo justo para apoyarse en él.
  at.y += max(0.0, uMelt.y * iParams.x - (at.y - heightAt(at.xz)));
  vec3 world = at + (right * p.x + up * p.y) * iParams.x;
  vAbove = (world.y - heightAt(world.xz)) / max(1e-4, uMelt.x * iParams.x);
  gl_Position = projectionMatrix * viewMatrix * vec4(world, 1.0);
}
`;

const FRAG = /* glsl */ `
precision highp sampler2DArray;
uniform sampler2DArray uAtlas;

varying vec2 vUv;
varying vec3 vColor;
varying float vAlpha;
varying float vLayer;
varying float vAbove;

void main() {
  vec4 t = texture(uAtlas, vec3(vUv, vLayer));
  // Y donde lo toca se funde con él, en vez de cortarse en línea recta.
  float a = t.a * vAlpha * smoothstep(0.0, 1.0, vAbove);
  if (a < 0.004) discard;
  gl_FragColor = vec4(vColor * t.rgb, a);
}
`;

/** One instanced draw of camera-facing quads. */
export class QuadBatch {
  readonly mesh: THREE.Mesh;
  private readonly geometry: THREE.InstancedBufferGeometry;
  private readonly pos: Float32Array;
  private readonly vel: Float32Array;
  private readonly color: Float32Array;
  private readonly params: Float32Array;
  private readonly layer: Float32Array;
  private readonly attributes: THREE.InstancedBufferAttribute[];
  private cursor = 0;

  constructor(
    readonly capacity: number,
    atlas: THREE.DataArrayTexture,
    blending: THREE.Blending,
    renderOrder: number,
    height: HeightFieldTexture,
    melt: [number, number],
  ) {
    const base = new THREE.PlaneGeometry(1, 1);
    const geometry = new THREE.InstancedBufferGeometry();
    geometry.index = base.index;
    geometry.setAttribute('position', base.getAttribute('position'));
    geometry.setAttribute('uv', base.getAttribute('uv'));
    base.dispose();

    this.pos = new Float32Array(capacity * 3);
    this.vel = new Float32Array(capacity * 3);
    this.color = new Float32Array(capacity * 3);
    this.params = new Float32Array(capacity * 4);
    this.layer = new Float32Array(capacity);

    const aPos = new THREE.InstancedBufferAttribute(this.pos, 3);
    const aVel = new THREE.InstancedBufferAttribute(this.vel, 3);
    const aColor = new THREE.InstancedBufferAttribute(this.color, 3);
    const aParams = new THREE.InstancedBufferAttribute(this.params, 4);
    const aLayer = new THREE.InstancedBufferAttribute(this.layer, 1);
    this.attributes = [aPos, aVel, aColor, aParams, aLayer];
    for (const a of this.attributes) a.setUsage(THREE.DynamicDrawUsage);

    geometry.setAttribute('iPos', aPos);
    geometry.setAttribute('iVel', aVel);
    geometry.setAttribute('iColor', aColor);
    geometry.setAttribute('iParams', aParams);
    geometry.setAttribute('iLayer', aLayer);
    geometry.instanceCount = 0;
    // The bounding sphere is meaningless for a buffer rewritten every frame;
    // culling is disabled on the mesh instead.
    geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e6);
    this.geometry = geometry;

    const material = new THREE.ShaderMaterial({
      uniforms: {
        uAtlas: { value: atlas },
        uMelt: { value: new THREE.Vector2(melt[0], melt[1]) },
        uHeight: { value: height.texture },
        uHeightMin: { value: height.min },
        uHeightSize: { value: height.size },
        uHeightRange: { value: height.range },
      },
      vertexShader: VERT,
      fragmentShader: FRAG,
      transparent: true,
      blending,
      depthWrite: false,
      depthTest: true,
      side: THREE.DoubleSide,
      toneMapped: false,
    });

    this.mesh = new THREE.Mesh(geometry, material);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = renderOrder;
    this.mesh.matrixAutoUpdate = false;
  }

  begin(): void {
    this.cursor = 0;
  }

  /** Appends one quad for this frame. Silently drops past capacity. */
  push(
    x: number,
    y: number,
    z: number,
    size: number,
    rot: number,
    r: number,
    g: number,
    b: number,
    alpha: number,
    spriteLayer: number,
    vx: number,
    vy: number,
    vz: number,
    stretch: number,
  ): void {
    const i = this.cursor;
    if (i >= this.capacity) return;
    const i3 = i * 3;
    const i4 = i * 4;
    this.pos[i3] = x;
    this.pos[i3 + 1] = y;
    this.pos[i3 + 2] = z;
    this.vel[i3] = vx;
    this.vel[i3 + 1] = vy;
    this.vel[i3 + 2] = vz;
    this.color[i3] = r;
    this.color[i3 + 1] = g;
    this.color[i3 + 2] = b;
    this.params[i4] = size;
    this.params[i4 + 1] = rot;
    this.params[i4 + 2] = alpha;
    this.params[i4 + 3] = stretch;
    this.layer[i] = spriteLayer < SPRITE_COUNT ? spriteLayer : 0;
    this.cursor = i + 1;
  }

  end(): void {
    this.geometry.instanceCount = this.cursor;
    if (this.cursor === 0) return;
    for (const a of this.attributes) {
      a.clearUpdateRanges();
      a.addUpdateRange(0, this.cursor * a.itemSize);
      a.needsUpdate = true;
    }
  }

  get drawn(): number {
    return this.cursor;
  }

  dispose(): void {
    this.geometry.dispose();
    (this.mesh.material as THREE.Material).dispose();
    this.mesh.removeFromParent();
  }
}

// ---------------------------------------------------------------------------
// Particle pool
// ---------------------------------------------------------------------------

interface Particle {
  active: boolean;
  blend: number;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  gravity: number;
  drag: number;
  life: number;
  maxLife: number;
  size0: number;
  size1: number;
  r0: number;
  g0: number;
  b0: number;
  r1: number;
  g1: number;
  b1: number;
  alpha: number;
  fadeIn: number;
  /**
   * Exponent on the fade-out. The default of 2 is a spark: hot, then gone.
   *
   * It is also why the first pass at every explosion in this game read as a
   * twinkle. A squared fade puts a particle at 20% alpha by the time it is
   * halfway through its life, so the debris, dust and smoke that are supposed to
   * *stay* long enough to be read were all but invisible from the moment they
   * left the flash. Matter fades linearly or slower; only light fades like light.
   */
  decay: number;
  rot: number;
  spin: number;
  layer: number;
  stretch: number;
  /** Particles stop at this height instead of sinking into the terrain. */
  floor: number;
}

function blankParticle(): Particle {
  return {
    active: false,
    blend: BLEND_GLOW,
    x: 0,
    y: 0,
    z: 0,
    vx: 0,
    vy: 0,
    vz: 0,
    gravity: 0,
    drag: 0,
    life: 0,
    maxLife: 1,
    size0: 1,
    size1: 1,
    r0: 1,
    g0: 1,
    b0: 1,
    r1: 1,
    g1: 1,
    b1: 1,
    alpha: 1,
    fadeIn: 0.1,
    decay: 2,
    rot: 0,
    spin: 0,
    layer: 0,
    stretch: 0,
    floor: -Infinity,
  };
}

/** Everything a burst needs to know. Authored in `specs.ts`. */
export interface BurstSpec {
  count: number;
  layer: number;
  blend?: number;
  /** Spawn radius as a fraction of the effect scale. 0 = point source. */
  ring?: number;
  ringJitter?: number;
  /** Spawn height above the ground, in world units. */
  y?: number;
  yJitter?: number;
  /** Radial speed range. */
  speed?: [number, number];
  /** Vertical speed range. */
  rise?: [number, number];
  /** Tangential speed range — the difference between a burst and a vortex. */
  swirl?: [number, number];
  size: [number, number];
  /** Size multiplier at end of life. */
  sizeEnd?: number;
  life: [number, number];
  color: number;
  colorEnd?: number;
  /** Colour multiplier; above ~1.05 the effect crosses the bloom threshold. */
  intensity?: number;
  intensityEnd?: number;
  gravity?: number;
  drag?: number;
  spin?: [number, number];
  stretch?: number;
  fadeIn?: number;
  alpha?: number;
  /**
   * Fade-out exponent. 2 (the default) is light dying; 1 is matter drifting and
   * 0.6 is residue that hangs. Anything meant to be *read* rather than glimpsed
   * needs to come down off 2.
   */
  decay?: number;
  /** 0 = spread over the full circle, 1 = tight cone along the facing. */
  focus?: number;
  /**
   * Seconds to wait before this burst fires, counted from the moment the effect
   * was played. This is the whole anticipation mechanism: one effect can now be
   * a wind-up, a beat and a residue instead of everything arriving at once.
   * Read by `index.ts`, which owns the schedule; `burst()` never sees it.
   */
  at?: number;
  /**
   * Flies *inward* instead of outward: particles spawn on the ring and are given
   * exactly the speed that lands them at the centre as they die.
   *
   * A gather is the cheapest anticipation there is, and it is the one thing a
   * purely outward particle system cannot express. Implies no drag — drag would
   * strand the gather short of the point it is supposed to converge on.
   */
  converge?: boolean;
  /**
   * Sólo se dibuja cuando no hay películas (calidad baja, o falta el archivo):
   * es lo que `EffectSpec.films` pone en su lugar.
   */
  plain?: boolean;
}

const linearCache = new Map<number, [number, number, number]>();
const tmpColor = new THREE.Color();

/**
 * Hex colours are authored as sRGB the way an artist reads them; the scene
 * renders in linear HDR. Converting once and caching keeps the burst path free
 * of per-particle colour maths.
 */
export function linearOf(hex: number): [number, number, number] {
  let c = linearCache.get(hex);
  if (!c) {
    tmpColor.setHex(hex, THREE.SRGBColorSpace);
    c = [tmpColor.r, tmpColor.g, tmpColor.b];
    linearCache.set(hex, c);
  }
  return c;
}

export class ParticleSystem {
  readonly glow: QuadBatch;
  readonly soft: QuadBatch;
  /** Con qué pintar el humo y el polvo cuando hay películas. Lo pone `index.ts`. */
  films: FilmSystem | null = null;
  private readonly particles: Particle[] = [];
  private next = 0;
  /**
   * Huecos libres, por índice.
   *
   * Es la diferencia entre coger una partícula en un paso y recorrer las dos
   * mil cien buscando una. La versión anterior barría el anillo entero en
   * cada `acquire`: mientras sobran huecos eso cuesta uno o dos pasos, pero
   * con el depósito LLENO cuesta los 2100 --- y el depósito se queda lleno
   * todo el tick, porque las partículas sólo se liberan al dibujar, una vez
   * por fotograma, no una vez por tick.
   *
   * Medido el 2026-12-10: la pestaña del dueño se quedó clavada en la oleada
   * 50 y la pila la cazó dentro de este bucle. Ver
   * `tools/congelacion-check.mjs`.
   */
  private readonly libres: number[] = [];

  constructor(
    atlas: THREE.DataArrayTexture,
    height: HeightFieldTexture,
    glowCapacity: number,
    softCapacity: number,
  ) {
    this.glow = new QuadBatch(glowCapacity, atlas, THREE.AdditiveBlending, 12, height, [0.12, 0]);
    this.soft = new QuadBatch(softCapacity, atlas, THREE.NormalBlending, 11, height, [0.3, 0.3]);
    const total = glowCapacity + softCapacity;
    for (let i = 0; i < total; i++) this.particles.push(blankParticle());
    // De atrás hacia delante, para que el primero que se coja sea el 0 y el
    // anillo se llene en orden, como antes.
    for (let i = total - 1; i >= 0; i--) this.libres.push(i);
  }

  addTo(parent: THREE.Object3D): void {
    parent.add(this.soft.mesh);
    parent.add(this.glow.mesh);
  }

  batch(blend: number): QuadBatch {
    return blend === BLEND_SOFT ? this.soft : this.glow;
  }

  private acquire(): Particle {
    const n = this.particles.length;
    if (MEDIR_SIN_ARREGLO) {
      // El barrido de antes, sólo para `congelacion-check.mjs --sinArreglo`.
      for (let k = 0; k < n; k++) {
        const viejo = this.particles[(this.next + k) % n];
        if (!viejo.active) {
          this.next = (this.next + k + 1) % n;
          return viejo;
        }
      }
      const viejo = this.particles[this.next];
      this.next = (this.next + 1) % n;
      return viejo;
    }
    const hueco = this.libres.pop();
    if (hueco !== undefined) return this.particles[hueco];
    // Fully saturated: recycle where the cursor happens to be. That is the
    // oldest region of the ring, so the newest burst still shows.
    //
    // La partícula que se roba sigue activa y se liberará sola cuando se le
    // acabe la vida, así que no vuelve a `libres` por aquí.
    const p = this.particles[this.next];
    this.next = (this.next + 1) % n;
    return p;
  }

  /**
   * Fires one burst. `facing` is the yaw the cone points along when
   * `spec.focus > 0`; `scale` is the effect radius in world units.
   */
  burst(
    spec: BurstSpec,
    x: number,
    groundY: number,
    z: number,
    scale: number,
    facing: number,
    budget = 1,
  ): void {
    const rng = visualRng;
    const count = Math.max(1, Math.round(spec.count * budget));
    const blend = spec.blend ?? BLEND_GLOW;
    const c0 = linearOf(spec.color);
    const c1 = linearOf(spec.colorEnd ?? spec.color);
    const i0 = spec.intensity ?? 1;
    const i1 = spec.intensityEnd ?? 0;
    const ring = spec.ring ?? 0;
    const ringJitter = spec.ringJitter ?? 0;
    const focus = spec.focus ?? 0;

    for (let i = 0; i < count; i++) {
      const p = this.acquire();
      // Even angular spread with a jitter beats pure random: a burst of eight
      // random angles clumps, and a clumped burst reads as a mistake.
      const spread = Math.PI * (1 - focus * 0.94);
      const even = (i + rng.next() * 0.7) / count;
      const ang = facing + (even * 2 - 1) * spread;
      const sa = Math.sin(ang);
      const ca = Math.cos(ang);

      const r = scale * (ring + (rng.next() - 0.5) * ringJitter);
      p.active = true;
      p.blend = blend;
      p.x = x + sa * r;
      p.z = z + ca * r;
      p.y = groundY + (spec.y ?? 0) + rng.next() * (spec.yJitter ?? 0);

      // Lifetime first: a converging particle's speed is solved from it.
      p.maxLife = rng.range(spec.life[0], spec.life[1]);
      p.life = p.maxLife;

      const sw = spec.swirl ? rng.range(spec.swirl[0], spec.swirl[1]) : 0;
      if (spec.converge) {
        // Land on the centre as the particle expires. The swirl is deliberately
        // still allowed: a gather that spirals in reads as something being
        // *drawn* rather than as something falling toward a point.
        const closing = r / Math.max(0.05, p.maxLife);
        p.vx = -sa * closing + ca * sw;
        p.vz = -ca * closing - sa * sw;
        p.drag = 0;
      } else {
        const sp = spec.speed ? rng.range(spec.speed[0], spec.speed[1]) : 0;
        p.vx = sa * sp + ca * sw;
        p.vz = ca * sp - sa * sw;
        p.drag = spec.drag ?? 0;
      }
      p.vy = spec.rise ? rng.range(spec.rise[0], spec.rise[1]) : 0;

      p.gravity = spec.gravity ?? 0;
      p.size0 = rng.range(spec.size[0], spec.size[1]);
      p.size1 = p.size0 * (spec.sizeEnd ?? 1);
      p.r0 = c0[0] * i0;
      p.g0 = c0[1] * i0;
      p.b0 = c0[2] * i0;
      p.r1 = c1[0] * i1;
      p.g1 = c1[1] * i1;
      p.b1 = c1[2] * i1;
      p.alpha = spec.alpha ?? 1;
      p.fadeIn = spec.fadeIn ?? 0.12;
      p.decay = spec.decay ?? 2;
      p.rot = rng.next() * Math.PI * 2;
      p.spin = spec.spin ? rng.range(spec.spin[0], spec.spin[1]) : 0;
      p.layer = spec.layer;
      p.stretch = spec.stretch ?? 0;
      p.floor = groundY + 0.05;
    }
  }

  /** Single particle, for trails and one-off accents. */
  emit(
    blend: number,
    layer: number,
    x: number,
    y: number,
    z: number,
    vx: number,
    vy: number,
    vz: number,
    life: number,
    size0: number,
    size1: number,
    color: [number, number, number],
    intensity: number,
    intensityEnd: number,
    drag: number,
    gravity: number,
    stretch: number,
    alpha = 1,
  ): void {
    const p = this.acquire();
    p.active = true;
    p.blend = blend;
    p.x = x;
    p.y = y;
    p.z = z;
    p.vx = vx;
    p.vy = vy;
    p.vz = vz;
    p.gravity = gravity;
    p.drag = drag;
    p.life = life;
    p.maxLife = life;
    p.size0 = size0;
    p.size1 = size1;
    p.r0 = color[0] * intensity;
    p.g0 = color[1] * intensity;
    p.b0 = color[2] * intensity;
    p.r1 = color[0] * intensityEnd;
    p.g1 = color[1] * intensityEnd;
    p.b1 = color[2] * intensityEnd;
    p.alpha = alpha;
    p.fadeIn = 0.08;
    p.decay = 2;
    p.rot = visualRng.next() * Math.PI * 2;
    p.spin = 0;
    p.layer = layer;
    p.stretch = stretch;
    p.floor = -Infinity;
  }

  begin(): void {
    this.glow.begin();
    this.soft.begin();
  }

  /** Integrates every live particle and writes it into its batch. */
  simulate(dt: number): void {
    for (let i = 0; i < this.particles.length; i++) {
      const p = this.particles[i];
      if (!p.active) continue;
      p.life -= dt;
      if (p.life <= 0) {
        p.active = false;
        // Su hueco vuelve a la lista: `acquire` lo coge en un paso.
        this.libres.push(i);
        continue;
      }

      const damping = p.drag > 0 ? Math.exp(-p.drag * dt) : 1;
      p.vx *= damping;
      p.vz *= damping;
      p.vy = p.vy * damping + p.gravity * dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.z += p.vz * dt;
      if (p.y < p.floor) {
        p.y = p.floor;
        p.vy = 0;
        // Grounded debris slides to a halt instead of skating forever.
        p.vx *= 0.72;
        p.vz *= 0.72;
      }
      p.rot += p.spin * dt;

      const t = 1 - p.life / p.maxLife;
      const fade =
        t < p.fadeIn ? t / Math.max(1e-4, p.fadeIn) : 1 - (t - p.fadeIn) / Math.max(1e-4, 1 - p.fadeIn);
      const a = p.alpha * (p.decay === 2 ? fade * fade : Math.pow(fade, p.decay));
      const size = p.size0 + (p.size1 - p.size0) * t;
      const r = p.r0 + (p.r1 - p.r0) * t;
      const g = p.g0 + (p.g1 - p.g0) * t;
      const b = p.b0 + (p.b1 - p.b0) * t;
      if (this.films && p.blend === BLEND_SOFT && (p.layer === SPRITE.smoke || p.layer === SPRITE.dust)) {
        // La película ya se deshace sola: aquí sólo se le quita el final. Y tapa
        // más que el dibujo y va mejor iluminada, así que se le baja lo uno y lo otro.
        const c =
          p.alpha * (p.layer === SPRITE.smoke ? 0.6 : 0.85) * Math.min(1, t / Math.max(1e-4, p.fadeIn), (1 - t) * 3);
        if (this.films.puff(p.x, p.y, p.z, size, p.rot, r * 0.85, g * 0.85, b * 0.85, c, t, i)) continue;
      }
      this.batch(p.blend).push(
        p.x,
        p.y,
        p.z,
        size,
        p.rot,
        r,
        g,
        b,
        a,
        p.layer,
        p.vx,
        p.vy,
        p.vz,
        p.stretch,
      );
    }
  }

  end(): void {
    this.glow.end();
    this.soft.end();
  }

  get live(): number {
    let n = 0;
    for (const p of this.particles) if (p.active) n++;
    return n;
  }

  clear(): void {
    // La lista de huecos se reconstruye entera: dejarla a medias sería
    // perder partículas para el resto de la partida.
    this.libres.length = 0;
    for (let i = this.particles.length - 1; i >= 0; i--) {
      this.particles[i].active = false;
      this.libres.push(i);
    }
    this.next = 0;
  }

  dispose(): void {
    this.glow.dispose();
    this.soft.dispose();
  }
}
