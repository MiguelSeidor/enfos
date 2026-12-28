/**
 * Player commands. Owner: GAMEPLAY.
 *
 * Everything a player does that changes the simulation — walking, attacking,
 * casting, buying, drinking, spending a point — arrives here as a `Command`
 * booked for a specific tick, and nowhere else. That single door is what makes
 * online play possible: every machine books the same commands for the same
 * ticks, so every machine computes the same match. A click that reached into
 * gameplay directly would change one machine's world and not the other's.
 *
 * Solo play goes through the same door, booking each command for the next
 * tick, so the path a solo player exercises is exactly the one online uses.
 *
 * Order 250: after units (200), before movement (300), so an order booked for
 * tick T is already steering the hero on tick T.
 */

import type { EntityId, GameContext, GameModule } from '@/core/contracts';
import type { EconomyModule } from '@/economy/economy';
import type { AbilityModule } from './abilities';
import { isHostileTo } from './combat';
import type { MatchModule } from './match';
import { heroOrders, issueOrder } from './movement';
import type { ProgressionModule } from './progression';
import type { DraftModule } from './draft';
import type { InvocationModule } from './invocations';
import type { SabotageModule } from './sabotage';
import type { SlotCommand } from './commandShape';

export { sanitizeCommand, type Command, type SlotCommand } from './commandShape';

export class CommandModule implements GameModule {
  readonly id = 'commands';
  readonly order = 250;

  private ctx!: GameContext;
  private readonly booked = new Map<number, SlotCommand[]>();

  constructor(
    private readonly match: MatchModule,
    private readonly abilities: AbilityModule,
    private readonly economy: EconomyModule,
    private readonly progression: ProgressionModule,
    private readonly invocations: InvocationModule,
    private readonly draft: DraftModule,
  ) {}

  /**
   * Set by `createGameplay` after construction, the way `economy.sabotage` is:
   * the sabotage module is built after this one, and taking it in the
   * constructor would mean reordering the whole bundle for one field.
   */
  sabotage!: SabotageModule;

  init(ctx: GameContext): void {
    this.ctx = ctx;
  }

  /** The next tick a command can still be booked for. */
  get nextTick(): number {
    return this.ctx.clock.tick + 1;
  }

  /**
   * Books commands to run at the start of `tick`. Booking for a tick already
   * simulated would apply on one machine and not another, so it is refused
   * loudly rather than silently run late.
   */
  book(tick: number, commands: readonly SlotCommand[]): void {
    if (commands.length === 0) return;
    if (tick <= this.ctx.clock.tick) {
      console.error(`[commands] booked for tick ${tick}, already at ${this.ctx.clock.tick}`);
      return;
    }
    const list = this.booked.get(tick);
    if (list) list.push(...commands);
    else this.booked.set(tick, [...commands]);
  }

  fixedUpdate(_step: number, ctx: GameContext): void {
    const list = this.booked.get(ctx.clock.tick);
    if (!list) return;
    this.booked.delete(ctx.clock.tick);
    for (const entry of list) this.execute(entry);
  }

  private execute({ slot, cmd }: SlotCommand): void {
    const hero = this.match.heroOfSlot(slot);
    if (!hero) return;
    switch (cmd.kind) {
      case 'move':
        issueOrder(hero.id, { kind: 'move', pos: { x: cmd.pos.x, z: cmd.pos.z } });
        return;
      case 'attackMove':
        issueOrder(hero.id, { kind: 'attackMove', pos: { x: cmd.pos.x, z: cmd.pos.z } });
        return;
      case 'attack': {
        // Only something this hero may actually fight: a creep or the other
        // team. A forged id pointing at a teammate or at nothing is dropped
        // rather than chased.
        const target = this.ctx.match.units.get(cmd.targetId);
        if (!target || !isHostileTo(hero, target)) return;
        issueOrder(hero.id, { kind: 'attack', targetId: cmd.targetId });
        return;
      }
      case 'stop':
        heroOrders.delete(hero.id);
        hero.targetId = null;
        return;
      case 'cast':
        this.abilities.request(hero.id, cmd.index, cmd.target);
        return;
      case 'buy':
        this.report(hero.id, this.economy.buy(hero.id, cmd.itemId));
        return;
      case 'use':
        this.report(hero.id, this.economy.useItem(hero.id, cmd.itemId));
        return;
      case 'sell':
        this.report(hero.id, this.economy.sell(hero.id, cmd.itemId));
        return;
      case 'drop':
        this.report(hero.id, this.economy.dropItem(hero.id, cmd.itemId));
        return;
      case 'giveGold':
        this.report(hero.id, this.economy.giveGold(hero.id, cmd.toId, cmd.amount));
        return;
      case 'giveItem':
        this.report(hero.id, this.economy.giveItem(hero.id, cmd.toId, cmd.itemId));
        return;
      case 'pickUp':
        this.report(hero.id, this.economy.pickUp(hero.id, cmd.dropId));
        return;
      case 'summon':
        this.report(hero.id, this.sabotage.summon(hero.id, cmd.pos));
        return;
      case 'herd':
        this.sabotage.herd(hero.id, cmd.ids, cmd.order, cmd.pos, cmd.targetId);
        return;
      case 'invoke':
        this.report(hero.id, this.invocations.invoke(hero.id, cmd.id));
        return;
      case 'attribute':
        this.progression.spend(hero.id, cmd.attribute);
        return;
      case 'draftPick':
        this.draft.pick(hero.id, cmd.cardId);
        return;
      case 'forfeit':
        this.match.forfeit(slot);
        this.draft.leave(hero.id);
        return;
      case 'advanceWave':
        this.match.advanceWave(slot);
        return;
    }
  }

  /** A refused purchase explains itself — to the player who tried it. */
  private report(heroId: EntityId, result: { ok: boolean; reason?: string }): void {
    if (result.ok || !result.reason) return;
    this.ctx.bus.emit('ui:notify', { text: result.reason, severity: 'warn', refused: true, heroId });
  }

  /**
   * Booked commands are deliberately not part of a snapshot: every command
   * after the snapshot's tick is booked again from the turns that carry it,
   * so a restore starts with an empty book.
   */
  beforeRestore(): void {
    this.booked.clear();
  }

  dispose(): void {
    this.booked.clear();
  }
}

