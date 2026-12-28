/**
 * Simulador de habilidades. Owner: UI agent.
 *
 * Asked for by the owner, in his own words:
 *
 *   "Quiero que en el panel de seleccion de heroe antes de jugar anadas una
 *    funcionalidad nueva que sea Simulador de habilidades. En el que aparezca
 *    una ventana con todas las skills/cartas/reliquias a elegir. Por oleada,
 *    es decir. Arrancamos con un hueco de la primera oleada y en funcion
 *    decidamos se van habilitando el resto de huecos por oleada para hacer un
 *    arbol de habilidades y ver finalmente como confluyen y las evoluciones
 *    posibles de cada una."
 *
 * ## What it is, and what it is not
 *
 * It is a PLANNER, not a preview of a real run. A real draft deals three cards
 * at a time, derived from the match seed; this one lays the whole catalogue on
 * the table at every wave and lets the player build the run they wish they
 * would be dealt. That difference is deliberate and the panel says so on its
 * own header: planning against three random cards is not planning.
 *
 * Everything else is the real thing. The rules enforced here are the reserve's
 * own, passed in as `rules` rather than retyped:
 *
 *  - four relic slots, after which only relics already held are offered;
 *  - a relic-only draft every fifth wave;
 *  - each card's real `maxRank`, and its real text at the rank being taken;
 *  - the eleven evolutions, with the relic rank and card rank each needs.
 *
 * ## Why this file holds no gameplay import
 *
 * Same reason `heroSelect.ts` does not: `src/ui` draws, `src/gameplay` decides.
 * `main.ts` reads `DRAFT_CARDS`, `EVOLUTIONS` and the hero definitions and
 * hands them over as the plain view data below. A card whose numbers were
 * retyped into the interface would drift out of sync with the balance table
 * within a week, and the planner would then be teaching a build that does not
 * exist.
 */

import { icon, type IconId } from './icons';

export type SimFamily = 'stat' | 'regla' | 'reliquia' | 'elemento' | 'reaccion';
export type SimElement = 'fuego' | 'hielo' | 'rayo' | 'veneno';

export interface SimCard {
  id: string;
  name: string;
  family: SimFamily;
  icon: IconId;
  maxRank: number;
  /** The card's own text at rank 1..maxRank. Index 0 is rank 1. */
  rankText: string[];
  /** Set on the element cards and on every node of their branches. */
  element?: SimElement;
  /**
   * What the tree asks for before this node may be offered. Opaque on purpose:
   * the shape belongs to src/gameplay, and this file reads it only by handing
   * it back to `rules.requirementMet`. Absent means a gate -- always offerable.
   */
  requires?: unknown;
}

export interface SimEvolution {
  id: string;
  name: string;
  description: string;
  relic: string;
  card: string;
  cardRank: number;
}

export interface SimAbility {
  key: string;
  name: string;
  description: string;
  icon: IconId;
}

export interface SimHero {
  id: string;
  name: string;
  title: string;
  abilities: SimAbility[];
}

export interface SimReaction {
  a: SimElement;
  b: SimElement;
  name: string;
  text: string;
}

export interface SimRules {
  /** How many relics a run may hold at once. */
  relicSlots: number;
  /** A relic-only draft on every multiple of this. */
  relicDraftEvery: number;
  /** Cards dealt per draft. The relic-only rule needs this many relics left. */
  offerSize: number;
  /** The last wave of a run. */
  totalWaves: number;
  /** The first wave that deals a card; nothing has been survived before it. */
  firstWave: number;
  /**
   * The tree's own rule, handed over rather than reimplemented.
   *
   * This is the one place the planner could have drifted from the game: a
   * second copy of "is this node unlocked" would have been wrong within a
   * week. `main.ts` passes the engine's own function, so there is one
   * implementation and this file still imports nothing from src/gameplay.
   */
  requirementMet(requires: unknown, ranks: Map<string, number>): boolean;
  /** The same requirement in words, for a locked node's reason. */
  requirementText(requires: unknown): string;
  /**
   * De qué cartas cuelga un nodo: las aristas del árbol.
   *
   * Por el mismo motivo que las dos de arriba, viene de `src/gameplay` en vez
   * de leerse aquí el `requires`: la forma del árbol se escribe una vez. Sin
   * esto el Simulador no podría dibujar una sola línea.
   */
  requirementCards(requires: unknown): string[];
}

const FAMILY_LABEL: Record<SimFamily, string> = {
  reliquia: 'Reliquias',
  elemento: 'Elementos',
  reaccion: 'Reacciones',
  regla: 'Reglas',

  stat: 'Atributos',
};

// ── El trazado del árbol ────────────────────────────────────────
//
// Lo que el dueño pidió: "quiero ramas con dependencias estilo WoW". Un
// árbol de talentos no es una lista agrupada: es un dibujo donde se VE que
// esta carta cuelga de aquella, y dónde confluyen dos ramas.
//
// La forma sale sola de los datos, sin una tabla de posiciones escrita a mano
// que habría que mantener cada vez que entra una carta:
//
//  - **carril**: cada rama elemental es el suyo; las reacciones, el suyo; y
//    el tronco común (reliquias, reglas, atributos) se reparte abajo.
//  - **altura**: la profundidad del nodo. Un nodo sin requisitos está arriba
//    del todo; uno que pide otra carta está una fila por debajo de la más
//    honda de las que pide. Así las líneas siempre bajan y nunca suben, que
//    es lo que hace legible un árbol.
//  - **ancho**: dentro de un carril y una fila, los hermanos se reparten; si
//    no caben, se parte en varias filas.

/**
 * Lo que mide una ficha del árbol, y el aire entre fichas.
 *
 * El alto es el de partida: al abrir se mide lo que ocupa cada una con su texto
 * entero y cada fila toma el de la más alta. Con un alto fijo de 104 se cortaba
 * el texto de 56 de las 84 cartas.
 */
const TILE_W = 168;
const TILE_H = 104;
const GAP_X = 18;
const GAP_Y = 54;
/** Lo que se separa un carril del siguiente. */
const LANE_GAP = 40;
/** El sitio que se reserva arriba de cada carril para su rótulo. */
const LANE_HEAD = 34;

/** Un carril del árbol: un rótulo, qué nodos lleva y de cuántos en fondo. */
interface Lane {
  key: string;
  label: string;
  element?: SimElement;
  cols: number;
  cards: SimCard[];
}

interface TreeLayout {
  at: Map<string, { x: number; y: number; h: number }>;
  /** En qué carril cayó cada nodo. Decide si su línea se pinta o se guarda. */
  lane: Map<string, string>;
  edges: { from: string; to: string }[];
  lanes: { key: string; label: string; element?: SimElement; x: number; y: number; w: number; h: number }[];
  width: number;
  height: number;
}


const ROMAN = ['', 'I', 'II', 'III', 'IV', 'V'];

/** `icon` returns markup, not a node. One wrapper, so colour inherits. */
function glyph(id: IconId, size = 20): HTMLElement {
  const span = document.createElement('span');
  span.className = 'sim-glyph';
  span.innerHTML = icon(id, size);
  return span;
}

const ELEMENT_LABEL: Record<SimElement, string> = {
  fuego: 'Fuego',
  hielo: 'Hielo',
  rayo: 'Rayo',
  veneno: 'Veneno',
};

export class DraftSimulator {
  readonly root: HTMLElement;

  private heroes: SimHero[];
  private cards: SimCard[];
  private byId: Map<string, SimCard>;
  private evolutions: SimEvolution[];
  private reactions: SimReaction[];
  private rules: SimRules;

  private heroId: string;
  /** The card taken at each wave, by wave number. Absent means empty. */
  private picks = new Map<number, string>();
  /** The slot the catalogue is currently filling. */
  private active: number;
  /** Whether the evolution tree is cut down to the relics the plan holds. */
  private onlyMine = true;

