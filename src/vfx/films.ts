/**
 * Humo y fuego que se mueven de verdad. Owner: VFX.
 *
 * Una partícula de `quads.ts` es un dibujo quieto que gira y se estira: basta
 * para una chispa, pero una explosión hecha con ellas es un borrón que crece.
 * Aquí cada partícula lleva dentro una película: gas simulado y fotografiado
 * con su propia sombra por `tools/humo.mjs`, que se abre, rueda y se deshace.
 *
 * - **Un solo lote más**, ordenado de atrás hacia delante, y sólo cuesta una
 *   llamada de dibujo cuando hay algo que dibujar.
 * - **Dos clientes.** Las nubes que un efecto pide por su nombre (`FilmSpec`),
 *   y todo el humo y el polvo sueltos de `quads.ts`: se mueven como siempre y
 *   aquí sólo cambia con qué se pintan.
 * - **Humo y fuego en la misma pasada**: el humo tapa, el fuego suma. Por eso
 *   el color sale ya multiplicado por su opacidad.
 * - **Nada depende de ellas.** Sin el archivo, o en calidad baja, los efectos
 *   se dibujan como siempre: ver `plain` en `quads.ts`.
 */

import * as THREE from 'three';
import { visualRng } from '@/core/rng';
import { linearOf } from './quads';
import type { HeightFieldTexture } from './sprites';
import { GROUND_HEIGHT } from './ground';

const LADO = 128;
const COLUMNAS = 32;
/** Gris del primer cuadro de la hoja. Lo pone `tools/humo-empaqueta.mjs`. */
const PRUEBA = 200;
const HOJA = '/vfx/films.webp';
/** Nubes propias a la vez, y las que caben contando el humo suelto. */
const OWN = 320;
const CAPACIDAD = 1024;

interface Film {
  frames: number;
  /** Si guarda calor además de luz y opacidad. */
  fire: boolean;
  /** Dónde cae el suelo de la nube, bajo el centro del cuadro y en fracción de su tamaño. */
  foot: number;
  /** Primer cuadro dentro de la textura. */
  first: number;
}

/** En el orden de la hoja: es el mismo que el de `tools/humo-empaqueta.mjs`. */
const FILMS: Film[] = [
  { frames: 32, fire: true, foot: 0.43, first: 0 },
  { frames: 32, fire: true, foot: 0.43, first: 0 },
  { frames: 32, fire: false, foot: 0.35, first: 0 },
  { frames: 32, fire: false, foot: 0.35, first: 0 },
  { frames: 48, fire: true, foot: 0.47, first: 0 },
];
let cuadros = 0;
for (const f of FILMS) {
  f.first = cuadros;
  cuadros += f.frames;
}

/** Las variantes de cada una: dos explosiones juntas no pueden ser la misma. */
export const FILM = {
  /** Bola de fuego que revienta y se queda en humo. */
  explosion: [0, 1],
  /** Nube fría que se abre: polvo, vapor, humo o veneno, según el color. */
  puff: [2, 3],
  /** Llama viva, sin principio ni fin. */
  flame: [4],
} as const;

export interface FilmSpec {
  film: readonly number[];
  count: number;
  /** Segundos desde que se pidió el efecto. */
  at?: number;
  /** Radio en que nacen, en fracción del tamaño del efecto. */
  ring?: number;
  ringJitter?: number;
  /** Metros del pie sobre el suelo. */
  y?: number;
  /** Metros que se adelanta hacia la cámara. Lo que envuelve a un cuerpo ha de ir delante de él. */
  front?: number;
  /** Lado del cuadro, en metros. La nube ocupa de un tercio a dos tercios. */
  size: [number, number];
  /** El tamaño va en veces el del efecto y no en metros. */
  scaled?: boolean;
  sizeEnd?: number;
  life: [number, number];
  speed?: [number, number];
  rise?: [number, number];
  drag?: number;
  /** Color del humo, y cuánta luz le da. */
  smoke: number;
  light?: number;
  lightEnd?: number;
  /** Color del fuego en el borde: el centro tira solo a blanco. */
  fire?: number;
  heat?: number;
  heatEnd?: number;
  alpha?: number;
  /** Cuánto tapa lo que hay detrás. Una llama casi nada; una humareda, todo. */
  cover?: number;
  fadeIn?: number;
  /** Desde qué momento de su vida se desvanece, además de lo que ya hace sola. */
  fadeFrom?: number;
  /** Giro con que nace, como mucho, en radianes. Poco: la luz viene de arriba. */
  tilt?: number;
  /** Trozo de película que se ve, de 0 a 1. */
  from?: number;
  to?: number;
  /** Menos de 1: va deprisa al principio y se frena. */
  pace?: number;
}

