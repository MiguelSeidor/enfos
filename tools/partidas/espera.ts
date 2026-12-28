/**
 * Nadie deja la partida parada para siempre.
 *
 * Mientras alguien elige carta el mundo espera, y en línea espera el de todos.
 * Aquí se juega con uno que elige y otro que no toca nada: pasado el tiempo hay
 * que seguir. Y se comprueba que jugando solo sigue sin haber prisa.
 *
 * Lo corre `tests/trampas.test.js`.
 */

import { readFileSync } from 'node:fs';
import { DRAFT_SECONDS_ONLINE } from '@/gameplay/draft';
import { duoSetup, soloSetup } from '@/gameplay/setup';
import { SIM_HZ } from '@/core/engine';
import { abrePartida, SUELO, type Partida } from './motor';

const overlay = JSON.parse(readFileSync(process.argv[2]!, 'utf8')) as never;
const fallos: string[] = [];
const comprueba = (cierto: boolean, que: string): void => {
  if (!cierto) fallos.push(que);
};

const corre = (p: Partida, segundos: number): void => {
  const tics = Math.round(segundos * SIM_HZ);
  p.engine.setStepLimit(p.engine.tick + tics);
  p.engine.drainToLimit(tics);
};
const heroe = (p: Partida, slot: number): number => p.g.match.heroOfSlot(slot)!.id;
const reparte = (p: Partida, wave: number): void => p.engine.ctx.bus.emit('wave:imminent', { wave });
const elige = (p: Partida, slot: number): void => {
  const cardId = p.g.draft.offerFor(heroe(p, slot))!.cards[1]!;
  p.g.commands.book(p.g.commands.nextTick, [{ slot, cmd: { kind: 'draftPick', cardId } }]);
};

// ── Cuatro en línea: tres eligen y el cuarto no toca nada ───────────────────
{
  const p = await abrePartida('talon', 7, overlay, SUELO, duoSetup('talon', 7));
  corre(p, 1);
  reparte(p, 2);
  corre(p, 0.5);
  for (const slot of [0, 1, 2]) elige(p, slot);
  corre(p, 1);
  comprueba(p.g.draft.blocking, 'no espera al que falta por elegir');
  const primera = p.g.draft.offerFor(heroe(p, 3))!.cards[0]!;
  corre(p, DRAFT_SECONDS_ONLINE - 4);
  comprueba(p.g.draft.blocking, 'corta antes de tiempo');
  corre(p, 5);
  comprueba(!p.g.draft.blocking, 'sigue esperando pasado el tiempo');
  comprueba(p.g.draft.rankOf(heroe(p, 3), primera) === 1, 'al que no elige no se le da la primera carta');

  // Y al que se va no se le espera ni la siguiente vez.
  p.g.commands.book(p.g.commands.nextTick, [{ slot: 3, cmd: { kind: 'forfeit' } }]);
  corre(p, 1);
  reparte(p, 3);
  corre(p, 0.5);
  comprueba(p.g.draft.offerFor(heroe(p, 3)) === null, 'le reparte cartas a quien se ha ido');
  comprueba(p.g.draft.offerFor(heroe(p, 0)) !== null, 'deja sin cartas a los que siguen');
  for (const slot of [0, 1, 2]) elige(p, slot);
  corre(p, 1);
  comprueba(!p.g.draft.blocking, 'espera a quien se ha ido');
}

// ── Solo: sin prisa ─────────────────────────────────────────────────────────
{
  const p = await abrePartida('talon', 7, overlay, SUELO, soloSetup('talon', 7));
  corre(p, 1);
  reparte(p, 2);
  corre(p, DRAFT_SECONDS_ONLINE * 4);
  comprueba(p.g.draft.blocking, 'jugando solo también mete prisa');
  comprueba(p.g.draft.offerFor(heroe(p, 0))?.until === undefined, 'jugando solo enseña una cuenta atrás');
}

console.log(JSON.stringify({ fallos }));
