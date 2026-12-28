/**
 * La forma de una orden, y el filtro por el que pasa. Owner: GAMEPLAY.
 *
 * Aparte de `commands.ts` porque la usan dos: cada ordenador, antes de
 * ejecutarla, y el servidor de partidas, antes de repartirla. El servidor corre
 * en Node sin empaquetar, así que este fichero sólo puede importar tipos: ni un
 * valor de otro módulo, ni sintaxis que Node no sepa borrar.
 */

import type { EntityId, Vec2 } from '@/core/contracts';
import type { AbilityTarget } from './abilities';
import type { InvocationId } from './invocations';
import type { AttributeId } from './progression';

export type Command =
  | { kind: 'move'; pos: Vec2 }
  | { kind: 'attack'; targetId: EntityId }
  | { kind: 'attackMove'; pos: Vec2 }
  | { kind: 'stop' }
  | { kind: 'cast'; index: number; target: AbilityTarget }
  | { kind: 'buy'; itemId: string }
  | { kind: 'use'; itemId: string }
  // Back to the counter for half, and onto the floor for nothing.
  | { kind: 'sell'; itemId: string }
  | { kind: 'drop'; itemId: string }
  // Handing things to a team-mate. Gold travels any distance; an item does
  // not, and lands on the ground if the recipient has no room -- see
  // `EconomyModule.giveItem`.
  | { kind: 'giveGold'; toId: EntityId; amount: number }
  | { kind: 'giveItem'; toId: EntityId; itemId: string }
  | { kind: 'pickUp'; dropId: number }
  /**
   * "I am ready, send the next wave."
   *
   * Solo only -- see `MatchModule.advanceWave` -- but it still travels this
   * road rather than reaching into the wave module from the UI, because the
   * tick it lands on is the tick the next wave is announced on, and a replay
   * that disagreed about which tick that was would diverge from there to the
   * end of the match.
   */
  | { kind: 'advanceWave' }
  // Conjure a pack where the player pointed. The position travels with the
  // command, because it is the player's decision and every machine has to
  // resolve it identically.
  | { kind: 'summon'; pos: Vec2 }
  /**
   * Orders conjured creeps to a spot.
   *
   * A list, not one id: the player drags a box over five of them and sends
   * them together, and five separate commands would arrive on five different
   * ticks and scatter the pack.
   */
  | {
      kind: 'herd';
      ids: EntityId[];
      /**
       * `move` walks them to `pos` past anything in the way; `attackMove`
       * walks the same path and stops to fight; `attack` sets `targetId`;
       * `hold` roots them where they stand.
       */
      order: 'move' | 'attackMove' | 'attack' | 'hold';
      pos?: Vec2;
      targetId?: EntityId;
    }
  | { kind: 'attribute'; attribute: AttributeId }
  /**
   * A card taken from the draft.
   *
   * Through the same door as everything else, and that is the whole reason
   * the draft's hold is simulation state rather than `engine.setPaused`: a
   * paused engine runs no ticks, and a command booked for a tick that never
   * comes is a game deadlocked on its own menu.
   */
  | { kind: 'draftPick'; cardId: string }
  /** A player power: `Parar el tiempo`, `Ver lo invisible`. */
  | { kind: 'invoke'; id: InvocationId }
  /** The player left or surrendered. Online, the server issues it on a disconnect. */
  | { kind: 'forfeit' };

/** A command and the player slot that issued it. */
export interface SlotCommand {
  slot: number;
  cmd: Command;
}

// All four, and the fourth is the point: `reach` was missing, so a Destreza
// point arriving over the wire was dropped on the floor while the client that
// sent it applied it locally. That is not a lost click, it is a divergence --
// the two machines disagree about the hero's attack speed from that tick on,
// and the checksum catches it seconds later with no clue as to why.
const ATTRIBUTES: readonly AttributeId[] = ['power', 'vitality', 'focus', 'reach'];

/** Las mismas que `INVOCATIONS`: el tipo no deja que falte ninguna. */
const INVOCATIONS: Record<InvocationId, true> = { stopTime: true, trueSight: true };

/**
 * Más allá de aquí no apunta nadie que esté jugando: el mapa acaba en 120. Una
 * orden escrita a mano puede decir `1e300`, y con eso se le pide a cada
 * ordenador que busque un camino hasta allí.
 */
const LEJOS = 400;

const finite = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n);
const near = (n: number): number => Math.max(-LEJOS, Math.min(LEJOS, n));
const vec = (v: unknown): Vec2 | null => {
  const o = v as { x?: unknown; z?: unknown } | null;
  return o && finite(o.x) && finite(o.z) ? { x: near(o.x), z: near(o.z) } : null;
};
const shortString = (s: unknown): s is string => typeof s === 'string' && s.length > 0 && s.length <= 64;

