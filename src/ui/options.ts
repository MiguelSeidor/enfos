/**
 * Options panel. Owner: UI.
 *
 * Every control here is wired to something that actually changes: the entry was
 * greyed out for two builds because a settings menu that only stores values is
 * worse than no settings menu at all. If a setting cannot be applied, it does
 * not belong in this file.
 *
 * Values persist in `localStorage` under one key so a reload keeps the player's
 * choices, and `apply()` is called once at boot as well as on every change —
 * the stored state and the live state are never allowed to disagree.
 */

import type { RenderService } from '@/core/services';
import { TIERS, isTier } from '@/render/governor';
import { graphics } from '@/render/hardware';
import { defaultQualityTier, type QualityTier } from '@/render/renderer';
import './options.css';

const STORAGE_KEY = 'nucleo-eterno.settings.v1';

export interface Settings {
  quality: QualityTier;
  /** Deja que el juego baje la calidad un rato cuando va a tirones. */
  autoQuality: boolean;
  edgeScroll: boolean;
  panSpeed: number;
  minimap: boolean;
  damageNumbers: boolean;
  /** Menos partículas; los avisos, radios y haces no se tocan. */
  effects: 'full' | 'reduced';
  cameraShake: boolean;
  masterVolume: number;
  sfxVolume: number;
  ambientVolume: number;
  musicVolume: number;
}

/**
 * A function rather than a constant because the graphics default is decided by
 * the device: a phone must not boot into the desktop tier while the player
 * waits for the menu to tell them why it is a slideshow. Anything the player
 * picks here is stored and wins over this on every later visit, so the guess is
 * only ever made once.
 */
function defaults(): Settings {
  return {
    quality: defaultQualityTier(),
    autoQuality: true,
    edgeScroll: true,
    panSpeed: 0.85,
    minimap: true,
    damageNumbers: true,
    effects: 'full',
    cameraShake: true,
    masterVolume: 0.8,
    sfxVolume: 1,
    ambientVolume: 0.6,
    musicVolume: 0.5,
  };
}

const QUALITY_LABELS: Record<QualityTier, string> = {
  low: 'Baja',
  medium: 'Media',
  high: 'Alta',
  ultra: 'Ultra',
};

/** Lo que puede valer cada número. Fuera de ahí se ajusta al extremo. */
const RANGES: Partial<Record<keyof Settings, readonly [number, number]>> = {
  panSpeed: [0.35, 1.8],
  masterVolume: [0, 1],
  sfxVolume: [0, 1],
  ambientVolume: [0, 1],
  musicVolume: [0, 1],
};

export function loadSettings(): Settings {
  const out = defaults();
  let stored: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}');
    if (typeof parsed !== 'object' || parsed === null) return out;
    stored = parsed as Record<string, unknown>;
  } catch {
    return out;
  }
  // One by one, and only what still means something. A stored blob from another
  // build is missing keys or carries values that no longer exist, and a quality
  // the renderer does not know stopped the game from starting at all.
  const target = out as unknown as Record<string, unknown>;
  for (const key of Object.keys(out) as (keyof Settings)[]) {
    if (!Object.hasOwn(stored, key)) continue;
    const value = stored[key];
    if (key === 'quality') {
      if (isTier(value)) out.quality = value;
    } else if (key === 'effects') {
      if (value === 'full' || value === 'reduced') out.effects = value;
    } else if (typeof out[key] === 'boolean') {
      if (typeof value === 'boolean') target[key] = value;
    } else if (typeof value === 'number' && Number.isFinite(value)) {
      const [min, max] = RANGES[key]!;
      target[key] = Math.min(max, Math.max(min, value));
    }
  }
  return out;
}

function saveSettings(settings: Settings): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // Private-browsing quota failures must not take the menu down with them.
  }
}

