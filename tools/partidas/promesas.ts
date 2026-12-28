/**
 * Lo que una habilidad dice en su texto, tiene que pasar en el campo.
 *
 * Existe porque dos no lo hacían. El Grito de Bulwark «atrae la atención de
 * los enemigos» y los que van directos al Núcleo se olvidaban de él en un
 * tercio de segundo; la Lluvia de Talon «dejaba sin armadura» y quitaba 6 puntos
 * de los más de cien que lleva un bastión tardío. Y los golpes de área no
 * tocaban a los monstruos grandes que se tenían pegados. Lo corre
 * `tests/promesas.test.js`.
 */

import { readFileSync } from 'node:fs';
import { DamageType, type UnitState, type Vec2 } from '@/core/contracts';
import { CombatKey } from '@/core/services';
import { runtimeOf } from '@/gameplay/units';
import { abrePartida, type Partida } from './motor';

const TIC = 30;
const mapa = JSON.parse(readFileSync(process.argv[2]!, 'utf8')) as never;
const dist = (a: Vec2, b: Vec2): number => Math.hypot(a.x - b.x, a.z - b.z);

/** Una partida con el héroe plantado en su puesto, a nivel alto y sin oleadas todavía. */
async function escena(heroe: string): Promise<{ p: Partida; pasa: (s: number, cada?: () => void) => void; suelta: (id: string, pos: Vec2, rango?: number) => UnitState }> {
  const p = await abrePartida(heroe, 3, mapa);
  const modulo = (p.g.modules as unknown as { spawnEnemy?: (...a: unknown[]) => UnitState }[]).find((m) => m.spawnEnemy)!;
  return {
    p,
    pasa: (s, cada) => {
      for (let i = 0; i < s * TIC; i++) {
        p.engine.stepHeadless(1);
        cada?.();
      }
    },
    suelta: (id, pos, rango = 0) => modulo.spawnEnemy!(id, pos, 0, 12, 0, rango),
  };
}

const fallos: string[] = [];
const exige = (bien: boolean, que: string): void => {
  if (!bien) fallos.push(que);
};
/** Iguales salvo un uno por ciento: lo que se redondea en un tic no es una mentira. */
const clava = (a: number, b: number): boolean => Math.abs(a - b) <= Math.abs(b) * 0.01 + 1e-6;

/** Le da una carta por la puerta de siempre: puesta en la mesa y cogida de ella. */
const reparte = (p: Partida, id: string, rango: number): void => {
  const mesa = p.g.draft as unknown as { open(heroe: number, soloReliquias: boolean): void };
  for (let r = 0; r < rango; r++) {
    mesa.open(p.hero.id, false);
    p.g.draft.offerFor(p.hero.id)!.cards[0] = id;
    exige(p.g.draft.pick(p.hero.id, id), `no se puede coger ${id}`);
  }
};

/** Lo mata el héroe, de un golpe y desde donde esté. */
const mata = (p: Partida, u: UnitState): void => {
  p.engine.ctx.services.get(CombatKey).applyDamage({ targetId: u.id, sourceId: p.hero.id, amount: 1e12, type: DamageType.Pure, trueDamage: true });
};

// ── El Grito de anclaje ──────────────────────────────────────────────────────
{
  const { p, pasa, suelta } = await escena('bulwark');
  p.hero.pos.x = -48;
  p.hero.pos.z = 78;
  pasa(0.2);
  const bastion = suelta('bastion', { x: -41, z: 80 });
  const osario = suelta('ossuary', { x: -53, z: 82 });
  pasa(0.7);
  exige(bastion.targetId !== p.hero.id, 'el bastión ya iba a por el héroe antes del grito');
  p.manda({ kind: 'cast', index: 1, target: { kind: 'self' } });
  pasa(0.2);
  let fiel = 0;
  let total = 0;
  pasa(4.5, () => {
    for (const u of [bastion, osario]) {
      if (!u.alive) continue;
      total++;
      if (u.targetId === p.hero.id) fiel++;
    }
  });
  // Se admite un parpadeo: quien pierde de vista al que busca lo suelta un instante.
  exige(total > 0 && fiel > total * 0.95, `bajo el grito, a por el héroe ${fiel} de ${total} tics`);
  exige(dist(bastion.pos, p.hero.pos) < 6, `el bastión se queda a ${dist(bastion.pos, p.hero.pos).toFixed(1)} m`);
  // Y se acaba: no es una correa para siempre.
  p.hero.pos.x = -48;
  p.hero.pos.z = 108;
  pasa(4);
  exige(!runtimeOf(bastion.id)?.taunt, 'el reclamo no caduca');
}

