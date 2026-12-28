/**
 * El selector de colores de un héroe.
 *
 * A la izquierda el héroe, que se gira arrastrando; a la derecha los conjuntos ya
 * hechos y, debajo, sus partes una a una. Todo lo que se toca se ve al momento, y
 * nada se guarda hasta pulsar «Usar estos colores».
 *
 * También es dueño de los retratos: mientras no haya partida tiene abierto el
 * escenario que los hace (`units/render/heroStage.ts`).
 */

import { HeroStage } from '@/units/render/heroStage';
import { MUESTRAS, VESTUARIO, coloresDe, guardaSkin, miSkin, skinDe } from '@/units/skins';
import { heroArtKey, setHeroPlates } from './icons';
import './heroLook.css';

export class HeroLook {
  readonly root: HTMLElement;
  /** Alguien ha cambiado de colores, o su retrato acaba de salir. */
  onChange: (hero: string, skin: string) => void = () => {};

  private escena: HeroStage | null = null;
  private readonly hechos = new Set<string>();
  private hero = '';
  private colores: (string | null)[] = [];
  private parte = 0;
  private readonly hueco: HTMLElement;
  private readonly titulo: HTMLElement;
  private readonly conjuntos: HTMLElement;
  private readonly partes: HTMLElement;
  private readonly muestras: HTMLElement;
  private readonly libre: HTMLInputElement;