export class OptionsPanel {
  readonly root: HTMLElement;
  private readonly settings: Settings;
  /** Called whenever a value changes, saying which, and once at boot without it. */
  private readonly onApply: (s: Settings, changed?: keyof Settings) => void;
  /** Lo que se está dibujando de verdad, cuando no es lo elegido. */
  private readonly running: HTMLElement;
  private runningTimer = 0;
  onClose: () => void = () => {};

  constructor(
    private readonly render: Pick<RenderService, 'quality' | 'requestedQuality' | 'renderScale'>,
    onApply: (s: Settings, changed?: keyof Settings) => void,
  ) {
    this.settings = loadSettings();
    this.onApply = onApply;

    this.root = document.createElement('div');
    this.root.className = 'options is-hidden';

    const panel = document.createElement('div');
    panel.className = 'options-panel ui-panel ui-gilt';

    const head = document.createElement('div');
    head.className = 'options-head';
    const h2 = document.createElement('h2');
    h2.textContent = 'Opciones';
    head.appendChild(h2);

    const body = document.createElement('div');
    body.className = 'options-body';

    const quality = this.choice(
      'quality',
      'Calidad gráfica',
      'Sombras, luz, agua, niebla y resolución',
      TIERS.map((t) => ({ value: t, label: QUALITY_LABELS[t] })),
    );
    this.running = document.createElement('i');
    this.running.className = 'options-running';
    this.running.hidden = true;
    if (graphics.name) {
      const card = document.createElement('i');
      card.textContent = `Este equipo dibuja con: ${graphics.kind === 'software' ? 'el procesador, sin tarjeta gráfica' : graphics.name}`;
      quality.querySelector('.options-label')!.appendChild(card);
    }
    quality.querySelector('.options-label')!.appendChild(this.running);
    body.append(
      quality,
      this.toggle('autoQuality', 'Ajuste automático', 'Si el juego va a tirones, baja la calidad un rato y luego la devuelve'),
      this.choice('effects', 'Efectos', 'Reducidos: menos chispas y humo. Los avisos y los radios se ven igual', [
        { value: 'full', label: 'Completos' },
        { value: 'reduced', label: 'Reducidos' },
      ]),
      this.toggle('cameraShake', 'Sacudida de cámara', 'La pantalla tiembla con los golpes grandes'),
      this.toggle('edgeScroll', 'Desplazamiento por bordes', 'Mueve la cámara al llevar el cursor al borde'),
      this.slider('panSpeed', 'Velocidad de cámara'),
      this.toggle('minimap', 'Minimapa', 'Muestra el minimapa en la esquina inferior'),
      this.toggle('damageNumbers', 'Números de daño', 'Cifras flotantes sobre los objetivos golpeados'),
      this.slider('masterVolume', 'Volumen general'),
      this.slider('sfxVolume', 'Efectos y avisos'),
      this.slider('musicVolume', 'Música'),
      this.slider('ambientVolume', 'Ambiente'),
    );

    const foot = document.createElement('div');
    foot.className = 'options-foot';
    const back = document.createElement('button');
    back.className = 'menu-btn is-compact';
    back.textContent = 'Volver';
    back.addEventListener('click', () => this.close());
    foot.appendChild(back);

    panel.append(head, body, foot);
    this.root.appendChild(panel);

    // Esc closes, and a click on the scrim behind the panel does too.
    this.root.addEventListener('click', (e) => {
      if (e.target === this.root) this.close();
    });
  }

  /** Current values. Safe to read every frame; nothing is allocated. */
  get values(): Readonly<Settings> {
    return this.settings;
  }

  open(): void {
    this.root.classList.remove('is-hidden');
    this.syncRunning();
    clearInterval(this.runningTimer);
    this.runningTimer = window.setInterval(() => this.syncRunning(), 500);
  }

  close(): void {
    this.root.classList.add('is-hidden');
    clearInterval(this.runningTimer);
    this.onClose();
  }

