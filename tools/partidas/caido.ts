/**
 * Con el heroe caido se puede seguir usando la tienda de sabotaje, y solo esa.
 *
 * Se mira en solitario y en linea (1 contra 1): se tumba al heroe y se compra
 * todo lo que vende esa tienda mientras corre la cuenta atras.
 *
 * Lo corre `tests/caido.test.js`.
 */

import { readFileSync } from 'node:fs';
import type { HeroState } from '@/core/contracts';
import { T1_STOCK, T2_STOCK } from '@/economy/items';
import { CombatKey } from '@/core/services';
import type { Command } from '@/gameplay';
import type { MatchSetup } from '@/gameplay/setup';
import { runtimeOf } from '@/gameplay/units';
import { abrePartida } from './motor';

const overlay = JSON.parse(readFileSync(process.argv[2]!, 'utf8')) as never;
const fallos: string[] = [];
const exige = (si: boolean, que: string): void => void (si || fallos.push(que));

const duelo: MatchSetup = {
  seed: 7,
  mode: '1v1',
  players: [0, 1].map((slot) => ({ slot, team: slot as 0 | 1, heroKey: 'talon', name: `J${slot}` })),
  localSlot: 0,
  online: true,
};

const hecho: Record<string, string[]> = {};
for (const enLinea of [false, true]) {
  const modo = enLinea ? 'en linea' : 'solo';
  const p = await abrePartida('talon', 7, overlay, undefined, enLinea ? duelo : undefined);
  const yo = p.g.match.heroOfSlot(0) as HeroState;
  const manda = (cmd: Command): void => {
    p.g.commands.book(p.g.commands.nextTick, [{ slot: 0, cmd }]);
    p.engine.stepHeadless(2);
  };
  const oferta = p.g.draft.offerFor(yo.id);
  if (oferta) manda({ kind: 'draftPick', cardId: oferta.cards[0]! });
  p.engine.stepHeadless(60);
  yo.gold = 5000;
  yo.influence = 5000;
  p.engine.ctx.services.get(CombatKey).killUnit(yo.id, null);
  p.engine.stepHeadless(2);
  exige(!yo.alive && p.g.match.reviveCountdown > 0, `${modo}: el heroe no ha caido`);

  hecho[modo] = [];
  for (const item of T2_STOCK) {
    const [oro, inf] = [yo.gold, yo.influence];
    if (item.id === 'sab.summon') {
      const antes = p.engine.ctx.match.units.size;
      manda({ kind: 'summon', pos: { x: yo.pos.x + 6, z: yo.pos.z } });
      const suyos = [...p.engine.ctx.match.units.values()].filter((u) => runtimeOf(u.id)?.allied && u.team === yo.team);
      exige(suyos.length === 10, `${modo}: convoca ${suyos.length} (habia ${antes} unidades)`);
      // Y le hacen caso aunque el no este.
      manda({ kind: 'herd', ids: suyos.map((u) => u.id), order: 'move', pos: { x: 0, z: 0 } });
      exige(suyos.every((u) => runtimeOf(u.id)?.orderPos !== undefined), `${modo}: los convocados no obedecen`);
    } else {
      manda({ kind: 'buy', itemId: item.id });
    }
    const pagado = yo.gold !== oro || yo.influence !== inf;
    // En solitario no hay a quien sabotear: se niega y no cobra, igual que en pie.
    const debe = enLinea || !item.id.startsWith('sab.') || item.id === 'sab.summon';
    exige(pagado === debe, `${modo}: ${item.id} ${pagado ? 'se cobra' : 'no se compra'}`);
    if (pagado) hecho[modo]!.push(item.id);
  }
  // Lo del heroe sigue pidiendo estar en pie y al lado del mostrador.
  const oro = yo.gold;
  manda({ kind: 'buy', itemId: T1_STOCK[0]!.id });
  exige(yo.gold === oro && yo.items.length === 0, `${modo}: compra pertrechos estando caido`);
  // Ni poderes ni habilidades: se niegan, no cobran y no quedan en espera.
  yo.mana = yo.stats.maxMana;
  for (const id of ['stopTime', 'trueSight'] as const) manda({ kind: 'invoke', id });
  for (let index = 0; index < 4; index++) {
    manda({ kind: 'cast', index, target: { kind: 'self' } });
    manda({ kind: 'cast', index, target: { kind: 'point', pos: { x: yo.pos.x + 2, z: yo.pos.z } } });
  }
  const usados = (): string[] => [
    ...p.g.invocations.status(yo.id).filter((i) => i.activeLeft > 0 || i.cooldownLeft > 0).map((i) => i.id),
    ...p.g.abilities.abilitiesFor(yo.defId).filter((a) => p.g.abilities.cooldownLeft(yo.id, a.id) > 0).map((a) => a.id),
  ];
  exige(yo.gold === oro && usados().length === 0, `${modo}: caído usa ${usados().join(', ')}`);
  exige(!yo.alive && yo.health <= 0, `${modo}: comprar le ha devuelto vida`);

  for (let i = 0; i < 30 * 15 && !yo.alive; i++) p.engine.stepHeadless(1);
  exige(yo.alive, `${modo}: no vuelve`);
  exige(usados().length === 0, `${modo}: al volver se dispara ${usados().join(', ')}`);
  // Y en pie sí funcionan: sin esto, lo de arriba podría pasar por no medir nada.
  manda({ kind: 'invoke', id: 'stopTime' });
  exige(usados().includes('stopTime'), `${modo}: Parar el tiempo no funciona ni en pie`);
}

console.log(JSON.stringify({ fallos, hecho }));
