/**
 * Equipo contra equipo: que un héroe pueda pegar a los héroes del otro lado, y
 * nunca a los suyos.
 *
 * Una partida de 2 contra 2 de verdad. Se ponen frente a frente un atacante, su
 * compañero y un rival, y se lanza todo lo que tiene cada héroe, desde los dos
 * equipos. Lo que cuenta es el daño que avisa el combate, con quién lo hace y
 * con qué.
 *
 * Lo corre `tests/duelo.test.js`.
 */

import { readFileSync } from 'node:fs';
import type { HeroState } from '@/core/contracts';
import type { Command } from '@/gameplay';
import { ELEMENT_CARD } from '@/gameplay/draft';
import type { MatchSetup } from '@/gameplay/setup';
import { abrePartida, type Partida } from './motor';

const overlay = JSON.parse(readFileSync(process.argv[2]!, 'utf8')) as never;
const HEROES = ['bulwark', 'oracle', 'talon', 'vesper'];
/** Las que no hacen daño a nadie: un grito, un muro, un paso y un escudo. */
const SIN_DANO = new Set(['bulwark.w', 'bulwark.e', 'talon.e', 'vesper.e']);

const fallos: string[] = [];
const exige = (si: boolean, que: string): void => void (si || fallos.push(que));

/** Cuatro jugadores: el 0 y el 1 en un equipo, el 2 y el 3 en el otro. */
const sala = (claves: string[]): MatchSetup => ({
  seed: 7,
  mode: '2v2',
  players: claves.map((heroKey, slot) => ({ slot, team: (slot < 2 ? 0 : 1) as 0 | 1, heroKey, name: `J${slot}` })),
  localSlot: 0,
  online: true,
});

interface Golpe { de: number | null; a: number; con: string | null; cuanto: number }

interface Mesa { p: Partida; heroes: HeroState[]; golpes: Golpe[]; curas: Golpe[] }

async function monta(claves: string[]): Promise<Mesa> {
  const p = await abrePartida(claves[0]!, 7, overlay, undefined, sala(claves));
  const heroes = [0, 1, 2, 3].map((s) => p.g.match.heroOfSlot(s) as HeroState);
  const golpes: Golpe[] = [];
  const curas: Golpe[] = [];
  p.engine.ctx.bus.on('unit:damage', (e) => void golpes.push({ de: e.sourceId, a: e.targetId, con: e.abilityId, cuanto: e.amount }));
  p.engine.ctx.bus.on('unit:heal', (e) => void curas.push({ de: e.sourceId, a: e.targetId, con: null, cuanto: e.amount }));
  p.engine.stepHeadless(30);
  return { p, heroes, golpes, curas };
}

const orden = (p: Partida, slot: number, cmd: Command): void => p.g.commands.book(p.g.commands.nextTick, [{ slot, cmd }]);

const pon = (h: HeroState, x: number, z: number): void => {
  h.pos.x = x;
  h.pos.z = z;
  h.vel.x = 0;
  h.vel.z = 0;
};

/** Un llano sin cuestas en el centro del mapa, donde caben los cuatro. */
function llano(p: Partida): { x: number; z: number } {
  const t = p.terrain;
  for (let r = 0; r < 80; r += 2) {
    for (const [x, z] of [[0, r], [0, -r], [-r, 0], [r, 0], [-r, r], [r, r], [-r, -r], [r, -r]] as const) {
      let bueno = true;
      const h = t.heightAt(x, z);
      for (let dx = -14; dx <= 14 && bueno; dx += 2) {
        for (let dz = -6; dz <= 6 && bueno; dz += 2) {
          bueno = t.isWalkable(x + dx, z + dz) && Math.abs(t.heightAt(x + dx, z + dz) - h) < 0.6 && t.blockerTop(x + dx, z + dz) <= h;
        }
      }
      if (bueno) return { x, z };
    }
  }
  throw new Error('no hay un llano');
}

const tabla: Record<string, Record<string, number>> = {};
const medido = (quien: string, con: string, cuanto: number): void => {
  (tabla[quien] ??= {})[con] = Math.round(cuanto);
};