const VERT = /* glsl */ `
attribute vec3 iPos;
attribute vec4 iParams;   // tamaño, giro, opacidad, cuadro
attribute vec4 iSmoke;    // color; el signo de w es el espejo y su valor, cuánto tapa
attribute vec4 iFire;     // color; w, cuánto arde

varying vec2 vUv;
varying float vAlpha;
varying float vAbove;
varying float vSize;
flat varying float vFrame;
flat varying vec4 vSmoke;
flat varying vec4 vFire;

${GROUND_HEIGHT}

void main() {
  vUv = vec2(iSmoke.w < 0.0 ? 1.0 - uv.x : uv.x, uv.y);
  vAlpha = iParams.z;
  vFrame = iParams.w;
  vSmoke = vec4(iSmoke.rgb, abs(iSmoke.w));
  vFire = iFire;
  vSize = iParams.x;

  vec3 camRight = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
  vec3 camUp    = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
  float c = cos(iParams.y);
  float s = sin(iParams.y);
  vec2 p = vec2(position.x * c - position.y * s, position.x * s + position.y * c);
  vec3 at = iPos;
  at.y += max(0.0, 0.3 * iParams.x - (at.y - heightAt(at.xz)));
  vec3 world = at + (camRight * p.x + camUp * p.y) * iParams.x;
  vAbove = world.y - heightAt(world.xz);
  gl_Position = projectionMatrix * viewMatrix * vec4(world, 1.0);
}
`;

const FRAG = /* glsl */ `
precision highp sampler2DArray;
uniform sampler2DArray uFilms;

varying vec2 vUv;
varying float vAlpha;
varying float vAbove;
varying float vSize;
flat varying float vFrame;
flat varying vec4 vSmoke;
flat varying vec4 vFire;

void main() {
  float at = floor(vFrame);
  vec4 t = mix(
    texture(uFilms, vec3(vUv, at)),
    texture(uFilms, vec3(vUv, at + 1.0)),
    vFrame - at
  );
  // Donde toca el suelo se funde con él en vez de cortarse en línea recta.
  float a = t.a * vAlpha * smoothstep(0.0, 0.1 * vSize, vAbove);
  if (a < 0.004) discard;
  float g = t.g;
  vec3 smoke = vSmoke.rgb * t.r * (1.0 - 0.7 * g);
  // El borde rojo, el cuerpo naranja y el corazón casi blanco salen de aquí:
  // cada color se apaga a su ritmo, el del propio fuego el último.
  vec3 fire = vFire.w * mix(vec3(0.12), vec3(1.0), vFire.rgb) * pow(vec3(g), mix(vec3(4.0), vec3(1.3), vFire.rgb));
  gl_FragColor = vec4((smoke * vSmoke.w + fire) * a, a * vSmoke.w);
}
`;

/** Lo que se dibuja de una nube en este fotograma. */
interface Draw {
  depth: number;
  x: number;
  y: number;
  z: number;
  size: number;
  rot: number;
  alpha: number;
  frame: number;
  smoke: [number, number, number];
  /** Signo: espejo. Valor: cuánto tapa. */
  cover: number;
  fire: [number, number, number];
  heat: number;
}