/**
 * Rebuilds a command from untrusted data, or returns null.
 *
 * Commands cross the network, so their shape cannot be assumed. Rebuilding
 * rather than checking-and-passing also strips any extra fields, so what the
 * simulation executes is exactly the typed command and nothing else.
 */
export function sanitizeCommand(raw: unknown): Command | null {
  const c = raw as { kind?: unknown } & Record<string, unknown>;
  if (!c || typeof c !== 'object') return null;
  switch (c.kind) {
    case 'move':
    case 'attackMove': {
      const pos = vec(c.pos);
      return pos ? { kind: c.kind, pos } : null;
    }
    case 'attack':
      return Number.isInteger(c.targetId) ? { kind: 'attack', targetId: c.targetId as number } : null;
    case 'stop':
      return { kind: 'stop' };
    case 'forfeit':
      return { kind: 'forfeit' };
    case 'advanceWave':
      return { kind: 'advanceWave' };
    case 'cast': {
      if (!Number.isInteger(c.index) || (c.index as number) < 0 || (c.index as number) > 3) return null;
      const t = c.target as { kind?: unknown; id?: unknown; pos?: unknown } | null;
      let target: AbilityTarget | null = null;
      if (t?.kind === 'self') target = { kind: 'self' };
      else if (t?.kind === 'unit' && Number.isInteger(t.id)) target = { kind: 'unit', id: t.id as number };
      else if (t?.kind === 'point') {
        const pos = vec(t.pos);
        if (pos) target = { kind: 'point', pos };
      }
      return target ? { kind: 'cast', index: c.index as number, target } : null;
    }
    case 'buy':
    case 'use':
    case 'sell':
    case 'drop':
      return shortString(c.itemId) ? { kind: c.kind, itemId: c.itemId } : null;
    case 'draftPick':
      // Only that the string is sane. Whether the card was on this hero's
      // table is the draft module's business, and it refuses the rest.
      return shortString(c.cardId) ? { kind: 'draftPick', cardId: c.cardId } : null;
    case 'giveGold': {
      // Clamped to a sane integer here rather than trusted: this arrives over
      // the wire and a negative amount would turn a gift into a theft.
      const amount = Math.floor(Number(c.amount));
      return Number.isInteger(c.toId) && Number.isFinite(amount) && amount > 0
        ? { kind: 'giveGold', toId: c.toId as number, amount: Math.min(amount, 1e6) }
        : null;
    }
    case 'giveItem':
      return Number.isInteger(c.toId) && shortString(c.itemId)
        ? { kind: 'giveItem', toId: c.toId as number, itemId: c.itemId }
        : null;
    case 'pickUp':
      return Number.isInteger(c.dropId) ? { kind: 'pickUp', dropId: c.dropId as number } : null;
    case 'summon': {
      const pos = vec(c.pos);
      return pos ? { kind: 'summon', pos } : null;
    }
    case 'herd': {
      if (!Array.isArray(c.ids)) return null;
      const order =
        c.order === 'attack' || c.order === 'hold' || c.order === 'attackMove'
          ? c.order
          : 'move';
      const pos = vec(c.pos);
      // A march with nowhere to go, or an attack with nothing to hit, is not
      // an order. Hold needs neither.
      if ((order === 'move' || order === 'attackMove') && !pos) return null;
      if (order === 'attack' && !Number.isInteger(c.targetId)) return null;
      // Capped: the list arrives over the wire and a selection cannot be
      // larger than what a player can own.
      const ids = c.ids.filter((v) => Number.isInteger(v)).slice(0, 64) as EntityId[];
      if (!ids.length) return null;
      return { kind: 'herd', ids, order, pos: pos ?? undefined, targetId: c.targetId as EntityId };
    }
    case 'invoke':
      // `hasOwn` y no `in`: con `in` también vale "constructor", que no tiene
      // precio, y restarle al oro algo que no es un número lo deja en NaN: a
      // partir de ahí ninguna compra es demasiado cara.
      return typeof c.id === 'string' && Object.hasOwn(INVOCATIONS, c.id)
        ? { kind: 'invoke', id: c.id as InvocationId }
        : null;
    case 'attribute':
      return ATTRIBUTES.includes(c.attribute as AttributeId)
        ? { kind: 'attribute', attribute: c.attribute as AttributeId }
        : null;
    default:
      return null;
  }
}
