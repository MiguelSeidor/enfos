/**
 * Un héroe solo, de cuerpo entero, fuera de la partida.
 *
 * Es la vista del selector de colores y también quien hace los retratos: los que
 * hay en `public/portraits` son del héroe con sus colores de serie, y uno pintado
 * de azul con la foto en verde parece otro. La luz y el encuadre son los mismos con
 * los que `tools/hero-portraits.mjs` hizo aquéllos, para que no se note cuál es cuál.
 *
 * Tiene su propio lienzo porque el del juego está dibujando el mapa detrás. Se abre
 * la primera vez que hace falta y se cierra al empezar la partida.
 */

import * as THREE from 'three';
import { clone as cloneSkinned } from 'three/addons/utils/SkeletonUtils.js';
import { getAuthored } from '../build/authoredCharacter';
import { PACK_ROUGHNESS } from '@/art/kaykit';
import { olvidaPaletas, paletaPintada } from './skinPaint';

interface Encuadre {
  yaw: number;
  pitch: number;
  /** Cuánto de la altura de la figura cabe, y a qué altura mira. */
  busto: number;
  entero: number;
}

/** Los mismos números que `HEROES` en `tools/hero-portraits.mjs`. */
const ENCUADRES: Record<string, Encuadre> = {
  bulwark: { yaw: 0.42, pitch: 0.12, busto: 0.78, entero: 1.2 },
  oracle: { yaw: 0.6, pitch: 0.1, busto: 0.95, entero: 1.2 },
  talon: { yaw: 0.75, pitch: 0.1, busto: 0.78, entero: 1.32 },
  vesper: { yaw: 0.55, pitch: 0.1, busto: 0.72, entero: 1.2 },
};
const CORRIENTE: Encuadre = { yaw: 0.5, pitch: 0.1, busto: 0.78, entero: 1.25 };

interface Figura {
  hero: string;
  raiz: THREE.Object3D;
  mezclador: THREE.AnimationMixer;
  materiales: THREE.MeshStandardMaterial[];
  caja: THREE.Box3;
}

export interface Retratos {
  busto: string;
  entero: string;
}

export class HeroStage {
  readonly canvas: HTMLCanvasElement;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.PerspectiveCamera(30, 1, 0.05, 100);
  private figura: Figura | null = null;
  private skin = '';
  private giro = 0;
  private marcha = 0;
  private antes = 0;

  constructor() {
    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
    this.renderer.setClearAlpha(0);
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.canvas = this.renderer.domElement;

    this.scene.add(new THREE.HemisphereLight(0xbcd0e8, 0x2a2420, 1.1));
    const luz = (color: number, fuerza: number, x: number, y: number, z: number): void => {
      const l = new THREE.DirectionalLight(color, fuerza);
      l.position.set(x, y, z);
      this.scene.add(l);
    };
    luz(0xfff0dc, 2.6, -2.4, 3.2, 3.4);
    luz(0x8fb6ff, 2.2, 3.0, 1.8, -2.6);
    luz(0xffd7b0, 0.5, 2.2, 0.4, 2.0);
  }

  /** Pone a ese héroe con esos colores. Falso si no hay modelo suyo. */
  viste(hero: string, skin: string): boolean {
    if (this.figura?.hero !== hero && !this.monta(hero)) return false;
    this.skin = skin;
    const source = getAuthored(`hero.${hero}`)!;
    const mapa = paletaPintada(hero, skin, source);
    for (const m of this.figura!.materiales) m.map = mapa;
    olvidaPaletas(12);
    return true;
  }

  private monta(hero: string): boolean {
    const source = getAuthored(`hero.${hero}`);
    if (!source) return false;
    this.desmonta();
    const raiz = cloneSkinned(source.root);
    const materiales: THREE.MeshStandardMaterial[] = [];
    raiz.traverse((o) => {
      const malla = o as THREE.SkinnedMesh;
      if (!malla.isMesh) return;
      const mapa = (source.materials[0] as THREE.MeshStandardMaterial).map;
      // Uno suyo: el del campo está ajustado al sol del mapa y aquí saldría a oscuras.
      const m = new THREE.MeshStandardMaterial({ map: mapa, roughness: PACK_ROUGHNESS, metalness: 0 });
      malla.material = m;
      malla.frustumCulled = false;
      materiales.push(m);
    });
    raiz.updateMatrixWorld(true);
    const caja = new THREE.Box3().setFromObject(raiz);
    const mezclador = new THREE.AnimationMixer(raiz);
    const clip = source.clips.get('idle') ?? [...source.clips.values()][0];
    if (clip) mezclador.clipAction(clip).play();
    mezclador.update(0.4);
    this.scene.add(raiz);
    this.figura = { hero, raiz, mezclador, materiales, caja };
    this.giro = 0;
    return true;
  }