interface Puff {
  alive: boolean;
  film: Film;
  /** Cuerpo al que va pegada, o 0. */
  follow: number;
  x: number;
  /** Altura del pie, no del centro: el centro sube con el tamaño. */
  y: number;
  z: number;
  /** Suelo bajo el cuerpo al que va pegada, para subir y bajar cuestas con él. */
  ground: number;
  vx: number;
  vy: number;
  vz: number;
  drag: number;
  life: number;
  maxLife: number;
  size0: number;
  size1: number;
  front: number;
  rot: number;
  mirror: number;
  cover: number;
  alpha: number;
  fadeIn: number;
  fadeFrom: number;
  from: number;
  to: number;
  pace: number;
  smoke: [number, number, number];
  light0: number;
  light1: number;
  fire: [number, number, number];
  heat0: number;
  heat1: number;
}

const blank = (): Puff => ({
  alive: false,
  film: FILMS[0]!,
  follow: 0,
  x: 0,
  y: 0,
  z: 0,
  ground: 0,
  vx: 0,
  vy: 0,
  vz: 0,
  drag: 0,
  life: 0,
  maxLife: 1,
  size0: 1,
  size1: 1,
  front: 0,
  rot: 0,
  mirror: 1,
  cover: 1,
  alpha: 1,
  fadeIn: 0,
  fadeFrom: 1,
  from: 0,
  to: 1,
  pace: 1,
  smoke: [1, 1, 1],
  light0: 1,
  light1: 1,
  fire: [1, 1, 1],
  heat0: 0,
  heat1: 0,
});

const NO_FIRE: [number, number, number] = [0, 0, 0];

/**
 * Lee la hoja y monta la textura. Va por filas y soltando el hilo entre una y
 * otra: ocho millones de puntos de un tirón serían un parón en mitad del menú.
 * `null` si falta el archivo o si el navegador devuelve otra cosa que la que se
 * le dio, que es lo que hacen los que se protegen de que los identifiquen.
 */
async function readSheet(url: string): Promise<THREE.DataArrayTexture | null> {
  const img = new Image();
  img.src = url;
  await img.decode();
  const canvas = document.createElement('canvas');
  canvas.width = COLUMNAS * LADO;
  canvas.height = LADO;
  const g = canvas.getContext('2d', { willReadFrequently: true });
  if (!g || img.naturalWidth !== canvas.width) return null;

  const data = new Uint8Array(cuadros * LADO * LADO * 4);
  /** De cada cuadro de la hoja, en qué capa y en qué canal cae. */
  const where: [number, number][] = [[-1, 0]];
  for (const f of FILMS)
    for (const channel of f.fire ? [0, 3, 1] : [0, 3])
      for (let i = 0; i < f.frames; i++) where.push([f.first + i, channel]);

  for (let row = 0; row * COLUMNAS < where.length; row++) {
    g.drawImage(img, 0, -row * LADO);
    const px = g.getImageData(0, 0, canvas.width, LADO).data;
    if (row === 0) {
      const mid = px[((LADO >> 1) * canvas.width + (LADO >> 1)) * 4]!;
      if (Math.abs(mid - PRUEBA) > 12) return null;
    }
    for (let col = 0; col < COLUMNAS; col++) {
      const to = where[row * COLUMNAS + col];
      if (!to || to[0] < 0) continue;
      const base = to[0] * LADO * LADO * 4 + to[1];
      for (let y = 0; y < LADO; y++)
        for (let x = 0; x < LADO; x++) {
          const v = px[(y * canvas.width + col * LADO + x) * 4]!;
          // La compresión deja un velo de dos o tres grises donde no hay nada.
          // La fila 0 de la textura es la de abajo.
          data[base + ((LADO - 1 - y) * LADO + x) * 4] = to[1] === 3 ? Math.max(0, v - 5) * 1.02 : v;
        }
    }
    await new Promise((r) => setTimeout(r));
  }

  const tex = new THREE.DataArrayTexture(data, LADO, LADO, cuadros);
  tex.colorSpace = THREE.NoColorSpace;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.generateMipmaps = true;
  tex.name = 'vfx:films';
  tex.needsUpdate = true;
  return tex;
}

