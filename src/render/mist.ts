/**
 * Niebla con volumen: el aire bajo del mapa coge el sol y también la sombra.
 *
 * La bruma de `effects/atmosphere.ts` es una cuenta por píxel que no sabe qué
 * hay entre la cámara y el suelo, así que tiñe igual el aire al sol que el que
 * queda detrás de un muro. Ésta recorre cada mirada a pasos y pregunta en cada
 * uno al mapa de sombras si ahí da el sol: de eso salen los haces entre las
 * murallas.
 *
 * Se calcula a menos resolución que la imagen y se suaviza mirando la distancia,
 * para que no se derrame por los bordes de lo que está delante.
 *
 * Lo que guarda por píxel: luz de sol, luz de cielo, cuánto deja ver y a qué
 * distancia termina la mirada.
 */

import * as THREE from 'three';
import { Pass } from 'postprocessing';
import { waterMap } from '@/art/waterMap';
import { fx } from './fx';

/** Pensada para el suelo del carril (3 m) y la cañada (-3 m). */
const MIST = {
  /** Espesor a la altura de `base`. */
  density: 0.025,
  /** Metros en los que se queda en un tercio. */
  fall: 5,
  base: -2,
  /** Por encima no hay niebla que recorrer. */
  ceiling: 17,
};

const VERTEX = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = position.xy * 0.5 + 0.5;
  gl_Position = vec4(position.xy, 1.0, 1.0);
}`;

const MARCH = /* glsl */ `
#include <packing>
uniform highp sampler2D uDepth;
uniform highp sampler2D uShadow;
uniform sampler2D uDrift;
uniform mat4 uShadowMatrix;
uniform mat4 uInvProjection;
uniform mat4 uCamWorld;
uniform vec3 uCamPos;
uniform vec3 uSunDir;
uniform vec4 uMist; // espesor, 1/caida, base, techo
uniform float uTime;
uniform int uSteps;
varying vec2 vUv;