  /**
   * Dice cuándo se está viendo menos de lo elegido, y por qué.
   *
   * El ajuste automático bajaba sin avisar: con «Ultra» marcado se podía estar
   * jugando en «Media» y parecía que el botón no hacía nada.
   */
  private syncRunning(): void {
    const { quality, requestedQuality, renderScale } = this.render;
    const lowered = quality !== requestedQuality || renderScale < 1;
    this.running.hidden = !lowered;
    if (!lowered) return;
    const less = renderScale < 1 ? ' y con menos resolución' : '';
    this.running.textContent = `Ahora mismo va en ${QUALITY_LABELS[quality].toLowerCase()}${less} para no ir a tirones`;
  }

  get isOpen(): boolean {
    return !this.root.classList.contains('is-hidden');
  }

  /** Pushes the stored settings into the live systems. */
  apply(): void {
    this.onApply(this.settings);
  }

  private commit<K extends keyof Settings>(key: K, value: Settings[K]): void {
    this.settings[key] = value;
    saveSettings(this.settings);
    this.onApply(this.settings, key);
    if (this.isOpen) this.syncRunning();
  }

  private row(label: string, hint?: string): { root: HTMLElement; control: HTMLElement } {
    const root = document.createElement('div');
    root.className = 'options-row';
    const text = document.createElement('div');
    text.className = 'options-label';
    const b = document.createElement('b');
    b.textContent = label;
    text.appendChild(b);
    if (hint) {
      const i = document.createElement('i');
      i.textContent = hint;
      text.appendChild(i);
    }
    const control = document.createElement('div');
    control.className = 'options-control';
    root.append(text, control);
    return { root, control };
  }

  private choice<K extends 'quality' | 'effects'>(
    key: K,
    label: string,
    hint: string,
    options: { value: Settings[K]; label: string }[],
  ): HTMLElement {
    const { root, control } = this.row(label, hint);
    root.dataset.setting = key;
    const buttons: HTMLButtonElement[] = [];
    const sync = (): void => {
      for (const btn of buttons) {
        const on = btn.dataset.value === this.settings[key];
        btn.classList.toggle('is-active', on);
        btn.setAttribute('aria-pressed', String(on));
      }
    };
    for (const opt of options) {
      const btn = document.createElement('button');
      btn.className = 'options-seg';
      btn.dataset.value = opt.value;
      btn.textContent = opt.label;
      btn.addEventListener('click', () => {
        this.commit(key, opt.value);
        sync();
      });
      buttons.push(btn);
      control.appendChild(btn);
    }
    sync();
    return root;
  }

  private toggle(
    key: 'autoQuality' | 'cameraShake' | 'edgeScroll' | 'minimap' | 'damageNumbers',
    label: string,
    hint: string,
  ): HTMLElement {
    const { root, control } = this.row(label, hint);
    root.dataset.setting = key;
    const btn = document.createElement('button');
    btn.className = 'options-switch';
    const sync = (): void => {
      const on = this.settings[key];
      btn.classList.toggle('is-on', on);
      btn.textContent = on ? 'Activado' : 'Desactivado';
      btn.setAttribute('aria-pressed', String(on));
    };
    btn.addEventListener('click', () => {
      this.commit(key, !this.settings[key]);
      sync();
    });
    sync();
    control.appendChild(btn);
    return root;
  }

  private slider(
    key: 'panSpeed' | 'masterVolume' | 'sfxVolume' | 'musicVolume' | 'ambientVolume',
    label: string,
  ): HTMLElement {
    const [min, max] = RANGES[key]!;
    const { root, control } = this.row(label);
    root.dataset.setting = key;
    const input = document.createElement('input');
    input.type = 'range';
    input.className = 'options-range';
    input.min = String(min);
    input.max = String(max);
    input.step = '0.05';
    input.value = String(this.settings[key]);
    input.setAttribute('aria-label', label);
    const read = document.createElement('span');
    read.className = 'options-read';
    const sync = (): void => {
      read.textContent = `${Math.round((this.settings[key] / max) * 100)}%`;
    };
    input.addEventListener('input', () => {
      this.commit(key, Number(input.value));
      sync();
    });
    sync();
    control.append(input, read);
    return root;
  }
}