export class FilmSystem {
  readonly mesh: THREE.Mesh;
  private readonly geometry = new THREE.InstancedBufferGeometry();
  private readonly material: THREE.ShaderMaterial;
  private readonly attributes: THREE.InstancedBufferAttribute[];
  private readonly pos = new Float32Array(CAPACIDAD * 3);
  private readonly params = new Float32Array(CAPACIDAD * 4);
  private readonly smoke = new Float32Array(CAPACIDAD * 4);
  private readonly fire = new Float32Array(CAPACIDAD * 4);
  private readonly puffs = Array.from({ length: OWN }, blank);
  private readonly draws: Draw[] = Array.from({ length: CAPACIDAD }, () => ({
    depth: 0,
    x: 0,
    y: 0,
    z: 0,
    size: 0,
    rot: 0,
    alpha: 0,
    frame: 0,
    smoke: [0, 0, 0],
    cover: 1,
    fire: NO_FIRE,
    heat: 0,
  }));
  private order: Draw[] = [];
  private view: ArrayLike<number> | null = null;
  private next = 0;
  private asked = false;
  private texture: THREE.DataArrayTexture | null = null;

  constructor(height: HeightFieldTexture) {
    const base = new THREE.PlaneGeometry(1, 1);
    this.geometry.index = base.index;
    this.geometry.setAttribute('position', base.getAttribute('position'));
    this.geometry.setAttribute('uv', base.getAttribute('uv'));
    base.dispose();
    const add = (name: string, array: Float32Array, size: number): THREE.InstancedBufferAttribute => {
      const a = new THREE.InstancedBufferAttribute(array, size);
      a.setUsage(THREE.DynamicDrawUsage);
      this.geometry.setAttribute(name, a);
      return a;
    };
    this.attributes = [
      add('iPos', this.pos, 3),
      add('iParams', this.params, 4),
      add('iSmoke', this.smoke, 4),
      add('iFire', this.fire, 4),
    ];
    this.geometry.instanceCount = 0;
    this.geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e6);