  private slotStrip!: HTMLElement;
  private catalogue!: HTMLElement;
  /** La ventanilla por la que se mira el árbol: recorta, no se desplaza. */
  private treeView!: HTMLElement;
  /** El lienzo del árbol, que es lo que se mueve y se acerca. */
  private treeCanvas!: HTMLElement;
  /** Las líneas entre nodos, detrás de las fichas. */
  private treeEdges!: SVGSVGElement;
  private treeZoomLabel!: HTMLElement;
  /** Capa de las líneas que sólo salen al pasar el ratón por una ficha. */
  private treeFar: SVGGElement | null = null;
  /**
   * Dónde está cada nodo del árbol, en píxeles del lienzo.
   *
   * Se calcula UNA vez: la forma del árbol no depende de la oleada ni de lo
   * que el jugador lleve, sólo de quién cuelga de quién. Lo que cambia entre
   * oleadas es el estado de cada ficha, y eso se repinta sin mover nada ---
   * que es justo lo que hace falta para que el árbol no salte bajo el ratón
   * cada vez que se coge una carta.
   */
  private layout: TreeLayout | null = null;
  /** Lo que el jugador ha movido y acercado. `k` es la escala. */
  private view = { x: 0, y: 0, k: 0.55 };
  /** Si ya se ha encajado el árbol en la ventanilla al abrirlo. */
  private fitted = false;
  private build!: HTMLElement;
  private subtitle!: HTMLElement;
  /** El alto que necesita cada carta para que no se corte nada. */
  private altos = new Map<string, number>();
  /**
   * La carta entera: todos sus rangos con sus números, y lo que pide.
   *
   * Con el ratón sale al lado de la ficha señalada. Con el dedo no hay "pasar
   * por encima", así que tocar una ficha la abre abajo, con su botón de elegir.
   */
  private ficha!: HTMLElement;
  private fichaDe: string | null = null;
  /** Si el último toque en el árbol fue con el dedo. */
  private conDedo = false;

  constructor(opts: {
    heroes: SimHero[];
    cards: SimCard[];
    evolutions: SimEvolution[];
    reactions: SimReaction[];
    rules: SimRules;
  }) {
    this.heroes = opts.heroes;
    this.cards = opts.cards;
    this.byId = new Map(opts.cards.map((c) => [c.id, c]));
    this.evolutions = opts.evolutions;
    this.reactions = opts.reactions;
    this.rules = opts.rules;
    this.heroId = opts.heroes[0]?.id ?? '';
    this.active = opts.rules.firstWave;

    this.root = document.createElement('div');
    this.root.className = 'sim-screen is-hidden';
    this.buildShell();
    this.render();
  }

  // ── Shell ──────────────────────────────────────────────────────────────────