  constructor(private readonly nombreDe: (hero: string) => string) {
    this.root = document.createElement('div');
    this.root.className = 'hero-look is-hidden';
    this.root.innerHTML = `
      <div class="look-panel ui-panel ui-gilt" role="dialog" aria-modal="true" aria-label="Colores del héroe">
        <div class="look-stage"><span class="look-hint">Arrastra para girarlo</span></div>
        <div class="look-side">
          <h2></h2>
          <div class="look-scroll">
            <h3>Conjuntos</h3>
            <div class="look-packs"></div>
            <h3>A tu gusto</h3>
            <div class="look-parts" role="group" aria-label="Partes"></div>
            <div class="look-swatches"></div>
          </div>
          <div class="look-actions"></div>
        </div>
      </div>`;
    const pide = <T extends HTMLElement>(q: string): T => this.root.querySelector<T>(q)!;
    this.hueco = pide('.look-stage');
    this.titulo = pide('h2');
    this.conjuntos = pide('.look-packs');
    this.partes = pide('.look-parts');
    this.muestras = pide('.look-swatches');

    this.libre = document.createElement('input');
    this.libre.type = 'color';
    this.libre.addEventListener('input', () => this.pinta(this.libre.value.slice(1).toLowerCase()));

    const usar = boton('Usar estos colores', 'menu-btn is-compact', () => {
      const skin = skinDe(this.colores);
      guardaSkin(this.hero, skin);
      this.retrata(this.hero, skin);
      this.close();
      this.onChange(this.hero, skin);
    });
    pide('.look-actions').append(usar, boton('Cancelar', 'menu-btn is-compact subtle', () => this.close()));

    // Girar la figura. `setPointerCapture` para que no se suelte al salirse.
    let x = 0;
    this.hueco.addEventListener('pointerdown', (e) => {
      x = e.clientX;
      this.hueco.setPointerCapture(e.pointerId);
      this.root.classList.add('is-turned');
    });
    this.hueco.addEventListener('pointermove', (e) => {
      if (!this.hueco.hasPointerCapture(e.pointerId)) return;
      this.escena?.gira(-(e.clientX - x) * 0.011);
      x = e.clientX;
    });
    window.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape' || !this.isOpen) return;
      e.preventDefault();
      this.close();
    });
  }

  get isOpen(): boolean {
    return !this.root.classList.contains('is-hidden');
  }

  open(hero: string): void {
    if (!VESTUARIO[hero]) return;
    this.hero = hero;
    this.colores = coloresDe(hero, miSkin(hero));
    this.parte = 0;
    this.titulo.textContent = `Colores de ${this.nombreDe(hero)}`;
    this.root.classList.remove('is-hidden');
    const escena = this.pideEscena();
    if (escena) {
      this.hueco.prepend(escena.canvas);
      escena.anima();
    }
    this.refresca();
    this.root.querySelector<HTMLElement>('.look-pack.is-active, .look-pack')?.focus();
  }

  close(): void {
    this.escena?.para();
    this.root.classList.add('is-hidden');
  }

  /** Un ordenador sin sitio para otro lienzo se queda con los retratos de serie. */
  private pideEscena(): HeroStage | null {
    try {
      this.escena ??= new HeroStage();
    } catch {
      this.escena = null;
    }
    return this.escena;
  }

  /** Hace el retrato de un héroe con sus colores, si no estaba hecho ya. */
  retrata(hero: string, skin: string): void {
    const clave = heroArtKey(hero, skin);
    if (skin === '' || this.hechos.has(clave)) return;
    const fotos = this.pideEscena()?.retrata(hero, skin);
    if (!fotos) return;
    setHeroPlates(clave, fotos.busto, fotos.entero);
    this.hechos.add(clave);
  }

  /** Empieza la partida: suelta la tarjeta gráfica, que la va a necesitar entera. */
  cierraEscena(): void {
    this.close();
    this.escena?.cierra();
    this.escena = null;
  }

  // ── Dibujo ─────────────────────────────────────────────────────────────────

  private pinta(color: string | null): void {
    this.colores[this.parte] = color;
    this.refresca();
  }

  private refresca(): void {
    const vestuario = VESTUARIO[this.hero]!;
    const skin = skinDe(this.colores);
    this.escena?.viste(this.hero, skin);

    if (this.conjuntos.dataset.hero !== this.hero) {
      this.conjuntos.dataset.hero = this.hero;
      this.conjuntos.replaceChildren(
        ...vestuario.conjuntos.map((c) => {
          const b = boton('', 'look-pack', () => {
            this.colores = coloresDe(this.hero, c.skin);
            this.refresca();
          });
          b.dataset.skin = c.skin;
          const tira = document.createElement('span');
          tira.className = 'look-stripe';
          tira.append(...coloresDe(this.hero, c.skin).map((x, i) => gota(x ?? vestuario.partes[i]!.suyo)));
          const nombre = document.createElement('b');
          nombre.textContent = c.nombre;
          b.append(tira, nombre);
          return b;
        }),
      );
      this.partes.replaceChildren(
        ...vestuario.partes.map((p, i) => {
          const b = boton('', 'look-part', () => {
            this.parte = i;
            this.refresca();
          });
          const nombre = document.createElement('span');
          nombre.textContent = p.nombre;
          b.append(gota(p.suyo), nombre);
          return b;
        }),
      );
      const cualquiera = document.createElement('label');
      cualquiera.className = 'look-any';
      cualquiera.append(this.libre, 'Otro color');
      this.muestras.replaceChildren(
        ...MUESTRAS.map((m) => {
          const b = boton('', 'look-swatch', () => this.pinta(m));
          b.style.background = `#${m}`;
          b.dataset.color = m;
          b.setAttribute('aria-label', `Color ${m}`);
          return b;
        }),
        cualquiera,
        boton('El suyo', 'look-own', () => this.pinta(null)),
      );
    }

    for (const b of this.conjuntos.querySelectorAll<HTMLElement>('.look-pack')) {
      marca(b, b.dataset.skin === skin);
    }
    [...this.partes.children].forEach((b, i) => {
      marca(b as HTMLElement, i === this.parte);
      (b.firstElementChild as HTMLElement).style.background = `#${this.colores[i] ?? vestuario.partes[i]!.suyo}`;
    });
    const puesto = this.colores[this.parte] ?? null;
    for (const b of this.muestras.querySelectorAll<HTMLElement>('.look-swatch')) {
      marca(b, b.dataset.color === puesto);
    }
    marca(this.muestras.querySelector<HTMLElement>('.look-own')!, puesto === null);
    this.libre.value = `#${puesto ?? vestuario.partes[this.parte]!.suyo}`;
  }
}

/** Los colores de alguien en unas gotas, para la lista de la sala. */
export function gotasDe(hero: string, skin: string): HTMLElement {
  const tira = document.createElement('span');
  tira.className = 'look-stripe';
  const partes = VESTUARIO[hero]?.partes ?? [];
  tira.append(...coloresDe(hero, skin).map((c, i) => gota(c ?? partes[i]!.suyo)));
  return tira;
}

function marca(b: HTMLElement, si: boolean): void {
  b.classList.toggle('is-active', si);
  b.setAttribute('aria-pressed', String(si));
}

function gota(color: string): HTMLElement {
  const i = document.createElement('i');
  i.style.background = `#${color}`;
  return i;
}

function boton(texto: string, clase: string, alPulsar: () => void): HTMLButtonElement {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = clase;
  b.textContent = texto;
  b.addEventListener('click', alPulsar);
  return b;
}