    this.material = new THREE.ShaderMaterial({
      uniforms: {
        uFilms: { value: null },
        uHeight: { value: height.texture },
        uHeightMin: { value: height.min },
        uHeightSize: { value: height.size },
        uHeightRange: { value: height.range },
      },
      vertexShader: VERT,
      fragmentShader: FRAG,
      transparent: true,
      premultipliedAlpha: true,
      depthWrite: false,
      depthTest: true,
      side: THREE.DoubleSide,
      toneMapped: false,
    });
    this.mesh = new THREE.Mesh(this.geometry, this.material);
    this.mesh.frustumCulled = false;
    this.mesh.matrixAutoUpdate = false;
    this.mesh.visible = false;
    // Encima del polvo suelto y debajo de las chispas.
    this.mesh.renderOrder = 11.5;
  }

  get ready(): boolean {
    return this.texture !== null;
  }

  /** Pide la hoja una sola vez. `upload` la deja en la gráfica antes de que haga falta. */
  load(upload: (tex: THREE.Texture) => void): void {
    if (this.asked) return;
    this.asked = true;
    readSheet(HOJA).then(
      (tex) => {
        if (!tex) return;
        this.material.uniforms.uFilms!.value = tex;
        upload(tex);
        this.texture = tex;
      },
      () => {},
    );
  }

  play(
    spec: FilmSpec,
    x: number,
    groundY: number,
    z: number,
    scale: number,
    budget: number,
    follow = 0,
  ): void {
    const rng = visualRng;
    const count = Math.max(1, Math.round(spec.count * budget));
    const turn = rng.next() * Math.PI * 2;
    const smoke = linearOf(spec.smoke);
    const fire = linearOf(spec.fire ?? 0xffa030);
    const unit = spec.scaled ? scale : 1;
    const pick = Math.floor(rng.next() * spec.film.length);
    const tilt = spec.tilt ?? 0.3;
    for (let i = 0; i < count; i++) {
      const p = this.puffs[this.next]!;
      this.next = (this.next + 1) % OWN;
      const film = FILMS[spec.film[(pick + i) % spec.film.length]!]!;
      const ang = turn + ((i + rng.next() * 0.7) / count) * Math.PI * 2;
      const sa = Math.sin(ang);
      const ca = Math.cos(ang);
      const r = scale * Math.max(0, (spec.ring ?? 0) + (rng.next() - 0.5) * (spec.ringJitter ?? 0));
      const speed = spec.speed ? rng.range(spec.speed[0], spec.speed[1]) : 0;
      p.alive = true;
      p.follow = follow;
      p.film = film;
      p.x = x + sa * r;
      p.z = z + ca * r;
      p.y = groundY + (spec.y ?? 0);
      p.ground = groundY;
      p.vx = sa * speed;
      p.vz = ca * speed;
      p.vy = spec.rise ? rng.range(spec.rise[0], spec.rise[1]) : 0;
      p.drag = spec.drag ?? 0;
      p.maxLife = rng.range(spec.life[0], spec.life[1]);
      p.life = p.maxLife;
      p.size0 = rng.range(spec.size[0], spec.size[1]) * unit;
      p.size1 = p.size0 * (spec.sizeEnd ?? 1);
      p.front = spec.front ?? 0;
      p.rot = (rng.next() * 2 - 1) * tilt;
      p.mirror = rng.next() < 0.5 ? -1 : 1;
      p.cover = spec.cover ?? 1;
      p.alpha = spec.alpha ?? 1;
      p.fadeIn = spec.fadeIn ?? 0;
      p.fadeFrom = spec.fadeFrom ?? 0.7;
      p.from = spec.from ?? 0;
      p.to = spec.to ?? 1;
      if (spec.film === FILM.flame) {
        // Una llama no empieza ni acaba: se coge un trozo cualquiera.
        const span = Math.min(1, (p.maxLife * 30) / film.frames);
        p.from = rng.next() * (1 - span);
        p.to = p.from + span;
      }
      p.pace = spec.pace ?? 1;
      p.smoke = smoke;
      p.light0 = spec.light ?? 1;
      p.light1 = spec.lightEnd ?? p.light0;
      p.fire = fire;
      p.heat0 = film.fire ? (spec.heat ?? 0) : 0;
      p.heat1 = film.fire ? (spec.heatEnd ?? p.heat0) : 0;
    }
  }

  begin(camera: THREE.Camera | null): void {
    this.order.length = 0;
    this.view = camera?.matrixWorldInverse.elements ?? null;
  }

  private draw(x: number, y: number, z: number): Draw | null {
    const d = this.draws[this.order.length];
    if (!d) return null;
    const m = this.view;
    d.x = x;
    d.y = y;
    d.z = z;
    d.depth = m ? m[2]! * x + m[6]! * y + m[10]! * z : 0;
    this.order.push(d);
    return d;
  }

  /**
   * Una partícula de humo o polvo de `quads.ts`, pintada con la película de la
   * nube. `t` es por dónde va su vida; `seed`, cualquier número suyo que no
   * cambie. `false` si ya no cabe, y entonces se pinta como antes.
   */
  puff(
    x: number,
    y: number,
    z: number,
    size: number,
    rot: number,
    r: number,
    g: number,
    b: number,
    alpha: number,
    t: number,
    seed: number,
  ): boolean {
    const d = this.draw(x, y, z);
    if (!d) return false;
    const film = FILMS[FILM.puff[seed & 1]!]!;
    // La nube no llena su cuadro como lo llenaba el dibujo.
    d.size = size * 1.4;
    // Un giro entero le pondría la sombra encima; éste se queda en un cabeceo.
    d.rot = Math.sin(rot) * 0.35;
    d.alpha = alpha;
    d.frame = film.first + (0.12 + 0.88 * t) * (film.frames - 1.001);
    d.smoke[0] = r;
    d.smoke[1] = g;
    d.smoke[2] = b;
    d.cover = seed & 2 ? 1 : -1;
    d.fire = NO_FIRE;
    d.heat = 0;
    return true;
  }

  /** Avanza las nubes propias. `where` dice dónde pisa un cuerpo, si sigue ahí. */
  simulate(dt: number, where: (id: number) => { x: number; y: number; z: number } | null): void {
    const stick = 1 - Math.exp(-18 * dt);
    for (const p of this.puffs) {
      if (!p.alive) continue;
      p.life -= dt;
      if (p.life <= 0) {
        p.alive = false;
        continue;
      }
      if (p.follow !== 0) {
        const at = where(p.follow);
        if (at) {
          // Un pelo por detrás: el fuego de quien corre se queda atrás.
          p.x += (at.x - p.x) * stick;
          p.z += (at.z - p.z) * stick;
          p.y += at.y - p.ground;
          p.ground = at.y;
        } else p.follow = 0;
      }
      if (p.drag > 0) {
        const k = Math.exp(-p.drag * dt);
        p.vx *= k;
        p.vy *= k;
        p.vz *= k;
      }
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.z += p.vz * dt;

      const t = 1 - p.life / p.maxLife;
      const size = p.size0 + (p.size1 - p.size0) * t;
      const m = p.front === 0 ? null : this.view;
      const d = this.draw(
        p.x + (m ? m[2]! * p.front : 0),
        p.y + p.film.foot * size + (m ? m[6]! * p.front : 0),
        p.z + (m ? m[10]! * p.front : 0),
      );
      if (!d) continue;
      const u = p.from + (p.to - p.from) * (p.pace === 1 ? t : Math.pow(t, p.pace));
      let a = p.alpha;
      if (t < p.fadeIn) a *= t / p.fadeIn;
      if (t > p.fadeFrom) a *= 1 - (t - p.fadeFrom) / (1 - p.fadeFrom);
      const light = p.light0 + (p.light1 - p.light0) * t;
      d.size = size;
      d.rot = p.rot;
      d.alpha = a;
      d.frame = p.film.first + Math.max(0, Math.min(1, u)) * (p.film.frames - 1.001);
      d.smoke[0] = p.smoke[0] * light;
      d.smoke[1] = p.smoke[1] * light;
      d.smoke[2] = p.smoke[2] * light;
      d.cover = p.mirror * p.cover;
      d.fire = p.fire;
      d.heat = p.heat0 + (p.heat1 - p.heat0) * t;
    }
  }

  /** Lo escribe todo, de lo más lejano a lo más cercano. */
  end(): void {
    const list = this.order;
    this.mesh.visible = list.length > 0;
    this.geometry.instanceCount = list.length;
    if (list.length === 0) return;
    list.sort((a, b) => a.depth - b.depth);
    for (let i = 0; i < list.length; i++) {
      const d = list[i]!;
      const i3 = i * 3;
      const i4 = i * 4;
      this.pos[i3] = d.x;
      this.pos[i3 + 1] = d.y;
      this.pos[i3 + 2] = d.z;
      this.params[i4] = d.size;
      this.params[i4 + 1] = d.rot;
      this.params[i4 + 2] = d.alpha;
      this.params[i4 + 3] = d.frame;
      this.smoke[i4] = d.smoke[0];
      this.smoke[i4 + 1] = d.smoke[1];
      this.smoke[i4 + 2] = d.smoke[2];
      this.smoke[i4 + 3] = d.cover;
      this.fire[i4] = d.fire[0];
      this.fire[i4 + 1] = d.fire[1];
      this.fire[i4 + 2] = d.fire[2];
      this.fire[i4 + 3] = d.heat;
    }
    for (const a of this.attributes) {
      a.clearUpdateRanges();
      a.addUpdateRange(0, list.length * a.itemSize);
      a.needsUpdate = true;
    }
  }

  get drawn(): number {
    return this.geometry.instanceCount;
  }

  clear(): void {
    for (const p of this.puffs) p.alive = false;
  }

  dispose(): void {
    this.geometry.dispose();
    this.material.dispose();
    this.texture?.dispose();
    this.mesh.removeFromParent();
  }
}