// ── La Lluvia de flechas ─────────────────────────────────────────────────────
{
  const { p, pasa, suelta } = await escena('talon');
  p.hero.pos.x = -48;
  p.hero.pos.z = 74;
  pasa(0.2);
  const bastion = suelta('bastion', { x: -48, z: 86 }, 1);
  const antes = bastion.stats.armor;
  p.hero.mana = p.hero.stats.maxMana;
  p.manda({ kind: 'cast', index: 3, target: { kind: 'point', pos: { x: -48, z: 84 } } });
  let menos = antes;
  pasa(2.5, () => {
    if (bastion.alive) menos = Math.min(menos, bastion.stats.armor);
  });
  exige(antes > 40, `el bastión de prueba lleva ${antes} de armadura`);
  exige(clava(menos, antes * 0.5), `bajo la lluvia le quedan ${menos} de ${antes} de armadura`);
}

// ── El cuerpo de los grandes ─────────────────────────────────────────────────────
//
// Un General mide casi tres metros de radio: a quien le da con la espada le
// tiene que dar también el escudo, aunque su centro caiga fuera del círculo.
{
  const { p, pasa, suelta } = await escena('bulwark');
  p.hero.pos.x = -48;
  p.hero.pos.z = 74;
  pasa(0.2);
  const general = suelta('bastion', { x: -48, z: 81 }, 3);
  const corriente = suelta('spinebolt', { x: -48, z: 68 });
  const tocados = new Set<number>();
  p.engine.ctx.bus.on('unit:damage', (e) => {
    if (e.abilityId === 'bulwark.q') tocados.add(e.targetId);
  });
  const lejos = dist(general.pos, p.hero.pos);
  p.manda({ kind: 'cast', index: 0, target: { kind: 'self' } });
  pasa(0.15);
  exige(lejos > 6, `el General de prueba está a ${lejos.toFixed(1)} m`);
  exige(tocados.has(general.id), 'el Embate no alcanza al General que tiene pegado');
  exige(!tocados.has(corriente.id), 'el Embate alcanza a uno corriente que está a seis metros');
}
{
  const { p, pasa, suelta } = await escena('talon');
  p.hero.pos.x = -48;
  p.hero.pos.z = 70;
  pasa(0.2);
  const general = suelta('bastion', { x: -45, z: 80 }, 3);
  const corriente = suelta('spinebolt', { x: -51, z: 80 });
  const tocados = new Set<number>();
  p.engine.ctx.bus.on('unit:damage', (e) => {
    if (e.abilityId === 'talon.q') tocados.add(e.targetId);
  });
  p.manda({ kind: 'cast', index: 0, target: { kind: 'point', pos: { x: -48, z: 84 } } });
  pasa(0.15);
  exige(tocados.has(general.id), 'la flecha cruza el cuerpo del General sin tocarlo');
  exige(!tocados.has(corriente.id), 'la flecha toca a uno corriente que está a tres metros de la línea');
}

