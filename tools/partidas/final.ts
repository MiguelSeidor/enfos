/**
 * Cómo acaba una partida, y cada cuánto se puede convocar.
 *
 * Tres reglas del dueño, del 28 de diciembre de 2026, después de ganar una
 * partida con la avenida todavía llena:
 *
 *  - entre una tanda convocada y la siguiente pasa la espera (SUMMON_COOLDOWN);
 *  - en solitario no se gana hasta que no quede ni un monstruo de la 60;
 *  - con rival, si los dos pasan la 60, cada oleada es el doble de dura que la
 *    anterior hasta que uno pierde.
 *
 * Lo corre `tests/final.test.js`.
 */

import { readFileSync } from 'node:fs';
import { Faction } from '@/core/contracts';
import { UnitKey } from '@/core/services';
import { SUMMON_COOLDOWN, SUMMON_COST } from '@/economy/items';
import type { MatchSetup } from '@/gameplay/setup';
import { freezeSite, runtimeOf } from '@/gameplay/units';
import { WAVES_TOTAL } from '@/gameplay/waves';
import { SUELO, abrePartida, type Partida } from './motor';

const overlay = JSON.parse(readFileSync(process.argv[2]!, 'utf8')) as never;
const fallos: string[] = [];
const exige = (ok: boolean, que: string): void => {
  if (!ok) fallos.push(que);
};
const corre = (p: Partida, tics: number): void => {
  p.engine.setStepLimit(p.engine.tick + tics);
  p.engine.drainToLimit(tics);
};
const enemigos = (p: Partida) =>
  [...p.engine.ctx.match.units.values()].filter((u) => u.alive && u.faction === Faction.Hostile);

const duelo: MatchSetup = {
  seed: 77,
  mode: '1v1',
  players: [
    { slot: 0, team: 0, heroKey: 'talon', name: 'Uno' },
    { slot: 1, team: 1, heroKey: 'bulwark', name: 'Dos' },
  ],
  localSlot: 0,
  // En línea hay 45 s para elegir carta: aquí no elige nadie y no puede pararse.
  online: true,
};

// ── 1. La espera al convocar ─────────────────────────────────────────────────
{
  const p = await abrePartida('talon', duelo.seed, overlay, SUELO, duelo);
  corre(p, 5);
  const sab = p.g.sabotage;
  const uno = p.g.match.heroOfSlot(0)!;
  const dos = p.g.match.heroOfSlot(1)!;
  uno.influence = dos.influence = 5000;
  const aqui = { x: -48, z: 0 };
  exige(sab.summon(uno.id, aqui).ok, 'la primera tanda no sale');
  const antes = uno.influence;
  exige(!sab.summon(uno.id, aqui).ok, 'deja convocar dos veces seguidas');
  exige(uno.influence === antes, 'cobra una tanda que no sale');
  exige(sab.summon(dos.id, { x: 48, z: 0 }).ok, 'la espera de uno para también al otro');
  corre(p, SUMMON_COOLDOWN * 30 - 1);
  exige(!sab.summon(uno.id, aqui).ok, 'deja convocar antes de tiempo');
  // Quien se reconecta recibe la partida guardada: la espera va dentro.
  sab.loadState(structuredClone(sab.saveState()));
  exige(!sab.summon(uno.id, aqui).ok, 'al reconectar se olvida la espera');
  corre(p, 1);
  exige(sab.summon(uno.id, aqui).ok, 'pasada la espera sigue sin dejar');
  exige(uno.influence === 5000 - 2 * SUMMON_COST, 'la influencia no cuadra');
}

// ── 2. En solitario no se gana con monstruos en pie ──────────────────────────
{
  const p = await abrePartida('vesper', 20260812, overlay);
  const m = p.engine.ctx.match;
  const unidades = p.engine.ctx.services.get(UnitKey);
  corre(p, 5);
  p.g.waves.startWave(WAVES_TOTAL);
  // Los tres últimos de la cola bastan, y quietos: lo que se mira es si espera.
  const olas = p.g.waves as unknown as { queue: { atTime: number }[] };
  olas.queue = olas.queue.slice(-3);
  for (const s of olas.queue) s.atTime = 0;
  freezeSite(0, p.engine.tick + 30 * 3600);
  corre(p, 30 * 120);
  exige(m.phase === 'wave', `con tres en pie la partida está en «${m.phase}»`);
  exige(m.wave === WAVES_TOTAL, `en solitario sale la oleada ${m.wave}`);
  exige(p.g.waves.leftToWin === 3, `dice que quedan ${p.g.waves.leftToWin}, y son 3`);
  exige(!p.g.waves.canSkip(0), 'ofrece llamar a la siguiente oleada, y no hay');
  const [a, b, c] = enemigos(p);
  unidades.despawn(a!.id);
  unidades.despawn(b!.id);
  corre(p, 30 * 30);
  exige(m.phase === 'wave', 'gana con uno en pie');
  unidades.despawn(c!.id);
  corre(p, 2);
  exige(m.phase === 'victory' && m.winner === 0, `sin ninguno en pie sigue en «${m.phase}»`);
}

// ── 3. Con rival, cada oleada el doble hasta que cae uno ─────────────────────
const prorroga: { oleada: number; vida: number; dano: number }[] = [];
let ganador: number | null = null;
{
  const p = await abrePartida('talon', duelo.seed, overlay, SUELO, duelo);
  const m = p.engine.ctx.match;
  corre(p, 5);
  // Vidas de prestado, para llegar los dos a la prórroga sin que nadie juegue.
  for (const n of m.cores) n.lives = 100_000;
  p.g.waves.startWave(WAVES_TOTAL);
  const visto = new Map<number, (typeof prorroga)[number]>();
  p.engine.ctx.bus.on('unit:spawn', ({ id }) => {
    const u = m.units.get(id);
    const rt = runtimeOf(id);
    if (!u || !rt || u.faction !== Faction.Hostile || u.defId !== 'cleaver' || rt.elite !== 0) return;
    if (visto.has(m.wave)) return;
    visto.set(m.wave, { oleada: m.wave, vida: u.stats.maxHealth, dano: u.stats.attackDamage });
  });
  const hasta = p.engine.tick + 30 * 60 * 40;
  const unidades = p.engine.ctx.services.get(UnitKey);
  while (visto.size < 5 && p.engine.tick < hasta) {
    corre(p, 30);
    // Ya medidos: se quitan, o la prueba se pasa el rato moviendo a miles.
    for (const u of enemigos(p)) unidades.despawn(u.id);
  }
  exige(m.wave >= WAVES_TOTAL + 4, `las oleadas se paran en la ${m.wave}`);
  exige(m.phase !== 'victory' && m.phase !== 'defeat', 'acaba con los dos Núcleos en pie');
  prorroga.push(...[...visto.values()].sort((x, y) => x.oleada - y.oleada));
  for (let i = 1; i < prorroga.length; i++) {
    const [x, y] = [prorroga[i - 1]!, prorroga[i]!];
    for (const k of ['vida', 'dano'] as const) {
      const veces = y[k] / x[k];
      exige(veces >= 1.95 && veces <= 2.3, `de la ${x.oleada} a la ${y.oleada}, ${k} ×${veces.toFixed(2)}`);
    }
  }
  // Y cae uno.
  m.cores.find((n) => n.team === 1)!.lives = 1;
  corre(p, 30 * 120);
  ganador = m.winner;
  exige(m.phase === 'victory' && m.winner === 0, `cae un Núcleo y la partida está en «${m.phase}»`);
}

console.log(JSON.stringify({ fallos, prorroga, ganador }));
