/**
 * The draft screen. Owner: UI.
 *
 * Three cards, one decision, and nothing else on screen. It is the only moment
 * in a match when the player is NOT being asked to watch the lane, so it is the
 * only panel allowed to take the whole frame.
 *
 * It is a thin view, like `LevelPanel`: it never holds what the hero owns, it
 * reads the draft module when it opens and sends a command when the player
 * chooses. The simulation decides when the cards go away -- the panel closes
 * because the offer it was showing is gone, not because it was clicked.
 *
 * ## Motion
 *
 * The cards are the only thing that animates. They arrive staggered, scaled
 * from 0.94 rather than from nothing, because an object that grows from zero
 * reads as conjured and these are supposed to be dealt. The player will see
 * this screen perhaps fifteen times in a run, which is rare enough to deserve
 * a flourish and far too often for a long one: 260 ms, strong ease-out, done.
 */

import { glyph as paint } from './icons';
import { cardElements } from '@/gameplay/draft';
import { unirCifras } from './cifras';
import type { DraftCard, DraftEvolution, DraftFamily, Element as CardElement } from '@/gameplay/draft';

export interface DraftCardView {
  card: DraftCard;
  /** The rank the player would be taking -- current plus one. */
  rank: number;
  /** The evolution this pick would complete, if any. */
  evolution: DraftEvolution | null;
}

export interface DraftPanelCallbacks {
  pick: (cardId: string) => void;
  /** Hay cartas nuevas sobre la mesa. */
  dealt?: () => void;
}

const FAMILY_LABEL: Record<DraftFamily, string> = {
  stat: 'Atributo',
  regla: 'Regla',

  reliquia: 'Reliquia',
  elemento: 'Elemento',
  reaccion: 'Reacción',
};

const ELEMENT_LABEL: Record<CardElement, string> = {
  fuego: 'Fuego',
  hielo: 'Hielo',
  rayo: 'Rayo',
  veneno: 'Veneno',
};

export class DraftPanel {
  readonly root: HTMLElement;
  private readonly titleEl: HTMLElement;
  private readonly subtitleEl: HTMLElement;
  private readonly listEl: HTMLElement;
  private readonly footEl: HTMLElement;
  /** Lo que dice el pie cuando no hay prisa. */
  private readonly footText: string;
  /** The offer currently drawn, so an unchanged offer is not rebuilt. */
  private showing: string | null = null;
  private buttons: HTMLButtonElement[] = [];

  constructor(private readonly callbacks: DraftPanelCallbacks) {
    this.root = document.createElement('div');
    this.root.className = 'draft is-hidden';

    const plate = document.createElement('div');
    plate.className = 'draft-plate';

    this.titleEl = document.createElement('b');
    this.titleEl.className = 'draft-title';
    this.subtitleEl = document.createElement('i');
    this.subtitleEl.className = 'draft-sub';

    this.listEl = document.createElement('div');
    this.listEl.className = 'draft-list';

    this.footEl = document.createElement('div');
    this.footEl.className = 'draft-foot';
    // Con el dedo no hay teclas que pulsar.
    this.footText = matchMedia('(pointer: coarse)').matches
      ? 'Toca una carta para elegirla'
      : '1 · 2 · 3 para elegir';
    this.footEl.textContent = this.footText;

    plate.append(this.titleEl, this.subtitleEl, this.listEl, this.footEl);
    this.root.appendChild(plate);

    // Number keys. Bound on the panel's own listener rather than in the game's
    // input map, because while this is open the digits are not control groups.
    window.addEventListener('keydown', (e) => {
      if (this.showing === null) return;
      const n = Number(e.key);
      if (!Number.isInteger(n) || n < 1 || n > this.buttons.length) return;
      e.preventDefault();
      e.stopPropagation();
      this.buttons[n - 1]!.click();
    });
  }

  get isOpen(): boolean {
    return this.showing !== null;
  }

  /**
   * Los segundos que quedan para elegir, o `null` si no hay prisa.
   *
   * Aparte de `show` porque cambia cada segundo, y redibujar las cartas por eso
   * las haría entrar otra vez cada segundo.
   */
  countdown(seconds: number | null): void {
    const text = seconds === null ? this.footText : `${this.footText} · te quedan ${seconds} s`;
    if (this.footEl.textContent === text) return;
    this.footEl.textContent = text;
    this.footEl.classList.toggle('is-urgent', seconds !== null && seconds <= 10);
  }

  /**
   * Draws an offer, or closes when there is none.
   *
   * `key` identifies the offer; an unchanged key redraws nothing. Rebuilding
   * three cards every frame would restart their entrance animation sixty times
   * a second, which looks exactly like a panel that is broken.
   */
  show(key: string | null, view: { heading: string; note: string; cards: DraftCardView[] }): void {
    if (key === this.showing) return;
    this.showing = key;

    if (key === null) {
      this.root.classList.add('is-hidden');
      return;
    }

    this.titleEl.textContent = view.heading;
    this.subtitleEl.textContent = view.note;
    this.build(view.cards);
    this.root.classList.remove('is-hidden');
    this.callbacks.dealt?.();
  }

  private build(cards: DraftCardView[]): void {
    this.listEl.replaceChildren();
    this.buttons = [];

    cards.forEach((view, i) => {
      const { card, rank, evolution } = view;
      const button = document.createElement('button');
      button.className = `draft-card is-${card.family}`;
      // Staggered by index. The delay is on a custom property so the stagger
      // is one line of CSS rather than three inline styles.
      button.style.setProperty('--draft-delay', `${i * 55}ms`);
      if (evolution) button.classList.add('is-evolution');
      // El color de su elemento, y los dos si es de una reacción: qué rama se
      // está subiendo se tiene que ver sin leer.
      const elements = cardElements(card.id);
      if (elements[0]) button.dataset.el = elements[0];
      if (elements[1]) button.dataset.el2 = elements[1];

      const key = document.createElement('span');
      key.className = 'draft-key';
      key.textContent = String(i + 1);

      const art = document.createElement('span');
      art.className = 'draft-art';
      art.innerHTML = paint(`draft.${card.id}`, card.icon, 40);

      const family = document.createElement('span');
      family.className = 'draft-family';
      family.textContent = elements.length
        ? elements.map((el) => ELEMENT_LABEL[el]).join(' + ')
        : FAMILY_LABEL[card.family];

      const name = document.createElement('b');
      name.className = 'draft-name';
      name.textContent = card.name;

      const pips = document.createElement('span');
      pips.className = 'draft-pips';
      for (let p = 1; p <= card.maxRank; p++) {
        const pip = document.createElement('i');
        // Three states, not two: what you have, what this pick adds, and what
        // is still ahead. Without the middle one the card cannot show that it
        // is the step that finishes a relic.
        pip.className = p < rank ? 'is-held' : p === rank ? 'is-gain' : '';
        pips.appendChild(pip);
      }

      const text = document.createElement('i');
      text.className = 'draft-text';
      text.textContent = unirCifras(card.describe(rank));

      button.append(key, art, family, name, pips, text);

      if (evolution) {
        const banner = document.createElement('span');
        banner.className = 'draft-evo';
        banner.innerHTML =
          `<b>Evolución · ${evolution.name}</b><i>${evolution.description}</i>`;
        button.appendChild(banner);
      }

      button.addEventListener('click', () => this.callbacks.pick(card.id));
      this.listEl.appendChild(button);
      this.buttons.push(button);
    });
  }
}