// ── La Flecha perforante y la Trampa de red ──────────────────────────────────
{
  const { p, pasa, suelta } = await escena('talon');
  p.hero.pos.x = -48;
  p.hero.pos.z = 72;
  pasa(0.2);
  const cuerpos: UnitState[] = [];
  const golpes: { amount: number; crit: boolean }[] = [];
  // Dos, uno detrás del otro: al de atrás le llega entera.
  for (const u of [suelta('bastion', { x: -48, z: 78 }, 1), suelta('bastion', { x: -48, z: 83 }, 1)]) {
    p.engine.ctx.bus.on('unit:damage', (e) => {
      if (e.abilityId === 'talon.q' && e.targetId === u.id) golpes.push({ amount: e.amount, crit: e.crit });
    });
    cuerpos.push(u);
  }
  const h = p.hero.stats;
  p.manda({ kind: 'cast', index: 0, target: { kind: 'point', pos: { x: -48, z: 82 } } });
  pasa(0.15);
  // Un golpe y un número por cuerpo: el 3 % va dentro, y ni la armadura lo baja ni el crítico lo sube.
  exige(golpes.length === 2, `la flecha cuenta ${golpes.length} golpes en dos cuerpos`);
  golpes.forEach((g) => {
    const flecha = ((h.attackDamage * 2 + 30) * 100) / (100 + cuerpos[0]!.stats.armor);
    const debe = flecha * (g.crit ? h.critMultiplier : 1) + cuerpos[0]!.stats.maxHealth * 0.03;
    exige(clava(g.amount, debe), `la flecha quita ${g.amount.toFixed(1)} y tenía que quitar ${debe.toFixed(1)}`);
  });
}
{
  const { p, pasa, suelta } = await escena('talon');
  p.hero.pos.x = -48;
  p.hero.pos.z = 74;
  pasa(0.2);
  p.hero.mana = p.hero.stats.maxMana;
  p.manda({ kind: 'cast', index: 1, target: { kind: 'point', pos: { x: -48, z: 85 } } });
  pasa(0.6);
  const pisa = suelta('ossuary', { x: -48, z: 85.4 });
  const borde = suelta('ossuary', { x: -43.6, z: 85.4 });
  const fuera = suelta('ossuary', { x: -48, z: 93 });
  let atado = 0;
  let suelto = 0;
  pasa(4.4, () => {
    const quieto = (u: UnitState): boolean => (runtimeOf(u.id)?.stunnedUntilTick ?? 0) > p.engine.ctx.clock.tick;
    if (quieto(pisa) && quieto(borde)) atado++;
    if (quieto(fuera)) suelto++;
  });
  exige(Math.abs(atado / TIC - 1.5) < 0.1, `la red ata a los dos ${(atado / TIC).toFixed(2)} s`);
  exige(suelto === 0, 'la red ata a uno que está a ocho metros');
}

// ── El Muro de contención ────────────────────────────────────────────────────
{
  const { p, pasa } = await escena('bulwark');
  const antes = p.hero.stats.armor;
  p.manda({ kind: 'cast', index: 2, target: { kind: 'self' } });
  pasa(0.2);
  exige(clava(p.hero.stats.armor, antes * 1.4 + 28), `con el Muro lleva ${p.hero.stats.armor} de armadura, y antes ${antes}`);
}

// ── Luto y la Cosecha ────────────────────────────────────────────────────────
//
// Las dos decían «un enemigo» y contaban sólo a los que caían cerca del héroe.
// Y lo que revienta es el muerto: un esqueleto no puede partir a un gigante.
{
  const { p, pasa, suelta } = await escena('talon');
  p.hero.pos.x = -48;
  p.hero.pos.z = 68;
  reparte(p, 'luto', 3);
  pasa(0.2);
  const muerto = suelta('cleaver', { x: -48, z: 86 });
  const vecino = suelta('bastion', { x: -45, z: 86 }, 1);
  const lejano = suelta('bastion', { x: -40, z: 86 }, 1);
  let recibe = 0;
  let nada = 0;
  p.engine.ctx.bus.on('unit:damage', (e) => {
    if (e.abilityId !== 'draft.luto') return;
    if (e.targetId === vecino.id) recibe += e.amount;
    if (e.targetId === lejano.id) nada += e.amount;
  });
  const lejos = dist(muerto.pos, p.hero.pos);
  const debe = muerto.stats.maxHealth * 0.15 * (1 - vecino.stats.magicResist);
  mata(p, muerto);
  pasa(0.3);
  exige(lejos > 12, `el muerto de prueba está a ${lejos.toFixed(1)} m`);
  exige(clava(recibe, debe), `Luto le quita ${recibe.toFixed(1)} al vecino y tenía que quitarle ${debe.toFixed(1)}`);
  exige(nada === 0, 'Luto alcanza a uno que está a ocho metros');
}
{
  const { p, pasa, suelta } = await escena('talon');
  p.hero.pos.x = -48;
  p.hero.pos.z = 68;
  reparte(p, 'cosecha', 3);
  pasa(0.2);
  mata(p, suelta('cleaver', { x: -48, z: 86 }));
  pasa(0.3);
  const cosecha = p.hero.modifiers.filter((m) => m.sourceId === 'draft.cosecha' && m.stat === 'attackDamage');
  exige(cosecha.length === 1 && clava(cosecha[0]!.value, 0.02), `la Cosecha da ${cosecha.map((m) => m.value).join(' ') || 'nada'}`);
}

