/**
 * Guards the card tree (docs/ARBOL_DE_CARTAS.md).
 *
 * ## Why this reads the source instead of importing it
 *
 * `src/gameplay/draft.ts` imports through the `@/` alias, which Vite resolves
 * and plain Node does not, so the catalogue cannot be imported here the way
 * `detmath.test.js` imports its module. The catalogue is written in one
 * uniform shape, though -- `id: '...'` then `requires: at('x', 2)` -- so it
 * can be read, and reading it catches the three failures that actually matter:
 *
 *  1. A requirement naming a card that does not exist. A typo there does not
 *     throw: `requirementMet` would just never be satisfied and the node would
 *     be unreachable for the whole run, silently.
 *  2. A cycle. Two nodes each waiting for the other is a branch nobody can
 *     ever enter.
 *  3. Not enough gates. The owner's rule is that you can never be locked out
 *     -- "siempre se puede abrir otro camino desde el inicio" -- and that
 *     rests on the gates having more ranks between them than a run has drafts.
 *
 * Run with `npm test`.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const SRC = readFileSync('src/gameplay/draft.ts', 'utf8');

/** Where the catalogue starts and stops, so comments elsewhere cannot fool us. */
const CATALOGUE = (() => {
  const from = SRC.indexOf('const STAT_CARDS: DraftCard[] = [');
  const to = SRC.indexOf('export const DRAFT_CARDS');
  assert.ok(from > 0 && to > from, 'the catalogue moved; this test has to move with it');
  return SRC.slice(from, to);
})();

/**
 * Every card, in order, with the requirement text that followed its id.
 *
 * Split on `id: '`, so each piece begins with one card's id and ends where the
 * next one starts -- which is exactly the block that card's own `requires`
 * lives in.
 */
function readCards() {
  const out = [];
  const pieces = CATALOGUE.split(/\bid: '/).slice(1);
  for (const piece of pieces) {
    const id = piece.slice(0, piece.indexOf("'"));
    const maxRank = Number(/maxRank: (\d+)/.exec(piece)?.[1] ?? 0);
    const requires = /requires: ([^\n]+)/.exec(piece)?.[1] ?? '';
    out.push({ id, maxRank, requires });
  }
  return out;
}

/** The card ids a requirement expression names. */
function referenced(requires) {
  return [...requires.matchAll(/(?:at|maxed)\('([^']+)'/g)].map((m) => m[1]);
}

const CARDS = readCards();
const BY_ID = new Map(CARDS.map((c) => [c.id, c]));

test('the catalogue is the size the design says', () => {
  // 72 nodes plus the twelve relics. The landing prints this number too.
  assert.equal(CARDS.length, 84, `expected 84 cards, read ${CARDS.length}`);
  const ranks = CARDS.reduce((n, c) => n + c.maxRank, 0);
  assert.ok(ranks > 200, `expected over 200 ranks, read ${ranks}`);
  assert.ok(
    CARDS.every((c) => c.maxRank >= 1),
    'every card needs a maxRank',
  );
});

test('every card id is unique', () => {
  const seen = new Set();
  for (const card of CARDS) {
    assert.ok(!seen.has(card.id), `two cards share the id ${card.id}`);
    seen.add(card.id);
  }
});

test('every requirement names a card that exists', () => {
  for (const card of CARDS) {
    for (const needed of referenced(card.requires)) {
      assert.ok(BY_ID.has(needed), `${card.id} requires ${needed}, which is not a card`);
    }
  }
});

test('no requirement asks for a rank the card does not have', () => {
  for (const card of CARDS) {
    for (const m of card.requires.matchAll(/at\('([^']+)', (\d+)\)/g)) {
      const target = BY_ID.get(m[1]);
      assert.ok(target, `${card.id} requires ${m[1]}`);
      assert.ok(
        Number(m[2]) <= target.maxRank,
        `${card.id} wants ${m[1]} at ${m[2]}, but it only goes to ${target.maxRank}`,
      );
    }
  }
});

test('the tree has no cycles', () => {
  const seen = new Map();
  const walk = (id, trail) => {
    if (seen.get(id) === 'done') return;
    assert.ok(seen.get(id) !== 'open', `cycle: ${[...trail, id].join(' -> ')}`);
    seen.set(id, 'open');
    for (const needed of referenced(BY_ID.get(id)?.requires ?? '')) {
      walk(needed, [...trail, id]);
    }
    seen.set(id, 'done');
  };
  for (const card of CARDS) walk(card.id, []);
});

test('the gates cannot run out before a run does', () => {
  const gates = CARDS.filter((c) => c.requires === '');
  const ranks = gates.reduce((n, c) => n + c.maxRank, 0);
  // A sixty-wave run deals a card on every wave from the second, minus the
  // relic-only drafts: 59 - 11 = 48. The gates have to outlast that, or a
  // player could reach a draft with nothing legal left to offer.
  assert.ok(ranks > 48, `gates hold ${ranks} ranks, which is not more than a run's 48 drafts`);
  // And the four element cards must be among them: they are the doors to the
  // whole elemental zone, and the reaction zone behind it.
  for (const element of ['yesca', 'escarcha', 'chispa', 'savia']) {
    assert.equal(BY_ID.get(element)?.requires, '', `${element} must be a gate`);
  }
});

test('every branch node is reachable from a gate', () => {
  const reach = (id, depth = 0) => {
    assert.ok(depth < 12, `${id} is buried deeper than the tree is tall`);
    const requires = BY_ID.get(id)?.requires ?? '';
    if (requires === '') return true;
    return referenced(requires).every((needed) => reach(needed, depth + 1));
  };
  for (const card of CARDS) assert.ok(reach(card.id), `${card.id} hangs off nothing`);
});

test('every node of the tree is implemented', () => {
  /**
   * The rule the project does not bend: a number printed on a card is the
   * number the player gets. A node in the catalogue that nothing in the engine
   * reads is a printed lie, so every new id has to appear somewhere outside
   * the catalogue block -- in the module's own code, or in the modifier list
   * it is declared with.
   */
  const code = SRC.slice(0, SRC.indexOf('const STAT_CARDS')) + SRC.slice(SRC.indexOf('export const DRAFT_CARDS'));
  const declared = CATALOGUE;
  const missing = [];
  for (const card of CARDS) {
    // A card whose whole effect is a stat modifier is implemented where it is
    // declared: `modifiers: [mod('armor', 'flat', 4, 'corteza')]`.
    const inPlace = new RegExp(`mod\\('[^']+', '[^']+', [-\\d.]+, '${card.id}'\\)`).test(declared);
    if (inPlace) continue;
    if (code.includes(`'${card.id}'`) || code.includes(`${card.id}`)) continue;
    missing.push(card.id);
  }
  assert.deepEqual(missing, [], `declared and never read: ${missing.join(', ')}`);
});
