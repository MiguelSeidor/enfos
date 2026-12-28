/**
 * What the hero has drafted, on screen while they play. Owner: UI.
 *
 * Without it the draft is a menu that happens and then vanishes: a player four
 * relics deep cannot name what is killing things for them, and cannot plan the
 * next pick around what they already hold. A build the player cannot see is a
 * build they did not make.
 *
 * Top left, small, and quiet. Relics first and larger, because those are the
 * things acting on their own and the only ones whose absence would be a
 * question; stat cards are a tally, not a reminder.
 *
 * A thin view like the rest: it reads the draft module and writes nothing. It
 * rebuilds only when the holdings actually change, which in a match is a dozen
 * times in half an hour.
 */

import { glyph as paint } from './icons';
import { setTip } from './tooltip';
import { cardElements } from '@/gameplay/draft';
import type { DraftEvolution, DraftHolding } from '@/gameplay/draft';

export interface DraftShelfCallbacks {
  holdings: () => DraftHolding[];
  evolutions: () => DraftEvolution[];
}

export class DraftShelf {
  readonly root: HTMLElement;
  /** Signature of what is drawn, so an unchanged shelf is not rebuilt. */
  private drawn = '';

  constructor(private readonly callbacks: DraftShelfCallbacks) {
    this.root = document.createElement('div');
    this.root.className = 'shelf is-hidden';
  }

  refresh(): void {
    const holdings = this.callbacks.holdings();
    const evolutions = this.callbacks.evolutions();
    const key =
      holdings.map((h) => `${h.id}:${h.rank}`).join('|') + '#' + evolutions.map((e) => e.id).join('|');
    if (key === this.drawn) return;
    this.drawn = key;

    this.root.classList.toggle('is-hidden', holdings.length === 0);
    this.root.replaceChildren();

    for (const evo of evolutions) {
      const chip = document.createElement('span');
      chip.className = 'shelf-chip is-evolution';
      chip.innerHTML = `<span class="shelf-art">${paint(`draft.${evo.relic}`, 'unbroken', 20)}</span>`;
      const name = document.createElement('b');
      name.textContent = evo.name;
      chip.appendChild(name);
      setTip(chip, { head: evo.name, body: evo.description, meta: 'Evolución' });
      this.root.appendChild(chip);
    }

    for (const held of holdings) {
      // An evolved relic is already on the shelf under its new name. Showing
      // both is showing the same thing twice under two names, which reads as
      // two relics.
      if (evolutions.some((e) => e.relic === held.id)) continue;

      const chip = document.createElement('span');
      chip.className = `shelf-chip is-${held.family}`;
      const elements = cardElements(held.id);
      if (elements[0]) chip.dataset.el = elements[0];
      if (elements[1]) chip.dataset.el2 = elements[1];
      chip.innerHTML = `<span class="shelf-art">${paint(`draft.${held.id}`, held.icon, held.family === 'reliquia' ? 20 : 15)}</span>`;

      const pips = document.createElement('span');
      pips.className = 'shelf-pips';
      for (let p = 1; p <= held.maxRank; p++) {
        const pip = document.createElement('i');
        if (p <= held.rank) pip.className = 'is-held';
        pips.appendChild(pip);
      }
      chip.appendChild(pips);

      setTip(chip, {
        head: held.name,
        body: held.text,
        meta: `Rango ${held.rank} de ${held.maxRank}`,
      });
      this.root.appendChild(chip);
    }
  }
}