void main() {
  float depth = textureLod(uDepth, vUv, 0.0).r;
  vec4 v = uInvProjection * vec4(vUv * 2.0 - 1.0, depth * 2.0 - 1.0, 1.0);
  vec3 ray = (uCamWorld * vec4(v.xyz / v.w, 1.0)).xyz - uCamPos;
  float far = length(ray);
  ray /= far;

  float near = ray.y < -0.001 ? max((uCamPos.y - uMist.w) / -ray.y, 0.0) : 0.0;
  float stride = (min(far, near + 90.0) - near) / float(uSteps);
  if (stride <= 0.0) {
    gl_FragColor = vec4(0.0, 0.0, 1.0, far);
    return;
  }

  // Cada pixel empieza un poco antes o despues que su vecino: los escalones se
  // vuelven grano y el grano se borra al suavizar.
  float shift = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
  vec3 p = uCamPos + ray * (near + stride * shift);
  float sun = 0.0;
  float sky = 0.0;
  float clear = 1.0;
  for (int i = 0; i < 32; i ++) {
    if (i >= uSteps) break;
    // Jirones que arrastra el viento.
    float big = textureLod(uDrift, p.xz * 0.0085 + vec2(0.0042, 0.0026) * uTime, 0.0).a;
    float fine = textureLod(uDrift, p.xz * 0.027 + p.y * vec2(0.021, -0.017) - vec2(0.0068, -0.0037) * uTime, 0.0).a;
    float wisps = smoothstep(0.34, 0.72, big * 0.62 + fine * 0.38);
    float thick = uMist.x * exp(-max(p.y - uMist.z, -2.0) * uMist.y) * (0.35 + 1.5 * wisps);
    float kept = exp(-thick * stride);
    vec3 at = (uShadowMatrix * vec4(p, 1.0)).xyz;
    float lit = 1.0;
    if (at.x > 0.0 && at.x < 1.0 && at.y > 0.0 && at.y < 1.0 && at.z < 1.0) {
      lit = step(at.z - 0.0006, unpackRGBAToDepth(textureLod(uShadow, at.xy, 0.0)));
    }
    float gives = clear * (1.0 - kept);
    sun += gives * lit;
    sky += gives;
    clear *= kept;
    p += ray * stride;
  }
  // Mirando hacia el sol la niebla brilla mucho mas que de espaldas a el.
  float toward = dot(ray, uSunDir) * 0.5 + 0.5;
  gl_FragColor = vec4(sun * mix(0.55, 2.4, toward * toward), sky, clear, far);
}`;

const SOFTEN = /* glsl */ `
uniform highp sampler2D uRaw;
uniform vec2 uTexel;
varying vec2 vUv;
void main() {
  vec4 here = textureLod(uRaw, vUv, 0.0);
  vec4 sum = vec4(here.xyz, 1.0);
  for (int y = -2; y <= 2; y ++) {
    for (int x = -2; x <= 2; x ++) {
      if (x == 0 && y == 0) continue;
      vec4 s = textureLod(uRaw, vUv + vec2(float(x), float(y)) * uTexel, 0.0);
      float w = exp(-abs(s.w - here.w) * 0.7);
      sum += vec4(s.xyz, 1.0) * w;
    }
  }
  gl_FragColor = vec4(sum.xyz / sum.w, here.w);
}`;

function screen(fragmentShader: string, uniforms: Record<string, THREE.IUniform>): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    vertexShader: VERTEX,
    fragmentShader,
    uniforms,
    blending: THREE.NoBlending,
    depthTest: false,
    depthWrite: false,
    toneMapped: false,
  });
}

function buffer(name: string): THREE.WebGLRenderTarget {
  const t = new THREE.WebGLRenderTarget(16, 16, {
    type: THREE.HalfFloatType,
    minFilter: THREE.NearestFilter,
    magFilter: THREE.NearestFilter,
    depthBuffer: false,
  });
  t.texture.name = name;
  return t;
}

export class MistPass extends Pass {
  private readonly march: THREE.ShaderMaterial;
  private readonly soften: THREE.ShaderMaterial;
  private readonly raw = buffer('mist.raw');
  private readonly done = buffer('mist');
  private readonly full = new THREE.Vector2(16, 16);
  readonly size = new THREE.Vector2(16, 16);
  private scale = 0.5;
  /** Hay niebla de este fotograma que leer. */
  ready = false;

  constructor(
    private readonly eye: THREE.PerspectiveCamera,
    private readonly sun: THREE.DirectionalLight,
  ) {
    super('MistPass');
    this.needsDepthTexture = true;
    this.needsSwap = false;
    this.march = screen(MARCH, {
      uDepth: { value: null },
      uShadow: { value: null },
      uDrift: { value: waterMap() },
      uShadowMatrix: { value: sun.shadow.matrix },
      uInvProjection: { value: eye.projectionMatrixInverse },
      uCamWorld: { value: eye.matrixWorld },
      uCamPos: { value: new THREE.Vector3() },
      uSunDir: fx.sunDir,
      uMist: { value: new THREE.Vector4(MIST.density, 1 / MIST.fall, MIST.base, MIST.ceiling) },
      uTime: fx.time,
      uSteps: { value: 12 },
    });
    this.soften = screen(SOFTEN, {
      uRaw: { value: this.raw.texture },
      uTexel: { value: new THREE.Vector2() },
    });
  }

  get texture(): THREE.Texture {
    return this.done.texture;
  }

  /** `scale` 0 la apaga. */
  configure(scale: number, steps: number): void {
    this.enabled = scale > 0;
    this.ready = false;
    if (!this.enabled) return;
    this.scale = scale;
    this.march.uniforms.uSteps!.value = steps;
    this.setSize(this.full.x, this.full.y);
  }

  override setDepthTexture(depth: THREE.Texture): void {
    this.march.uniforms.uDepth!.value = depth;
  }

  override setSize(width: number, height: number): void {
    this.full.set(width, height);
    if (!this.enabled) return;
    const w = Math.max(16, Math.round(width * this.scale));
    const h = Math.max(16, Math.round(height * this.scale));
    this.size.set(w, h);
    this.raw.setSize(w, h);
    this.done.setSize(w, h);
    (this.soften.uniforms.uTexel!.value as THREE.Vector2).set(1 / w, 1 / h);
  }

  override render(renderer: THREE.WebGLRenderer): void {
    const map = this.sun.shadow.map;
    this.ready = map !== null;
    if (!map) return;
    this.march.uniforms.uShadow!.value = map.texture;
    this.eye.getWorldPosition(this.march.uniforms.uCamPos!.value as THREE.Vector3);

    this.fullscreenMaterial = this.march;
    renderer.setRenderTarget(this.raw);
    renderer.render(this.scene, this.camera);
    this.fullscreenMaterial = this.soften;
    renderer.setRenderTarget(this.done);
    renderer.render(this.scene, this.camera);
  }
}