// ── El Campanario y el Rescoldo vital ────────────────────────────────────────
{
  const { p, pasa, suelta } = await escena('bulwark');
  p.hero.pos.x = -48;
  p.hero.pos.z = 74;
  reparte(p, 'campanario', 3);
  pasa(0.2);
  const bastion = suelta('bastion', { x: -44, z: 77 }, 1);
  const antes = bastion.stats.armor;
  let menos = antes;
  pasa(10, () => {
    bastion.pos.x = -44;
    bastion.pos.z = 77;
    bastion.health = bastion.stats.maxHealth;
    menos = Math.min(menos, bastion.stats.armor);
  });
  exige(menos <= antes * 0.11, `tras la campana le quedan ${menos} de ${antes} de armadura`);
}
{
  const { p, pasa } = await escena('talon');
  p.hero.pos.x = -48;
  p.hero.pos.z = 78;
  reparte(p, 'rescoldoVital', 4);
  pasa(0.2);
  p.hero.health = p.hero.stats.maxHealth * 0.4;
  const antes = p.hero.health;
  pasa(5);
  const debe = 5 * (p.hero.stats.maxHealth * 0.012 + p.hero.stats.healthRegen);
  exige(clava(p.hero.health - antes, debe), `el Rescoldo cura ${(p.hero.health - antes).toFixed(1)} en 5 s y tenía que curar ${debe.toFixed(1)}`);
}

// ── El Cepo ──────────────────────────────────────────────────────────────────
//
// Un tanto por ciento es un tanto por ciento: lo nota igual el tanque que el
// esqueleto, y se cobra una vez por congelación, no una por golpe.
{
  const { p, pasa, suelta } = await escena('talon');
  p.hero.pos.x = -48;
  p.hero.pos.z = 60;
  reparte(p, 'escarcha', 3);
  reparte(p, 'hielo.cepo', 3);
  pasa(0.2);
  const bastion = suelta('bastion', { x: -48, z: 86 }, 1);
  const quita: number[] = [];
  p.engine.ctx.bus.on('unit:damage', (e) => {
    if (e.abilityId === 'draft.hielo.cepo') quita.push(e.amount);
  });
  const mesa = p.g.draft as unknown as { addCharge(h: unknown, id: number, e: string, fuerza: number, n: number): void };
  let quieto = 0;
  for (let i = 0; i < 3; i++) mesa.addCharge(p.hero, bastion.id, 'hielo', 0.12, 4);
  pasa(1.6, () => {
    if ((runtimeOf(bastion.id)?.frozenUntil ?? 0) > p.engine.ctx.clock.tick) quieto++;
  });
  exige(quita.length === 1, `el Cepo cobra ${quita.length} veces por una congelación`);
  exige(clava(quita[0] ?? 0, bastion.stats.maxHealth * 0.04), `el Cepo quita ${quita[0]?.toFixed(1)} de ${bastion.stats.maxHealth}`);
  exige(Math.abs(quieto / TIC - 1.5) < 0.1, `el Cepo lo tiene quieto ${(quieto / TIC).toFixed(2)} s`);
}

// ── El Ojo del vado y el oro del tramo final ─────────────────────────────────────
//
// Un monstruo paga pocas monedas: su tanto por ciento tiene que salir sumando
// muchos, no redondeando en cada uno.
for (const [rango, tanto] of [[1, 0.05], [2, 0.1], [3, 0.15]] as const) {
  const { p, pasa, suelta } = await escena('talon');
  reparte(p, 'ojoVado', rango);
  let paga = 0;
  let suma = 0;
  p.engine.ctx.bus.on('economy:gold', (e) => {
    if (e.reason === 'bounty') paga += e.delta;
    if (e.reason === 'draft.ojoVado') suma += e.delta;
  });
  for (const [oleada, oro] of [[49, 6], [50, 3]] as const) {
    p.engine.ctx.match.wave = oleada;
    const antes = paga;
    for (let i = 0; i < 30; i++) mata(p, suelta('cleaver', { x: -48, z: 86 }));
    pasa(0.1);
    exige(paga - antes === oro * 30, `treinta bajas de la oleada ${oleada} pagan ${paga - antes} y no ${oro * 30}`);
  }
  exige(Math.abs(suma - paga * tanto) <= 1, `el Ojo del vado a rango ${rango} paga ${suma} de ${paga}`);
}

console.log(JSON.stringify({ fallos }));