  private buildShell(): void {
    const head = document.createElement('div');
    head.className = 'sim-head';

    const titles = document.createElement('div');
    titles.className = 'sim-titles';
    const h2 = document.createElement('h2');
    h2.textContent = 'Simulador de habilidades';
    this.subtitle = document.createElement('p');
    titles.append(h2, this.subtitle);

    const tools = document.createElement('div');
    tools.className = 'sim-tools';

    const heroPicker = document.createElement('div');
    heroPicker.className = 'sim-heroes';
    for (const hero of this.heroes) {
      const b = document.createElement('button');
      b.className = 'sim-hero-btn';
      b.dataset.heroId = hero.id;
      b.textContent = hero.name;
      b.addEventListener('click', () => {
        this.heroId = hero.id;
        this.render();
      });
      heroPicker.appendChild(b);
    }

    const reset = document.createElement('button');
    reset.className = 'menu-btn subtle sim-reset';
    reset.textContent = 'Vaciar';
    reset.addEventListener('click', () => {
      this.picks.clear();
      this.active = this.rules.firstWave;
      this.render();
    });

    const close = document.createElement('button');
    close.className = 'menu-btn subtle sim-close';
    close.textContent = 'Cerrar';
    close.addEventListener('click', () => this.close());

    tools.append(heroPicker, reset, close);
    head.append(titles, tools);

    const body = document.createElement('div');
    body.className = 'sim-body';

    const left = document.createElement('section');
    left.className = 'sim-col sim-col-slots ui-panel';
    const leftHead = document.createElement('h3');
    leftHead.textContent = 'Oleadas';
    this.slotStrip = document.createElement('div');
    this.slotStrip.className = 'sim-slots';
    left.append(leftHead, this.slotStrip);

    const centre = document.createElement('section');
    centre.className = 'sim-col sim-col-catalogue ui-panel';
    this.catalogue = document.createElement('div');
    this.catalogue.className = 'sim-catalogue';

    // La ventanilla del árbol. Recorta; lo que se mueve es el lienzo de
    // dentro, con una sola transformación --- que es lo que permite mover
    // ochenta y tantas fichas y sus líneas sin que el navegador recalcule un
    // solo trazado.
    this.treeView = document.createElement('div');
    this.treeView.className = 'sim-tree-view';
    this.treeCanvas = document.createElement('div');
    this.treeCanvas.className = 'sim-tree-canvas';
    this.treeEdges = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    this.treeEdges.setAttribute('class', 'sim-tree-edges');
    this.treeCanvas.appendChild(this.treeEdges);
    this.treeView.appendChild(this.treeCanvas);

    const zoomBar = document.createElement('div');
    zoomBar.className = 'sim-zoom';
    const botonZoom = (texto: string, titulo: string, fn: () => void): HTMLElement => {
      const b = document.createElement('button');
      b.className = 'sim-zoom-btn';
      b.textContent = texto;
      b.title = titulo;
      b.addEventListener('click', fn);
      return b;
    };
    this.treeZoomLabel = document.createElement('span');
    this.treeZoomLabel.className = 'sim-zoom-label';
    zoomBar.append(
      botonZoom('−', 'Alejar', () => this.zoomAt(1 / 1.25, this.treeView.clientWidth / 2, this.treeView.clientHeight / 2)),
      this.treeZoomLabel,
      botonZoom('+', 'Acercar', () => this.zoomAt(1.25, this.treeView.clientWidth / 2, this.treeView.clientHeight / 2)),
      botonZoom('□', 'Ver el árbol entero', () => this.fitTree()),
    );
    this.treeView.appendChild(zoomBar);

    // La rueda acerca y aleja; arrastrar mueve. Nada de barras de desplazamiento:
    // un árbol se mira como un mapa.
    this.treeView.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        const caja = this.treeView.getBoundingClientRect();
        this.zoomAt(e.deltaY < 0 ? 1.12 : 1 / 1.12, e.clientX - caja.left, e.clientY - caja.top);
      },
      { passive: false },
    );
    let arrastre: { x: number; y: number; vx: number; vy: number; id: number } | null = null;
    let arrastrado = false;
    this.treeView.addEventListener('pointerdown', (e) => {
      // Sobre la barra de zoom no se arrastra: al capturar el puntero, la
      // ventanilla se quedaba con el clic y los tres botones no hacían nada
      // --- un fallo que no da error y que sólo sale si se mira la pantalla.
      const sobre = e.target as HTMLElement;
      this.conDedo = e.pointerType !== 'mouse';
      arrastrado = false;
      if (sobre.closest('.sim-zoom')) return;
      arrastre = { x: e.clientX, y: e.clientY, vx: this.view.x, vy: this.view.y, id: e.pointerId };
      // Sobre una ficha se espera a ver si es un toque o un arrastre: con 84
      // cartas el dedo cae casi siempre encima de una, y antes de esto el
      // árbol se quedaba clavado.
      if (sobre.closest('.sim-card')) return;
      this.treeView.setPointerCapture(e.pointerId);
      this.treeView.classList.add('is-dragging');
    });
    // Quien ha arrastrado no quería coger la carta de debajo.
    this.treeView.addEventListener(
      'click',
      (e) => {
        if (!arrastrado) return;
        arrastrado = false;
        e.stopPropagation();
        e.preventDefault();
      },
      true,
    );
    this.treeView.addEventListener('pointermove', (e) => {
      if (!arrastre || e.pointerId !== arrastre.id) return;
      if (!this.treeView.classList.contains('is-dragging')) {
        // Soltó fuera de la ventanilla: aquel toque ya terminó.
        if (e.buttons === 0) {
          arrastre = null;
          return;
        }
        if (Math.hypot(e.clientX - arrastre.x, e.clientY - arrastre.y) < 8) return;
        arrastrado = true;
        this.cierraFicha();
        this.treeView.setPointerCapture(e.pointerId);
        this.treeView.classList.add('is-dragging');
      }
      this.view.x = arrastre.vx + (e.clientX - arrastre.x);
      this.view.y = arrastre.vy + (e.clientY - arrastre.y);
      this.applyView();
    });
    const soltar = (e: PointerEvent): void => {
      if (!arrastre || e.pointerId !== arrastre.id) return;
      arrastre = null;
      this.treeView.classList.remove('is-dragging');
    };
    this.treeView.addEventListener('pointerup', soltar);
    this.treeView.addEventListener('pointercancel', soltar);

    centre.append(this.catalogue, this.treeView);

    const right = document.createElement('section');
    right.className = 'sim-col sim-col-build ui-panel';
    this.build = document.createElement('div');
    this.build.className = 'sim-build';
    right.append(this.build);

    body.append(left, centre, right);
    this.ficha = document.createElement('div');
    this.ficha.className = 'sim-ficha is-hidden';
    this.root.append(head, body, this.ficha);
    // Tocar fuera de la hoja la cierra.
    this.root.addEventListener(
      'pointerdown',
      (e) => {
        if (this.ficha.classList.contains('is-hoja') && !this.ficha.contains(e.target as Node)) this.cierraFicha();
      },
      true,
    );
  }

  // ── State ──────────────────────────────────────────────────────────────────

  /** Every wave that deals a card, in order. */
  private slots(): number[] {
    const out: number[] = [];
    for (let w = this.rules.firstWave; w <= this.rules.totalWaves; w++) out.push(w);
    return out;
  }

  private isRelicSlot(wave: number): boolean {
    return wave % this.rules.relicDraftEvery === 0;
  }

  /** Ranks held after every pick made BEFORE `wave`. */
  private ranksBefore(wave: number): Map<string, number> {
    const ranks = new Map<string, number>();
    for (const w of this.slots()) {
      if (w >= wave) break;
      const id = this.picks.get(w);
      if (!id) continue;
      ranks.set(id, (ranks.get(id) ?? 0) + 1);
    }
    return ranks;
  }

  /**
   * The first wave with nothing in it that would actually deal something.
   *
   * A wave whose offer is empty is not a decision the player failed to make;
   * it is a wave the reserve had nothing left for, and the match walks past
   * it. Returns one past the last wave when the plan is complete.
   */
  private firstEmpty(): number {
    for (const w of this.slots()) {
      if (this.picks.get(w)) continue;
      if (this.offerAt(w, this.ranksBefore(w)).takeable.size === 0) continue;
      return w;
    }
    return this.rules.totalWaves + 1;
  }

  /**
   * A slot is reachable once every slot before it is filled.
   *
   * This is the "se van habilitando el resto de huecos" of the brief, and it is
   * also the only honest way to show a build: a card taken on wave 30 depends
   * on which relics were held on wave 25, so a planner that let you fill wave
   * 30 first would be planning against a hand it had not dealt yet.
   */
  private isReachable(wave: number): boolean {
    return wave <= this.firstEmpty();
  }

  private relicsHeld(ranks: Map<string, number>): string[] {
    return [...ranks.keys()].filter((id) => this.byId.get(id)?.family === 'reliquia');
  }

  /**
   * What the reserve would actually offer at this slot.
   *
   * This mirrors `DraftModule.roll` line for line, and the first version did
   * not. It applied the relic-only rule unconditionally, where the engine
   * applies it only *if at least `OFFER_SIZE` relic cards are still takeable*:
   *
   * ```ts
   * if (relicsOnly) {
   *   const relics = pool.filter((c) => c.family === 'reliquia');
   *   if (relics.length >= OFFER_SIZE) pool = relics;   // <- the escape valve
   * }
   * ```
   *
   * That omission is the bug the owner hit: *"en la oleada 35 ya no podía
   * seleccionar nada"*. Wave 35 is a relic draft. A plan that had filled its
   * four relic slots and maxed most of them had fewer than three relic cards
   * left to take, so the planner blocked every relic for having no slot AND
   * every other card for not being a relic, and the slot was a dead end. In a
   * real match that draft falls back to the whole pool and deals three normal
   * cards.
   *
   * The other end of the same rule is handled too: when NOTHING is takeable,
   * the engine's `roll` returns an empty hand and `open` never opens an offer
   * -- the wave simply starts. `firstEmpty` skips those slots for the same
   * reason, so a finished plan does not stall on a wave that deals nothing.
   */
  private offerAt(wave: number, ranks: Map<string, number>): { takeable: Set<string>; relicOnly: boolean } {
    let pool = this.cards.filter(
      (c) => (ranks.get(c.id) ?? 0) < c.maxRank && this.rules.requirementMet(c.requires, ranks),
    );

    const held = this.relicsHeld(ranks);
    if (held.length >= this.rules.relicSlots) {
      const owned = new Set(held);
      pool = pool.filter((c) => c.family !== 'reliquia' || owned.has(c.id));
    }

    let relicOnly = false;
    if (this.isRelicSlot(wave)) {
      const relics = pool.filter((c) => c.family === 'reliquia');
      if (relics.length >= this.rules.offerSize) {
        pool = relics;
        relicOnly = true;
      }
    }
    return { takeable: new Set(pool.map((c) => c.id)), relicOnly };
  }

  /** Why a card cannot be taken at this slot, or null when it can. */
  private blockedReason(
    card: SimCard,
    ranks: Map<string, number>,
    offer: { takeable: Set<string>; relicOnly: boolean },
  ): string | null {
    if (offer.takeable.has(card.id)) return null;
    const rank = ranks.get(card.id) ?? 0;
    if (rank >= card.maxRank) return 'Al máximo';
    // The tree's own reason comes before the others: a node locked behind
    // "Yesca II" should say so, not "No disponible", which teaches nothing.
    if (!this.rules.requirementMet(card.requires, ranks)) {
      return `Necesitas ${this.rules.requirementText(card.requires)}`;
    }
    if (card.family === 'reliquia') return 'Sin hueco de reliquia';
    if (offer.relicOnly) return 'Solo reliquias';
    return 'No disponible';
  }

  /** The evolution this pick would complete right now, if any. */
  private completes(cardId: string, ranks: Map<string, number>, evolved: Set<string>): SimEvolution | null {
    for (const evo of this.evolutions) {
      if (evolved.has(evo.id)) continue;
      const relic = this.byId.get(evo.relic);
      if (!relic) continue;
      const relicRank = ranks.get(evo.relic) ?? 0;
      const cardRank = ranks.get(evo.card) ?? 0;
      const after = (id: string, now: number): number => (id === cardId ? now + 1 : now);
      if (after(evo.relic, relicRank) >= relic.maxRank && after(evo.card, cardRank) >= evo.cardRank) {
        if (relicRank >= relic.maxRank && cardRank >= evo.cardRank) continue;
        return evo;
      }
    }
    return null;
  }

  private evolvedBy(wave: number): Set<string> {
    const evolved = new Set<string>();
    const ranks = new Map<string, number>();
    for (const w of this.slots()) {
      if (w > wave) break;
      const id = this.picks.get(w);
      if (!id) continue;
      ranks.set(id, (ranks.get(id) ?? 0) + 1);
      for (const evo of this.evolutions) {
        if (evolved.has(evo.id)) continue;
        const relic = this.byId.get(evo.relic);
        if (!relic) continue;
        if ((ranks.get(evo.relic) ?? 0) < relic.maxRank) continue;
        if ((ranks.get(evo.card) ?? 0) < evo.cardRank) continue;
        evolved.add(evo.id);
      }
    }
    return evolved;
  }

  private take(cardId: string): void {
    const wave = this.active;
    const ranks = this.ranksBefore(wave);
    const card = this.byId.get(cardId);
    if (!card) return;
    if (this.blockedReason(card, ranks, this.offerAt(wave, ranks))) return;
    this.picks.set(wave, cardId);
    // Taking a card at an earlier slot can invalidate every later one -- a
    // relic slot filled differently changes what was legal afterwards. Rather
    // than silently rewriting the player's plan, the tail is dropped.
    if (this.hasInvalidTail(wave)) this.dropAfter(wave);
    this.active = this.firstEmpty();
    this.render();
  }

  private hasInvalidTail(from: number): boolean {
    for (const w of this.slots()) {
      if (w <= from) continue;
      const id = this.picks.get(w);
      if (!id) continue;
      const card = this.byId.get(id);
      if (!card) return true;
      const ranks = this.ranksBefore(w);
      if (this.blockedReason(card, ranks, this.offerAt(w, ranks))) return true;
    }
    return false;
  }

  private dropAfter(wave: number): void {
    for (const w of this.slots()) if (w > wave) this.picks.delete(w);
  }

  // ── Rendering ──────────────────────────────────────────────────────────────

  private render(): void {
    for (const b of this.root.querySelectorAll<HTMLElement>('.sim-hero-btn')) {
      b.classList.toggle('is-selected', b.dataset.heroId === this.heroId);
    }
    const hero = this.heroes.find((h) => h.id === this.heroId);
    this.subtitle.textContent = hero
      ? `${hero.name}, ${hero.title} — la reserva es la misma para los cuatro: toda carta puede salirle a cualquier héroe.`
      : '';
    this.renderSlots();
    this.renderCatalogue();
    this.renderBuild();
    // Al coger una carta con el ratón encima, su ficha sigue ahí: que diga ya
    // el rango nuevo.
    const de = this.fichaDe;
    if (de && !this.ficha.classList.contains('is-hoja') && this.tileOf(de)) this.abreFicha(de, false);
    else this.cierraFicha();
  }

  private renderSlots(): void {
    this.slotStrip.textContent = '';
    const open = this.firstEmpty();
    for (const wave of this.slots()) {
      const chip = document.createElement('button');
      chip.className = 'sim-slot';
      chip.classList.toggle('is-relic', this.isRelicSlot(wave));
      chip.classList.toggle('is-active', wave === this.active);
      chip.classList.toggle('is-locked', !this.isReachable(wave));
      chip.classList.toggle('is-open', wave === open);

      const n = document.createElement('span');
      n.className = 'sim-slot-wave';
      n.textContent = String(wave);

      const face = document.createElement('span');
      face.className = 'sim-slot-face';
      const id = this.picks.get(wave);
      if (id) {
        const card = this.byId.get(id);
        if (card) {
          face.appendChild(glyph(card.icon, 18));
          const rank = document.createElement('em');
          rank.textContent = ROMAN[this.rankAt(wave, id)] ?? '';
          face.appendChild(rank);
          chip.title = `${card.name} ${ROMAN[this.rankAt(wave, id)] ?? ''} — clic para borrar desde aquí`;
          chip.classList.add('is-filled');
          if (card.element) chip.classList.add(`is-${card.element}`);
        }
      } else {
        face.textContent = this.isRelicSlot(wave) ? 'reliquia' : '·';
      }

      chip.append(n, face);
      chip.addEventListener('click', () => {
        if (this.picks.has(wave)) {
          // Clearing a slot clears everything after it, because everything
          // after it was chosen in the knowledge of this one.
          this.picks.delete(wave);
          this.dropAfter(wave);
        }
        if (!this.isReachable(wave)) return;
        this.active = wave;
        this.render();
      });
      this.slotStrip.appendChild(chip);
    }
  }

  /** The rank a card reached at the wave it was taken on. */
  private rankAt(wave: number, cardId: string): number {
    let rank = 0;
    for (const w of this.slots()) {
      if (w > wave) break;
      if (this.picks.get(w) === cardId) rank++;
    }
    return rank;
  }

  private renderCatalogue(): void {
    this.catalogue.textContent = '';
    const wave = this.active;
    const ranks = this.ranksBefore(wave);
    const evolved = this.evolvedBy(wave - 1);

    const offer = this.offerAt(wave, ranks);

    const head = document.createElement('div');
    head.className = 'sim-catalogue-head';
    const h3 = document.createElement('h3');
    h3.textContent = wave > this.rules.totalWaves ? 'Plan completo' : `Oleada ${wave}`;
    const note = document.createElement('p');
    note.textContent =
      wave > this.rules.totalWaves
        ? 'No queda oleada que repartir.'
        : offer.relicOnly
          ? `Draft de reliquia: cada ${this.rules.relicDraftEvery} oleadas solo se ofrecen reliquias.`
          : `${this.relicsHeld(ranks).length} de ${this.rules.relicSlots} huecos de reliquia ocupados.` +
            (this.isRelicSlot(wave)
              ? ' Tocaba draft de reliquia, pero quedan menos de tres reliquias por coger, así que la reserva reparte de todo.'
              : '');
    head.append(h3, note);
    this.catalogue.appendChild(head);

    if (offer.takeable.size === 0) {
      const empty = document.createElement('p');
      empty.className = 'sim-empty sim-no-offer';
      empty.textContent =
        wave > this.rules.totalWaves
          ? 'Has repartido las sesenta oleadas. Pulsa un hueco de la izquierda para rehacer el plan desde ahí.'
          : 'La reserva no tiene nada que ofrecer en esta oleada: todo lo que queda está al máximo o sin hueco. En una partida real esta oleada simplemente empieza, sin cartas.';
      this.catalogue.appendChild(empty);
      return;
    }

    this.renderTree(ranks, evolved, offer);
  }

  /**
   * Pinta el árbol: primero las líneas, luego las fichas encima.
   *
   * Se vuelve a crear entero en cada repintado, igual que hacía la lista de
   * antes. Medido con sesenta y siete fichas, cuesta menos de dos
   * milisegundos, y a cambio no hay dos caminos (crear y actualizar) que
   * puedan decir cosas distintas sobre la misma carta.
   *
   * Lo que NO se vuelve a calcular es el trazado: las posiciones se guardan,
   * así que coger una carta no mueve el árbol bajo el ratón.
   */
  private renderTree(
    ranks: Map<string, number>,
    evolved: Set<string>,
    offer: { takeable: Set<string>; relicOnly: boolean },
  ): void {
    const l = this.treeLayout();
    // Todo menos el svg de las líneas y la barra de zoom, que son fijos.
    for (const el of [...this.treeCanvas.children]) {
      if (el !== (this.treeEdges as unknown as Element)) el.remove();
    }
    this.treeCanvas.style.width = `${l.width}px`;
    this.treeCanvas.style.height = `${l.height}px`;

    // Los rótulos y el recuadro de cada carril, al fondo del todo.
    for (const lane of l.lanes) {
      const caja = document.createElement('div');
      caja.className = 'sim-lane';
      if (lane.element) caja.classList.add(`is-${lane.element}`);
      caja.style.left = `${lane.x - 10}px`;
      caja.style.top = `${lane.y}px`;
      caja.style.width = `${lane.w + 20}px`;
      caja.style.height = `${lane.h}px`;
      const r = document.createElement('span');
      r.className = 'sim-lane-label';
      r.textContent = lane.label;
      caja.appendChild(r);
      this.treeCanvas.appendChild(caja);
    }

    // Las líneas.
    //
    // Dentro de una rama se pintan siempre: son la rama. Entre ramas NO ---
    // cada reacción cuelga de dos elementos distintos, y pintadas todas a la
    // vez eran un abanico de curvas de esquina a esquina que no dejaba leer
    // el árbol (medido el 12 de diciembre de 2026 sobre la primera versión
    // de esta pantalla). No se pierde nada: cada ficha ya dice con letras lo
    // que necesita, y al pasar el ratón por encima se dibujan sus líneas y se
    // encienden sus padres, que es cuando interesan.
    this.treeEdges.setAttribute('width', String(l.width));
    this.treeEdges.setAttribute('height', String(l.height));
    this.treeEdges.setAttribute('viewBox', `0 0 ${l.width} ${l.height}`);
    this.treeEdges.textContent = '';
    for (const e of l.edges) {
      if (l.lane.get(e.from) !== l.lane.get(e.to)) continue;
      this.treeEdges.appendChild(this.edgePath(l, e, (ranks.get(e.from) ?? 0) > 0));
    }
    // La capa de las líneas que sólo salen al pasar por encima.
    this.treeFar = document.createElementNS('http://www.w3.org/2000/svg', 'g');
    this.treeEdges.appendChild(this.treeFar);

    // Y las fichas encima.
    for (const card of this.cards) {
      const at = l.at.get(card.id);
      if (!at) continue;
      const tile = this.cardTile(card, ranks, evolved, offer);
      tile.classList.add('is-node');
      tile.dataset.cardId = card.id;
      tile.style.left = `${at.x}px`;
      tile.style.top = `${at.y}px`;
      tile.style.height = `${at.h}px`;
      tile.addEventListener('pointerenter', (e) => {
        this.showFarEdges(card.id);
        if (e.pointerType === 'mouse' && e.buttons === 0) this.abreFicha(card.id, false);
      });
      tile.addEventListener('pointerleave', (e) => {
        this.showFarEdges(null);
        if (e.pointerType === 'mouse') this.cierraFicha();
      });
      tile.addEventListener('focus', () => {
        if (tile.matches(':focus-visible')) this.abreFicha(card.id, false);
      });
      tile.addEventListener('blur', () => {
        if (!this.ficha.classList.contains('is-hoja')) this.cierraFicha();
      });
      this.treeCanvas.appendChild(tile);
    }

    // La primera vez que se abre, el árbol entero a la vista. Después se
    // respeta lo que el jugador haya movido.
    if (!this.fitted) requestAnimationFrame(() => this.fitTree());
    else this.applyView();
  }

  /** Una línea de padre a hijo: baja, se dobla y entra por arriba. */
  private edgePath(l: TreeLayout, e: { from: string; to: string }, open: boolean): SVGPathElement {
    const a = l.at.get(e.from)!;
    const b = l.at.get(e.to)!;
    const x1 = a.x + TILE_W / 2;
    const y1 = a.y + a.h;
    const x2 = b.x + TILE_W / 2;
    const y2 = b.y;
    const medio = (y1 + y2) / 2;
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    // Una curva y no una recta: dos rectas en diagonal que se cruzan no dicen
    // cuál entra dónde; dos curvas que salen y entran en vertical, sí.
    path.setAttribute('d', `M ${x1} ${y1} C ${x1} ${medio}, ${x2} ${medio}, ${x2} ${y2}`);
    path.setAttribute('class', open ? 'sim-edge is-open' : 'sim-edge');
    return path;
  }

  /**
   * Las líneas de un nodo hacia otras ramas, mientras el ratón está encima.
   *
   * Pasar `null` las borra. Marca también a los padres con `is-parent`, que
   * es lo que de verdad contesta la pregunta del jugador: "¿y esto de dónde
   * sale?".
   */
  private showFarEdges(cardId: string | null): void {
    if (!this.treeFar) return;
    this.treeFar.textContent = '';
    for (const t of this.treeCanvas.querySelectorAll('.sim-card.is-node.is-parent')) {
      t.classList.remove('is-parent');
    }
    if (!cardId) return;
    const l = this.treeLayout();
    for (const e of l.edges) {
      if (e.to !== cardId) continue;
      if (l.lane.get(e.from) === l.lane.get(e.to)) continue;
      const path = this.edgePath(l, e, true);
      path.classList.add('is-far');
      this.treeFar.appendChild(path);
      this.tileOf(e.from)?.classList.add('is-parent');
    }
  }

  private tileOf(cardId: string): HTMLElement | null {
    return this.treeCanvas.querySelector<HTMLElement>(`.sim-card.is-node[data-card-id="${cardId}"]`);
  }

  // ── La carta entera ─────────────────────────────────────────────

  private cierraFicha(): void {
    this.fichaDe = null;
    this.ficha.classList.add('is-hidden');
  }

  /** `hoja`: abajo del todo y con botones, para el dedo. Si no, junto a su ficha. */
  private abreFicha(cardId: string, hoja: boolean): void {
    const card = this.byId.get(cardId);
    if (!card) return;
    const wave = this.active;
    const ranks = this.ranksBefore(wave);
    const rank = ranks.get(card.id) ?? 0;
    const blocked = this.blockedReason(card, ranks, this.offerAt(wave, ranks));
    const evo = blocked ? null : this.completes(card.id, ranks, this.evolvedBy(wave - 1));

    this.fichaDe = cardId;
    this.ficha.className = 'sim-ficha';
    this.ficha.classList.toggle('is-hoja', hoja);
    if (card.element) this.ficha.classList.add(`is-${card.element}`);
    this.ficha.replaceChildren();

    const head = document.createElement('div');
    head.className = 'sim-ficha-head';
    const name = document.createElement('strong');
    name.textContent = card.name;
    const kind = document.createElement('em');
    kind.textContent = card.element ? ELEMENT_LABEL[card.element] : FAMILY_LABEL[card.family];
    head.append(glyph(card.icon, 22), name, kind);
    this.ficha.appendChild(head);

    const list = document.createElement('div');
    list.className = 'sim-ficha-rangos';
    card.rankText.forEach((texto, i) => {
      const r = i + 1;
      const row = document.createElement('div');
      row.className = 'sim-ficha-rango';
      row.classList.toggle('is-held', r === rank);
      row.classList.toggle('is-next', r === rank + 1 && !blocked);
      const n = document.createElement('b');
      n.textContent = ROMAN[r] ?? String(r);
      const p = document.createElement('p');
      p.textContent = texto;
      row.append(n, p);
      const estado = r === rank ? 'La llevas' : r === rank + 1 && !blocked ? 'Si la tomas' : '';
      if (estado) {
        const s = document.createElement('span');
        s.textContent = estado;
        p.append(s);
      }
      list.appendChild(row);
    });
    this.ficha.appendChild(list);

    if (evo) {
      const p = document.createElement('p');
      p.className = 'sim-ficha-evo';
      const b = document.createElement('b');
      b.textContent = `Completa ${evo.name}`;
      p.append(b, ` ${evo.description}`);
      this.ficha.appendChild(p);
    }
    if (blocked) {
      const p = document.createElement('p');
      p.className = 'sim-ficha-aviso';
      p.textContent = blocked;
      this.ficha.appendChild(p);
    }

    if (hoja) {
      const foot = document.createElement('div');
      foot.className = 'sim-ficha-foot';
      const no = document.createElement('button');
      no.className = 'menu-btn subtle sim-ficha-cerrar';
      no.textContent = 'Cerrar';
      no.addEventListener('click', () => this.cierraFicha());
      foot.appendChild(no);
      if (!blocked) {
        const si = document.createElement('button');
        si.className = 'menu-btn sim-ficha-elegir';
        si.textContent = `Elegir en la oleada ${wave}`;
        si.addEventListener('click', () => this.take(card.id));
        foot.appendChild(si);
      }
      this.ficha.appendChild(foot);
      this.ficha.style.left = '';
      this.ficha.style.top = '';
      this.ficha.scrollTop = 0;
    } else {
      this.colocaFicha();
    }
  }

  /** A la derecha de la ficha señalada, o a la izquierda si no cabe. */
  private colocaFicha(): void {
    if (!this.fichaDe || this.ficha.classList.contains('is-hoja')) return;
    const t = this.tileOf(this.fichaDe)?.getBoundingClientRect();
    if (!t) return;
    const r = this.root.getBoundingClientRect();
    const w = this.ficha.offsetWidth;
    const h = this.ficha.offsetHeight;
    let x = t.right + 10;
    if (x + w > r.right - 8) x = t.left - 10 - w;
    x = Math.min(r.right - 8 - w, Math.max(r.left + 8, x));
    const y = Math.max(r.top + 8, Math.min(t.top, r.bottom - 8 - h));
    this.ficha.style.left = `${x - r.left}px`;
    this.ficha.style.top = `${y - r.top}px`;
  }

  /**
   * Mide lo que ocupa cada carta en su peor caso: cualquier rango, y con el
   * aviso más largo que le pueda tocar. Se montan todas a la vez y se leen
   * después, así que el navegador sólo recoloca una vez.
   */
  private mideFichas(): void {
    const banco = document.createElement('div');
    banco.className = 'sim-banco';
    const puestas: [string, HTMLElement][] = [];
    for (const card of this.cards) {
      const aviso = card.requires
        ? `Necesitas ${this.rules.requirementText(card.requires)}`
        : card.family === 'reliquia' ? 'Sin hueco de reliquia' : 'Solo reliquias';
      const evos = this.evolutions.filter((e) => e.card === card.id || e.relic === card.id);
      for (let rank = 0; rank < card.maxRank; rank++) {
        for (const cara of [this.tileFace(card, rank, aviso, null), ...evos.map((e) => this.tileFace(card, rank, null, e))]) {
          cara.classList.add('is-node');
          banco.appendChild(cara);
          puestas.push([card.id, cara]);
        }
      }
    }
    this.root.appendChild(banco);
    this.altos.clear();
    for (const [id, cara] of puestas) {
      this.altos.set(id, Math.max(TILE_H, this.altos.get(id) ?? 0, cara.offsetHeight));
    }
    banco.remove();
    this.layout = null;
  }


  // ── El árbol: trazado, dibujo y manejo ──────────────────────────────

  /**
   * Los carriles, en el orden en que se leen.
   *
   * Arriba las cuatro ramas elementales y las reacciones, que es donde hay
   * árbol de verdad: dependencias, confluencias y evoluciones. Abajo el tronco
   * común, que no tiene dependencias ninguna --- son puertas --- y por eso se
   * dibuja como lo que es, una estantería ancha y no una rama.
   */
  private lanes(): { arriba: Lane[]; medio: Lane[]; abajo: Lane[] } {
    const of = (f: SimFamily): SimCard[] => this.cards.filter((c) => c.family === f);
    const rama = (el: SimElement): SimCard[] =>
      this.cards.filter((c) => c.element === el && c.family !== 'reaccion');

    const arriba: Lane[] = [
      { key: 'fuego', label: 'Fuego', element: 'fuego', cols: 2, cards: rama('fuego') },
      { key: 'hielo', label: 'Hielo', element: 'hielo', cols: 2, cards: rama('hielo') },
      { key: 'rayo', label: 'Rayo', element: 'rayo', cols: 2, cards: rama('rayo') },
      { key: 'veneno', label: 'Veneno', element: 'veneno', cols: 2, cards: rama('veneno') },
    ];
    // Las reacciones van en su propia banda, debajo y centradas bajo las
    // cuatro ramas. No es decoración: cada reacción cuelga de DOS elementos,
    // y puesta a un lado sus líneas cruzaban el árbol entero de esquina a
    // esquina --- un abanico de curvas que no dejaba leer nada. Debajo y en
    // medio, cada línea baja hacia ella desde su rama y se ve lo que el dueño
    // quería ver: dónde confluyen.
    const medio: Lane[] = [{ key: 'reaccion', label: 'Reacciones', cols: 5, cards: of('reaccion') }];
    const abajo: Lane[] = [
      { key: 'reliquia', label: FAMILY_LABEL.reliquia, cols: 4, cards: of('reliquia') },
      { key: 'regla', label: FAMILY_LABEL.regla, cols: 4, cards: of('regla').filter((c) => !c.element) },
      { key: 'stat', label: FAMILY_LABEL.stat, cols: 7, cards: of('stat') },
    ];
    return {
      arriba: arriba.filter((l) => l.cards.length > 0),
      medio: medio.filter((l) => l.cards.length > 0),
      abajo: abajo.filter((l) => l.cards.length > 0),
    };
  }

  /**
   * Cuántos saltos hay de un nodo hasta la puerta de la que cuelga.
   *
   * Una puerta (sin requisitos) está a cero. Lo demás, un paso por debajo de
   * la más honda de las cartas que pide. El tope de 12 es un seguro: el árbol
   * no tiene ciclos y hay una prueba que lo vigila (`tests/arbol.test.js`),
   * pero una recursión sin freno en el dibujo de la interfaz colgaría la
   * pestaña, y eso ya nos ha pasado una vez.
   */
  private depths(): Map<string, number> {
    const out = new Map<string, number>();
    const visiting = new Set<string>();
    const walk = (id: string, hops: number): number => {
      const seen = out.get(id);
      if (seen !== undefined) return seen;
      if (hops > 12 || visiting.has(id)) return 0;
      const card = this.byId.get(id);
      if (!card) return 0;
      visiting.add(id);
      const parents = this.rules.requirementCards(card.requires).filter((p) => this.byId.has(p));
      const d = parents.length === 0 ? 0 : 1 + Math.max(...parents.map((p) => walk(p, hops + 1)));
      visiting.delete(id);
      out.set(id, d);
      return d;
    };
    for (const c of this.cards) walk(c.id, 0);
    return out;
  }

  /** Calcula dónde va cada ficha. Una vez por vida del Simulador. */
  private buildLayout(): TreeLayout {
    const depth = this.depths();
    const at = new Map<string, { x: number; y: number; h: number }>();
    const lane = new Map<string, string>();
    const lanesOut: TreeLayout['lanes'] = [];

    /** Coloca un carril con su esquina en (x0, y0). Devuelve lo que ocupa. */
    const place = (lane0: Lane, x0: number, y0: number): { w: number; h: number } => {
      const porFila = new Map<number, SimCard[]>();
      for (const c of lane0.cards) {
        const d = depth.get(c.id) ?? 0;
        const lista = porFila.get(d);
        if (lista) lista.push(c);
        else porFila.set(d, [c]);
      }
      const niveles = [...porFila.keys()].sort((a, b) => a - b);
      const ancho = lane0.cols * TILE_W + (lane0.cols - 1) * GAP_X;
      let y = y0 + LANE_HEAD;
      const pide = (c: SimCard): string[] => this.rules.requirementCards(c.requires);
      // De quién cuelga algo más hondo de esta misma rama. La última no
      // cuenta: su línea baja por el centro y no cruza a nadie.
      const conHijos = new Set(
        lane0.element ? lane0.cards.filter((c) => (depth.get(c.id) ?? 0) === 2).flatMap(pide) : [],
      );
      /** Dónde queda, de media, aquello de lo que cuelga: así las líneas bajan rectas. */
      const padreX = (c: SimCard): number => {
        const xs = pide(c).flatMap((id) => (at.has(id) ? [at.get(id)!.x] : []));
        return xs.length > 0 ? xs.reduce((a, b) => a + b, 0) / xs.length : 0;
      };
      for (const nivel of niveles) {
        // Primero las que no llevan nada debajo, para que las líneas de las
        // demás no pasen por encima de ellas; luego, debajo de su padre. Y a
        // igualdad, por nombre: el orden tiene que ser el mismo cada vez que
        // se abre, o el jugador no puede aprenderse el sitio.
        const fila = porFila.get(nivel)!.slice().sort(
          (a, b) =>
            Number(conHijos.has(a.id)) - Number(conHijos.has(b.id)) ||
            (lane0.element ? padreX(a) - padreX(b) : 0) ||
            a.name.localeCompare(b.name, 'es'),
        );
        for (let i = 0; i < fila.length; i += lane0.cols) {
          const trozo = fila.slice(i, i + lane0.cols);
          // Centrado en el carril: una fila de uno queda en medio y no
          // pegada a la izquierda, que es lo que hace que un árbol
          // parezca un árbol.
          const usado = trozo.length * TILE_W + (trozo.length - 1) * GAP_X;
          const left = x0 + (ancho - usado) / 2;
          const alto = Math.max(...trozo.map((c) => this.altos.get(c.id) ?? TILE_H));
          trozo.forEach((c, k) => {
            at.set(c.id, { x: left + k * (TILE_W + GAP_X), y, h: alto });
            lane.set(c.id, lane0.key);
          });
          y += alto + GAP_Y;
        }
      }
      const h = y - y0 - GAP_Y + 12;
      lanesOut.push({ key: lane0.key, label: lane0.label, element: lane0.element, x: x0, y: y0, w: ancho, h });
      return { w: ancho, h };
    };

    // Banda de arriba: las ramas, una al lado de otra.
    let x = 0;
    let altoArriba = 0;
    const { arriba, medio, abajo } = this.lanes();
    for (const lane of arriba) {
      const { w, h } = place(lane, x, 0);
      x += w + LANE_GAP;
      if (h > altoArriba) altoArriba = h;
    }
    const anchoArriba = Math.max(0, x - LANE_GAP);

    // Banda del medio: las reacciones, centradas bajo las ramas.
    let altoMedio = 0;
    let yMedio = altoArriba + LANE_GAP * 2;
    for (const lane of medio) {
      const ancho = lane.cols * TILE_W + (lane.cols - 1) * GAP_X;
      const { h } = place(lane, Math.max(0, (anchoArriba - ancho) / 2), yMedio);
      yMedio += h + LANE_GAP;
      altoMedio += h + LANE_GAP;
    }

    // Banda de abajo: el tronco, repartido a lo ancho de la de arriba.
    const yAbajo = altoArriba + LANE_GAP * 2 + altoMedio + LANE_GAP;
    let bx = 0;
    let by = yAbajo;
    let filaAlto = 0;
    let anchoAbajo = 0;
    for (const lane of abajo) {
      const ancho = lane.cols * TILE_W + (lane.cols - 1) * GAP_X;
      if (bx > 0 && bx + ancho > anchoArriba) {
        bx = 0;
        by += filaAlto + LANE_GAP;
        filaAlto = 0;
      }
      const { w, h } = place(lane, bx, by);
      bx += w + LANE_GAP;
      if (bx - LANE_GAP > anchoAbajo) anchoAbajo = bx - LANE_GAP;
      if (h > filaAlto) filaAlto = h;
    }

    // Las aristas, ya con las dos bandas colocadas.
    const edges: { from: string; to: string }[] = [];
    for (const c of this.cards) {
      if (!at.has(c.id)) continue;
      for (const parent of this.rules.requirementCards(c.requires)) {
        if (at.has(parent)) edges.push({ from: parent, to: c.id });
      }
    }

    return {
      at,
      lane,
      edges,
      lanes: lanesOut,
      width: Math.max(anchoArriba, anchoAbajo),
      height: by + filaAlto,
    };
  }

  /** El trazado, calculado la primera vez que hace falta. */
  private treeLayout(): TreeLayout {
    if (!this.layout) this.layout = this.buildLayout();
    return this.layout;
  }

  /**
   * Encaja el árbol a lo ANCHO y lo deja arriba del todo.
   *
   * A lo alto no: el árbol es mucho más alto que ancho, y meterlo entero
   * dejaba la escala en el 31 %, donde no se lee un solo nombre --- medido el
   * 12 de diciembre de 2026 sobre la primera versión de esta pantalla. A lo
   * ancho se abre cerca del 55 %, que sí se lee, se ven las cuatro ramas de
   * un vistazo, y lo de abajo se alcanza arrastrando, que es para lo que
   * está el arrastre.
   */
  private fitTree(): void {
    const l = this.treeLayout();
    const w = this.treeView.clientWidth;
    const h = this.treeView.clientHeight;
    if (w < 40 || h < 40 || l.width < 1) return;
    this.view.k = Math.min(1, Math.max(0.2, (w - 28) / l.width));
    this.view.x = (w - l.width * this.view.k) / 2;
    this.view.y = 12;
    this.applyView();
    this.fitted = true;
  }

  /** Lleva `view` al lienzo. Nada más: ni recalcula ni repinta. */
  private applyView(): void {
    this.treeCanvas.style.transform =
      `translate(${this.view.x}px, ${this.view.y}px) scale(${this.view.k})`;
    this.treeZoomLabel.textContent = `${Math.round(this.view.k * 100)} %`;
    this.colocaFicha();
  }

  /**
   * Acerca o aleja dejando quieto el punto que hay bajo el ratón.
   *
   * Sin esto, acercarse con la rueda arrastra el árbol fuera de la pantalla y
   * hay que volver a buscarlo. Con esto, la rueda hace lo que hace en
   * cualquier mapa: el sitio al que apuntas se queda donde está.
   */
  private zoomAt(factor: number, px: number, py: number): void {
    const k0 = this.view.k;
    const k = Math.min(1.6, Math.max(0.12, k0 * factor));
    if (k === k0) return;
    this.view.x = px - ((px - this.view.x) * k) / k0;
    this.view.y = py - ((py - this.view.y) * k) / k0;
    this.view.k = k;
    this.applyView();
  }

  private cardTile(
    card: SimCard,
    ranks: Map<string, number>,
    evolved: Set<string>,
    offer: { takeable: Set<string>; relicOnly: boolean },
  ): HTMLElement {
    const rank = ranks.get(card.id) ?? 0;
    const blocked = this.blockedReason(card, ranks, offer);
    const evo = blocked ? null : this.completes(card.id, ranks, evolved);
    const tile = this.tileFace(card, rank, blocked, evo);
    tile.addEventListener('click', () => {
      // Con el dedo, tocar enseña la carta entera y se elige desde ahí: antes
      // la cogía sin que se hubiera podido leer.
      if (this.conDedo) this.abreFicha(card.id, true);
      else if (!blocked) this.take(card.id);
    });
    return tile;
  }

  /** La ficha dibujada, sin nada que pulsar: la misma que se mide y que se ve. */
  private tileFace(card: SimCard, rank: number, blocked: string | null, evo: SimEvolution | null): HTMLElement {
    const tile = document.createElement('button');
    tile.className = 'sim-card';
    tile.classList.toggle('is-blocked', blocked !== null);
    tile.classList.toggle('is-held', rank > 0);
    if (card.element) tile.classList.add(`is-${card.element}`);

    const top = document.createElement('div');
    top.className = 'sim-card-top';
    top.appendChild(glyph(card.icon, 20));
    const name = document.createElement('strong');
    name.textContent = card.name;
    top.appendChild(name);

    const pips = document.createElement('span');
    pips.className = 'sim-pips';
    for (let i = 1; i <= card.maxRank; i++) {
      const pip = document.createElement('i');
      pip.classList.toggle('is-on', i <= rank);
      pip.classList.toggle('is-next', i === rank + 1 && !blocked);
      pips.appendChild(pip);
    }
    top.appendChild(pips);

    const text = document.createElement('p');
    // The text for the rank being TAKEN, not the one held: a card that says
    // what you already have is not a choice, it is a receipt.
    const shown = Math.min(card.maxRank, rank + 1);
    text.textContent = card.rankText[shown - 1] ?? '';

    // ...and the rank that text belongs to, said out loud. Without it the same
    // card reads "-9 % de velocidad" here and "-6 %" in the build column, and
    // nothing tells the player that both are true, of different ranks. A
    // number on a card is the number the player gets: this one needs its rank
    // written next to it before that is true.
    tile.append(top, text);
    if (rank < card.maxRank) {
      const at = document.createElement('span');
      at.className = 'sim-rank-next';
      at.textContent = `rango ${ROMAN[shown]} si la tomas`;
      tile.appendChild(at);
    }

    if (card.element) {
      const tag = document.createElement('span');
      tag.className = 'sim-tag sim-tag-element';
      tag.textContent = ELEMENT_LABEL[card.element];
      tile.appendChild(tag);
    }
    if (evo) {
      const tag = document.createElement('span');
      tag.className = 'sim-tag sim-tag-evo';
      tag.textContent = `Completa ${evo.name}`;
      tile.appendChild(tag);
    }
    if (blocked) {
      const tag = document.createElement('span');
      tag.className = 'sim-tag sim-tag-blocked';
      tag.textContent = blocked;
      tile.appendChild(tag);
    }

    return tile;
  }

  private renderBuild(): void {
    this.build.textContent = '';
    const last = this.rules.totalWaves;
    const ranks = this.ranksBefore(last + 1);
    const evolved = this.evolvedBy(last);
    const hero = this.heroes.find((h) => h.id === this.heroId);

    // ── The hero's own four, which no card can replace ───────────────────────
    if (hero) {
      const h3 = document.createElement('h3');
      h3.textContent = 'Habilidades del héroe';
      this.build.appendChild(h3);
      const kit = document.createElement('div');
      kit.className = 'sim-kit';
      for (const ability of hero.abilities) {
        const row = document.createElement('div');
        row.className = 'sim-kit-row';
        row.appendChild(glyph(ability.icon, 18));
        const label = document.createElement('div');
        const key = document.createElement('b');
        key.textContent = `${ability.key.toUpperCase()} · ${ability.name}`;
        const desc = document.createElement('span');
        desc.textContent = ability.description;
        label.append(key, desc);
        row.appendChild(label);
        kit.appendChild(row);
      }
      this.build.appendChild(kit);
    }

    // ── What the plan ends up holding ────────────────────────────────────────
    const h3b = document.createElement('h3');
    const taken = [...this.picks.values()].length;
    h3b.textContent = `Construcción (${taken} de ${this.slots().length} cartas)`;
    this.build.appendChild(h3b);

    if (ranks.size === 0) {
      const empty = document.createElement('p');
      empty.className = 'sim-empty';
      empty.textContent = 'Elige una carta para la oleada 2 y el resto de huecos se irán abriendo.';
      this.build.appendChild(empty);
    } else {
      const held = document.createElement('div');
      held.className = 'sim-held';
      const order = [...ranks.entries()].sort((a, b) => {
        const fa = this.byId.get(a[0])?.family === 'reliquia' ? 0 : 1;
        const fb = this.byId.get(b[0])?.family === 'reliquia' ? 0 : 1;
        return fa - fb || b[1] - a[1];
      });
      for (const [id, rank] of order) {
        const card = this.byId.get(id);
        if (!card) continue;
        const row = document.createElement('div');
        row.className = 'sim-held-row';
        if (card.element) row.classList.add(`is-${card.element}`);
        row.appendChild(glyph(card.icon, 16));
        const name = document.createElement('b');
        name.textContent = card.name;
        const r = document.createElement('em');
        r.textContent = `${ROMAN[rank] ?? rank}/${ROMAN[card.maxRank] ?? card.maxRank}`;
        const text = document.createElement('span');
        text.textContent = card.rankText[rank - 1] ?? '';
        row.append(name, r, text);
        held.appendChild(row);
      }
      this.build.appendChild(held);
    }

    // ── The tree: where the picks confluyen ──────────────────────────────────
    //
    // Grouped by relic, because that is the shape it actually has. There are
    // thirty-nine evolutions and every one of them hangs off a relic: the
    // seven originals off their partner card, and the thirty-two elemental
    // ones off the four element cards. A flat list of thirty-nine rows is a
    // list; eight short branches is a tree, which is what was asked for.
    const h3c = document.createElement('h3');
    h3c.textContent = 'Evoluciones';
    this.build.appendChild(h3c);

    const filterRow = document.createElement('label');
    filterRow.className = 'sim-filter';
    const filterBox = document.createElement('input');
    filterBox.type = 'checkbox';
    filterBox.checked = this.onlyMine;
    filterBox.addEventListener('change', () => {
      this.onlyMine = filterBox.checked;
      this.renderBuild();
    });
    const filterText = document.createElement('span');
    filterText.textContent = 'Solo las reliquias de mi plan';
    filterRow.append(filterBox, filterText);
    this.build.appendChild(filterRow);

    const tree = document.createElement('div');
    tree.className = 'sim-tree';

    const relicIds = this.cards.filter((c) => c.family === 'reliquia').map((c) => c.id);
    const mine = new Set(this.relicsHeld(ranks));
    const branches = [...relicIds].sort((a, b) => Number(mine.has(b)) - Number(mine.has(a)));

    for (const relicId of branches) {
      if (this.onlyMine && mine.size > 0 && !mine.has(relicId)) continue;
      const relic = this.byId.get(relicId);
      if (!relic) continue;
      const list = this.evolutions.filter((e) => e.relic === relicId);
      if (list.length === 0) continue;

      const relicRank = ranks.get(relicId) ?? 0;
      const branch = document.createElement('div');
      branch.className = 'sim-branch';
      branch.classList.toggle('is-mine', mine.has(relicId));

      const bh = document.createElement('div');
      bh.className = 'sim-branch-head';
      bh.appendChild(glyph(relic.icon, 16));
      const bn = document.createElement('b');
      bn.textContent = relic.name;
      const br = document.createElement('em');
      br.textContent = `${ROMAN[relicRank] || '—'}/${ROMAN[relic.maxRank]}`;
      bh.append(bn, br);
      branch.appendChild(bh);

      // Done first, then whatever the plan is closest to finishing.
      const sorted = [...list].sort((a, b) => {
        const da = evolved.has(a.id) ? 1 : 0;
        const db = evolved.has(b.id) ? 1 : 0;
        if (da !== db) return db - da;
        return (ranks.get(b.card) ?? 0) - (ranks.get(a.card) ?? 0);
      });
      for (const evo of sorted) branch.appendChild(this.evoRow(evo, ranks, evolved));
      tree.appendChild(branch);
    }
    this.build.appendChild(tree);

    // ── The reaction table, which is the other way cards confluyen ───────────
    const h3d = document.createElement('h3');
    h3d.textContent = 'Reacciones elementales';
    this.build.appendChild(h3d);

    // How you GET one, which the first version of this panel never said. The
    // owner asked for exactly this: "Sabemos cómo obtener las evoluciones.
    // Pero no sabemos cómo obtener las reacciones elementales."
    const how = document.createElement('p');
    how.className = 'sim-how';
    how.textContent =
      'No se eligen: una reacción ocurre sola cuando un enemigo lleva dos elementos distintos a la vez. ' +
      'Basta con llevar las dos cartas — cada golpe tuyo aplica todos los elementos que tengas, así que dos ' +
      'cartas elementales en el mismo plan reaccionan en cada cuerpo, como mucho una vez cada 1,5 s. ' +
      'Las reliquias evolucionadas también aplican elementos, y cuentan igual.';
    this.build.appendChild(how);

    const cardOf = new Map<SimElement, SimCard>();
    for (const c of this.cards) if (c.element) cardOf.set(c.element, c);

    const table = document.createElement('div');
    table.className = 'sim-reactions';
    for (const r of this.reactions) {
      const ca = cardOf.get(r.a);
      const cb = cardOf.get(r.b);
      const hasA = Boolean(ca && (ranks.get(ca.id) ?? 0) > 0);
      const hasB = Boolean(cb && (ranks.get(cb.id) ?? 0) > 0);

      const row = document.createElement('div');
      row.className = 'sim-reaction';
      row.classList.toggle('is-live', hasA && hasB);

      const pair = document.createElement('span');
      pair.className = 'sim-reaction-pair';
      pair.innerHTML = `<i class="is-${r.a}"></i><i class="is-${r.b}"></i>`;

      const name = document.createElement('b');
      name.textContent = r.name;

      // The two cards by NAME, not by element: the element is a colour and a
      // word, the card is the thing the player clicks.
      const need = document.createElement('u');
      need.className = 'sim-reaction-need';
      if (hasA && hasB) {
        need.textContent = `Lista: llevas ${ca?.name} y ${cb?.name}`;
      } else if (hasA || hasB) {
        need.textContent = `Te falta ${hasA ? cb?.name : ca?.name}`;
      } else {
        need.textContent = `Necesitas ${ca?.name} + ${cb?.name}`;
      }

      const text = document.createElement('span');
      text.className = 'sim-reaction-text';
      text.textContent = r.text;

      row.append(pair, name, need, text);
      table.appendChild(row);
    }
    this.build.appendChild(table);
  }

  /** One evolution, with a bar per leg so the missing half is visible. */
  private evoRow(evo: SimEvolution, ranks: Map<string, number>, evolved: Set<string>): HTMLElement {
    const relic = this.byId.get(evo.relic);
    const card = this.byId.get(evo.card);
    const row = document.createElement('div');
    row.className = 'sim-evo';
    if (!relic || !card) return row;

    const relicRank = ranks.get(evo.relic) ?? 0;
    const cardRank = ranks.get(evo.card) ?? 0;
    const done = evolved.has(evo.id);
    row.classList.toggle('is-done', done);
    if (card.element) row.classList.add(`is-${card.element}`);

    const head = document.createElement('div');
    head.className = 'sim-evo-head';
    const name = document.createElement('b');
    name.textContent = evo.name;
    head.appendChild(name);

    const need = document.createElement('span');
    need.className = 'sim-evo-need';
    need.textContent = done
      ? 'Lograda'
      : `${relic.name} ${ROMAN[relicRank] || '—'}/${ROMAN[relic.maxRank]} + ${card.name} ${ROMAN[cardRank] || '—'}/${ROMAN[evo.cardRank]}`;
    head.appendChild(need);

    const bars = document.createElement('div');
    bars.className = 'sim-evo-bars';
    for (const [have, want] of [
      [relicRank, relic.maxRank],
      [cardRank, evo.cardRank],
    ]) {
      const bar = document.createElement('i');
      const fill = document.createElement('u');
      fill.style.width = `${Math.min(100, (have / Math.max(1, want)) * 100)}%`;
      bar.appendChild(fill);
      bars.appendChild(bar);
    }

    const desc = document.createElement('p');
    desc.textContent = evo.description;

    row.append(head, bars, desc);
    return row;
  }

  // ── Open and close ─────────────────────────────────────────────────────────

  onClose: (() => void) | null = null;

  /**
   * Escape closes it, and the listener is only attached while it is open.
   *
   * A permanent document listener would swallow the key from the pause plate,
   * which owns Escape everywhere else in the session. Captured, because the
   * planner is drawn over the hero screen and the key belongs to whatever is
   * on top.
   */
  private readonly onKey = (e: KeyboardEvent): void => {
    if (e.key !== 'Escape') return;
    e.stopPropagation();
    e.preventDefault();
    this.close();
  };

  open(heroId?: string): void {
    if (heroId && this.heroes.some((h) => h.id === heroId)) this.heroId = heroId;
    this.root.classList.remove('is-hidden');
    // Ahora sí se ve, y sólo a la vista se puede medir.
    this.mideFichas();
    this.render();
    window.addEventListener('keydown', this.onKey, true);
  }

  private close(): void {
    window.removeEventListener('keydown', this.onKey, true);
    this.cierraFicha();
    this.root.classList.add('is-hidden');
    this.onClose?.();
  }
}