  private desmonta(): void {
    if (!this.figura) return;
    this.scene.remove(this.figura.raiz);
    this.figura.mezclador.stopAllAction();
    for (const m of this.figura.materiales) m.dispose();
    this.figura = null;
  }

  private encuadra(ancho: number, alto: number, cual: 'busto' | 'entero', giro: number): void {
    const { caja, hero } = this.figura!;
    const e = ENCUADRES[hero] ?? CORRIENTE;
    const h = caja.max.y - caja.min.y;
    const cx = (caja.min.x + caja.max.x) / 2;
    const cz = (caja.min.z + caja.max.z) / 2;
    const y = caja.min.y + h * (cual === 'entero' ? 0.5 : 0.68);
    // En un hueco más estrecho que alto manda el ancho, o se corta el arco.
    const sobra = Math.max(1, 0.95 / (ancho / alto));
    const lejos = (h * e[cual] * (cual === 'entero' ? sobra : 1)) / (2 * Math.tan((this.camera.fov * Math.PI) / 360));
    const yaw = e.yaw + giro;
    this.camera.aspect = ancho / alto;
    this.camera.position.set(cx + Math.sin(yaw) * lejos, y + Math.sin(e.pitch) * lejos, cz + Math.cos(yaw) * lejos);
    this.camera.lookAt(cx, y, cz);
    this.camera.updateProjectionMatrix();
  }

  /** Cuánto se ha girado la figura con el dedo o el ratón, en radianes. */
  gira(radianes: number): void {
    this.giro += radianes;
  }

  /** Empieza a dibujar en el lienzo, al tamaño que tenga en la página. */
  anima(): void {
    if (this.marcha) return;
    this.antes = performance.now();
    const paso = (ahora: number): void => {
      this.marcha = requestAnimationFrame(paso);
      const dt = Math.min(0.1, (ahora - this.antes) / 1000);
      this.antes = ahora;
      const w = this.canvas.clientWidth;
      const h = this.canvas.clientHeight;
      if (!this.figura || w === 0 || h === 0) return;
      const nitidez = Math.min(2, window.devicePixelRatio || 1);
      if (this.canvas.width !== Math.floor(w * nitidez) || this.canvas.height !== Math.floor(h * nitidez)) {
        this.renderer.setPixelRatio(nitidez);
        this.renderer.setSize(w, h, false);
      }
      this.figura.mezclador.update(dt);
      this.encuadra(w, h, 'entero', this.giro);
      this.renderer.render(this.scene, this.camera);
    };
    this.marcha = requestAnimationFrame(paso);
  }

  para(): void {
    cancelAnimationFrame(this.marcha);
    this.marcha = 0;
  }

  /** Las dos fotos de un héroe con unos colores: la de la carta y la del panel. */
  retrata(hero: string, skin: string): Retratos | null {
    const era = this.figura ? { hero: this.figura.hero, skin: this.skin, giro: this.giro } : null;
    if (!this.viste(hero, skin)) return null;
    this.renderer.setPixelRatio(1);
    const foto = (w: number, h: number, cual: 'busto' | 'entero'): string => {
      this.renderer.setSize(w, h, false);
      this.encuadra(w, h, cual, 0);
      this.renderer.render(this.scene, this.camera);
      return this.canvas.toDataURL('image/png');
    };
    const fotos = { busto: foto(384, 384, 'busto'), entero: foto(864, 720, 'entero') };
    if (era) {
      this.viste(era.hero, era.skin);
      this.giro = era.giro;
    }
    return fotos;
  }

  cierra(): void {
    this.para();
    this.desmonta();
    olvidaPaletas(0);
    this.renderer.dispose();
    this.renderer.forceContextLoss();
    this.canvas.remove();
  }
}