for (const clave of HEROES) {
  for (const equipo of [0, 1]) {
    // El que pega, su compañero, y enfrente dos rivales: uno al lado y otro lejos.
    const claves = equipo === 0 ? [clave, 'oracle', 'talon', 'oracle'] : ['talon', 'oracle', clave, 'oracle'];
    const { p, heroes, golpes, curas } = await monta(claves);
    const slot = equipo === 0 ? 0 : 2;
    const [yo, amigo] = [heroes[slot]!, heroes[slot + 1]!];
    const [rival, lejos] = equipo === 0 ? [heroes[2]!, heroes[3]!] : [heroes[0]!, heroes[1]!];
    const sitio = llano(p);
    const quien = `${clave} (equipo ${equipo === 0 ? 'A' : 'B'})`;
    const cerca = yo.stats.attackRange > 5 ? 6 : 2.4;

    /** Todos en su sitio y sin que nadie se muera, `tics` tics. */
    const corre = (tics: number, junto = cerca): void => {
      for (let i = 0; i < tics; i++) {
        pon(yo, sitio.x, sitio.z);
        pon(rival, sitio.x + junto, sitio.z);
        pon(amigo, sitio.x + junto, sitio.z + 1.4);
        pon(lejos, sitio.x + (equipo === 0 ? 60 : -60), sitio.z);
        for (const h of heroes) {
          // Heridos, para que se vea a quién cura Vesper y a quién no.
          h.health = h.stats.maxHealth * 0.8;
          h.mana = h.stats.maxMana;
        }
        p.engine.stepHeadless(1);
      }
    };
    const dano = (con: string | null): number =>
      golpes.filter((g) => g.de === yo.id && g.a === rival.id && g.con === con).reduce((s, g) => s + g.cuanto, 0);

    // El golpe normal, con la orden de atacar que manda el ratón.
    corre(2, 40);
    golpes.length = 0;
    orden(p, slot, { kind: 'attack', targetId: rival.id });
    corre(90);
    medido(quien, 'golpe', dano(null));
    exige(dano(null) > 0, `${quien}: el golpe normal no hace daño a un héroe rival`);

    // Fuera de alcance no llega.
    orden(p, slot, { kind: 'stop' });
    corre(45, 40);
    golpes.length = 0;
    corre(60, 40);
    exige(golpes.every((g) => g.de !== yo.id), `${quien}: pega a cuarenta metros`);

    const suyas = p.g.abilities.abilitiesFor(yo.defId);
    for (let index = 0; index < suyas.length; index++) {
      const a = suyas[index]!;
      orden(p, slot, { kind: 'stop' });
      corre(45, 40);
      golpes.length = 0;
      curas.length = 0;
      const blanco = a.targets === 'ally' ? amigo : rival;
      orden(p, slot, {
        kind: 'cast',
        index,
        target:
          a.targeting === 'self'
            ? { kind: 'self' }
            : a.targeting === 'unit'
              ? { kind: 'unit', id: blanco.id }
              : { kind: 'point', pos: { x: sitio.x + cerca, z: sitio.z } },
      });
      corre(150);
      medido(quien, a.id, dano(a.id));
      if (SIN_DANO.has(a.id)) exige(dano(a.id) === 0, `${quien}: ${a.id} no debería hacer daño`);
      else exige(dano(a.id) > 0, `${quien}: ${a.id} no hace daño a un héroe rival`);
      exige(golpes.every((g) => g.a !== amigo.id || (g.de !== yo.id && g.de !== amigo.id)), `${quien}: ${a.id} daña a su compañero`);
      exige(curas.every((c) => c.de !== yo.id || c.a !== rival.id), `${quien}: ${a.id} cura al rival`);
    }

    // Ni aunque se lo ordenen pega al suyo.
    orden(p, slot, { kind: 'stop' });
    corre(45, 40);
    golpes.length = 0;
    orden(p, slot, { kind: 'attack', targetId: amigo.id });
    corre(60);
    exige(golpes.every((g) => g.de !== yo.id || g.a !== amigo.id), `${quien}: ataca a su compañero si se lo ordenan`);
  }
}

// De una base a la otra andando, sin colocar a nadie: hay camino y se pelea.
let llega = -1;
{
  const { p, heroes, golpes } = await monta(['talon', 'oracle', 'bulwark', 'oracle']);
  const [yo, rival] = [heroes[0]!, heroes[2]!];
  const salida = Math.hypot(yo.pos.x - rival.pos.x, yo.pos.z - rival.pos.z);
  orden(p, 0, { kind: 'attack', targetId: rival.id });
  for (let s = 0; s < 55 && llega < 0; s++) {
    p.engine.stepHeadless(30);
    if (golpes.some((g) => g.de === yo.id && g.a === rival.id)) llega = s + 1;
  }
  exige(llega > 0, `andando desde su base (${Math.round(salida)} m) no llega a pegar al rival`);
}

// Morir a manos de un rival, con el hielo puesto, y volver entero a la base.
let vuelve = -1;
{
  const { p, heroes } = await monta(['oracle', 'oracle', 'talon', 'oracle']);
  const [yo, rival] = [heroes[0]!, heroes[2]!];
  const sitio = llano(p);
  const correr = rival.stats.moveSpeed;
  const armadura = rival.stats.armor;
  p.g.draft.leave(yo.id);
  const mazo = p.g.draft['state'].get(yo.id)!;
  for (const carta of [ELEMENT_CARD.hielo, ELEMENT_CARD.veneno, 'veneno.virulencia', 'campanario']) mazo.ranks.set(carta, 3);
  orden(p, 0, { kind: 'attack', targetId: rival.id });
  let helado = false;
  for (let i = 0; i < 600 && rival.alive; i++) {
    pon(yo, sitio.x, sitio.z);
    pon(rival, sitio.x + 6, sitio.z);
    yo.health = yo.stats.maxHealth;
    // Que aguante hasta quedarse clavado, y entonces se le deja caer.
    if (rival.stats.moveSpeed > 0.01 && !helado) rival.health = rival.stats.maxHealth;
    else {
      helado = true;
      rival.health = Math.min(rival.health, 5);
    }
    p.engine.stepHeadless(1);
  }
  exige(helado, 'el hielo no llega a clavar al rival');
  exige(!rival.alive, 'el rival no muere');
  pon(yo, -80, 0);
  for (let i = 0; i < 30 * 25 && vuelve < 0; i++) {
    p.engine.stepHeadless(1);
    if (rival.alive) vuelve = Math.round(i / 30);
  }
  p.engine.stepHeadless(150);
  exige(vuelve > 0, 'el rival no vuelve');
  exige(Math.abs(rival.stats.moveSpeed - correr) < 0.01, `vuelve con ${rival.stats.moveSpeed.toFixed(2)} de velocidad y tenía ${correr.toFixed(2)}`);
  exige(Math.abs(rival.stats.armor - armadura) < 0.01, `vuelve con ${rival.stats.armor.toFixed(1)} de armadura y tenía ${armadura.toFixed(1)}`);
}

console.log(JSON.stringify({ fallos, tabla, llega, vuelve }));
