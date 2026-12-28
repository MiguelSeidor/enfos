/**
 * Un jugador que juega como una persona, no como una torreta.
 *
 * Ve lo que se ve en pantalla, tarda en reaccionar, apunta con error, se
 * despista, da una sola orden cada vez y sólo toca el juego por donde lo toca
 * una persona: encargando órdenes. Nunca escribe una posición, una vida ni una
 * bolsa.
 *
 * Lo que hace, por orden de urgencia:
 *
 *  1. si se muere, bebe, se cura con sus habilidades o se retira a la fuente;
 *  2. si se le cuela alguien, va a por él;
 *  3. si está peleando, usa sus habilidades donde haya gente y se mueve: el
 *     que tira de lejos retrocede disparando, el que pega de cerca aguanta y
 *     se aparta cuando le aprietan;
 *  4. si hay un hueco, va a comprar y a curarse, y vuelve; si no lo hay y le
 *     hace falta, invoca monstruos aliados o para el tiempo para fabricarlo.
 *     «Usar las invocaciones cuando ves que no llegas» es del dueño.
 *
 * Talon viaja con su Paso del viento, también por encima de los muros.
 */

import type { HeroState, UnitState, Vec2 } from '@/core/contracts';
import { abilityRadius, abilityRange, ABILITIES, type AbilityDef } from '@/gameplay/abilities';
import type { AbilityTarget, AttributeId, Command } from '@/gameplay';
import { ENEMIES } from '@/gameplay/defs';
import { hasLineOfSight } from '@/gameplay/sight';
import { runtimeOf, isFrozen, siteFrozenUntil } from '@/gameplay/units';
import { findItem, SUMMON_COST } from '@/economy/items';
import { armorMitigation } from '@/core/mathx';
import { createRng, hashString, type Rng } from '@/core/rng';
import { MAX_CLIMB } from '@/world/layout';
import { solidHit } from '@/world/field';
import { Distancias, Rejilla } from './distancias';
import type { Partida } from './motor';
import { COMPRAS, nota, type Compras, type HeroKey, type Plan } from './planes';

/** Lo que distingue a una persona de otra delante del teclado. */
export interface Mano {
  nombre: string;
  /** Tics entre una decisión y la siguiente. A 30 por segundo. */
  cada: number;
  /** Tics desde que decide hasta que la orden llega: ver, pensar y pulsar. */
  reaccion: [number, number];
  /** Metros de error al apuntar. */
  pulso: number;
  /** Probabilidad de no estar mirando. */
  despiste: number;
  /** Bebe por debajo de esta vida. */
  bebe: number;
  /** Se retira por debajo de esta. */
  huye: number;
  /** Con qué frecuencia se aparta de quien se le echa encima. */
  esquiva: number;
  /** Tics entre dos miradas al minimapa. */
  mapa: number;
  /**
   * Metros que se aleja del puesto con tanques en camino. 0: ni los espera. Lo
   * aprende todo el que pierde una partida en la 50; quien empieza, no.
   */
  guarda: number;
  /**
   * Tics que se le van en conjurar. Son tres gestos y no uno: abrir la tienda con
   * la S, pinchar la carta y pinchar el suelo. Mientras tanto no hace otra cosa.
   */
  conjura: number;
  /** Segundos entre dos tandas aunque se le vengan encima: también hay que pelear. */
  respira: number;
}

export const MANOS: Record<string, Mano> = {
  novata: { nombre: 'novata', cada: 18, reaccion: [10, 18], pulso: 1.8, despiste: 0.2, bebe: 0.3, huye: 0.15, esquiva: 0.4, mapa: 120, guarda: 0, conjura: 75, respira: 8 },
  normal: { nombre: 'normal', cada: 10, reaccion: [6, 11], pulso: 0.8, despiste: 0.08, bebe: 0.45, huye: 0.28, esquiva: 0.8, mapa: 45, guarda: 10, conjura: 50, respira: 5 },
  experta: { nombre: 'experta', cada: 6, reaccion: [4, 7], pulso: 0.35, despiste: 0.02, bebe: 0.55, huye: 0.35, esquiva: 1, mapa: 20, guarda: 10, conjura: 30, respira: 3 },
};

const TIC = 30;
/**
 * Desde esta oleada se espera en la puerta y no más arriba. En la 50 empiezan a
 * entrar tanques por los dos lados a la vez, y sólo allí caben todos en un golpe.
 */
const CIERRA = 46;
/** Hasta dónde se ve alrededor del héroe, en metros: media pantalla. */
const VISTA = 28;
const PUERTA_TIENDA: Vec2 = { x: -36, z: 30 };
const TIENDA: Vec2 = { x: -36, z: 34.5 };
const FUENTE: Vec2 = { x: -48, z: 32 };
const NUCLEO: Vec2 = { x: -48, z: 44 };
/** Del cruce de arriba al Núcleo, por cualquiera de las dos avenidas. */
const RESTA_CRUCE = 238;
/** El pasillo por el que pasa todo antes del Núcleo, y las paradas a lo largo de él. */
export const PUESTOS: Record<string, Vec2> = {
  bajada: { x: -48, z: 74 },
  puerta: { x: -48, z: 60 },
  tronco: { x: -48, z: -29 },
};

/** Los metros que sale cada uno a recibir al que viene andando. */
const CORREA: Record<HeroKey, number> = { bulwark: 12, vesper: 12, oracle: 20, talon: 34 };

/** Para probar otras maneras de jugar sin tocar el jugador. */
export interface Ajustes {
  /** Hasta dónde se mete en el montón quien pega de cerca. */
  metido?: number;
  /** Y hasta dónde sale a por los que pelean con sus criaturas. */
  parado?: number;
  correa?: number;
  /** Lo que se aleja del puesto, en metros, mientras vienen tanques. */
  guarda?: number;
  /** A qué altura del pasillo recula cuando vienen varios juntos. 0: no recula. */
  cuello?: number;
}

const Q = 0;
const W = 1;
const E = 2;
const R = 3;

interface Bicho {
  u: UnitState;
  /** Metros hasta el héroe. */
  d: number;
  /** Metros de camino que le quedan hasta el Núcleo. */
  resta: number;
  /** A qué distancia de centro a centro empieza a pegar. */
  alcance: number;
  cuerpo: boolean;
  dps: number;
  peso: number;
  quieto: boolean;
}

type Modo = 'puesto' | 'compra' | 'fuente';

export interface Cuenta {
  /** `rango`, `vida` (parte que le quedaba) y `edad` (segundos andando) del que se cuela. */
  fugas: { oleada: number; modo: string; vivo: boolean; bicho: string; lejos: number; rango?: number; vida?: number; edad?: number }[];
  muertes: { oleada: number }[];
  dano: Record<string, number>;
  curado: number;
  recibido: number;
  oro: number;
  pociones: number;
  invocaciones: number;
  conjurosPorOleada: number[];
  tiempos: number;
  viajes: number;
  segundosFuera: number;
  ordenes: number;
  vidasPorOleada: number[];
  oroPorOleada: number[];
  nivelPorOleada: number[];
  vidaMinima: number[];
  cartas: string[];
  traza: string[];
  /** Por oleada: golpes de arma dados, los que habría dado sin parar, y gente con vida en la línea. */
  golpes: number[];
  posibles: number[];
  cola: number[];
  /** Por oleada, en qué se le va el tiempo al arma. */
  reparto: Record<string, number>[];
  /** Por oleada, segundos con gente en la linea y cuantos de ellos se ha pasado aturdido. */
  aturdido: number[][];
  /** Por oleada, cuánto rato ha estado y cuánto de él en el cruce de arriba. */
  cruce: number[][];
}

const dist = (a: Vec2, b: Vec2): number => Math.hypot(a.x - b.x, a.z - b.z);
const acota = (v: number, a: number, b: number): number => (v < a ? a : v > b ? b : v);

export class Jugador {
  readonly cuenta: Cuenta = {
    fugas: [], muertes: [], dano: {}, curado: 0, recibido: 0, oro: 0, pociones: 0, invocaciones: 0, conjurosPorOleada: [], tiempos: 0,
    viajes: 0, segundosFuera: 0, ordenes: 0, vidasPorOleada: [], oroPorOleada: [], nivelPorOleada: [],
    vidaMinima: [], cartas: [], traza: [], golpes: [], posibles: [], cola: [], reparto: [], aturdido: [], cruce: [],
  };
  /** Oleadas de las que se guarda qué pasa cada segundo. Para depurar. */
  traza: [number, number] | null = null;
  private trazaEn = 0;
  private bajas = 0;
  private ultima: Command | null = null;
  private fijo: number | null = null;
  private fijoEn = 0;
  private golpeEn = 0;

  private readonly rng: Rng;
  private readonly h: HeroState;
  private readonly clave: HeroKey;
  private readonly kit: AbilityDef[];
  private readonly compras: Compras;
  private readonly rejilla: Rejilla;
  private readonly mapas = new Map<string, Distancias>();
  private readonly sumas = new Map<Vec2[], number[]>();
  private readonly lejos: boolean;
  /** Dónde se planta cuando nada le obliga a moverse de ahí. */
  private puesto: Vec2;
  /** Aguanta en el cruce de arriba mientras puede. */
  private readonly subeAlCruce: boolean;
  private readonly cierra: boolean;
  private arriba = false;

  private piensaEn = 0;
  private miraMapaEn = 0;
  private modo: Modo = 'puesto';
  /** Hostiles de toda la línea, según la última mirada al minimapa. */
  private linea: Bicho[] = [];
  private recibidoHace = 0;
  private golpesDesde = 0;
  private dpsSufrido = 0;
  private mejoras = 0;
  private equipoHecho = 0;
  private libroPedido: string | null = null;
  /** De dónde sale su daño últimamente: el arma, las habilidades y las cartas. */
  private readonly sale = { arma: 0, habilidad: 0, carta: 0 };
  private invocadoEn = -9999;
  private tiempoEn = -99999;
  private compraEn = 0;
  private ultimoHueco: Vec2 | null = null;
  private destino: Vec2 | null = null;
  private sinComprarDesde = 0;
  private muertesSeguidas = 0;
  private minimaOleada = 1;
  /** Cómo anda de maná peleando, de 0 a 1. Lo que uno nota cuando va siempre seco. */
  private manaMedia = 1;
  /** Y de vida. */
  private vidaMedia = 1;

  constructor(
    private readonly p: Partida,
    private readonly plan: Plan,
    private readonly mano: Mano,
    semilla: number,
    puesto: keyof typeof PUESTOS | string = 'bajada',
    private readonly ajustes: Ajustes = {},
  ) {
    this.h = p.hero;
    this.clave = p.hero.defId.replace(/^hero\./, '') as HeroKey;
    this.kit = ABILITIES[p.hero.defId] ?? ABILITIES[this.clave]!;
    this.compras = COMPRAS[this.clave];
    this.rng = createRng(hashString(`persona:${semilla}:${this.clave}:${plan.id}:${mano.nombre}`));
    this.rejilla = new Rejilla(p.terrain, 0.7);
    this.lejos = p.hero.stats.attackRange > 5;
    this.subeAlCruce = puesto === 'tronco';
    this.cierra = puesto === 'mixto' && mano.guarda > 0;
    this.puesto = this.subeAlCruce ? PUESTOS.bajada! : (PUESTOS[puesto] ?? PUESTOS.bajada!);
    this.escucha();
  }

  private get ctx() {
    return this.p.engine.ctx;
  }
  private get tic(): number {
    return this.p.engine.tick;
  }
  private get oleada(): number {
    return this.ctx.match.wave;
  }

  // ── Lo que se apunta para el informe ───────────────────────────────────────

  private escucha(): void {
    const bus = this.ctx.bus;
    const c = this.cuenta;
    bus.on('unit:damage', (e) => {
      if (e.targetId === this.h.id) {
        c.recibido += e.amount;
        this.recibidoHace += e.amount;
        this.minimaOleada = Math.min(this.minimaOleada, this.h.health / this.h.stats.maxHealth);
      } else if (e.sourceId === this.h.id) {
        const k = e.abilityId ?? 'ataque';
        c.dano[k] = (c.dano[k] ?? 0) + e.amount;
        this.sale[k === 'ataque' ? 'arma' : k.startsWith('draft.') ? 'carta' : 'habilidad'] += e.amount;
        if (k === 'ataque') {
          c.golpes[this.oleada] = (c.golpes[this.oleada] ?? 0) + 1;
          this.golpeEn = this.tic;
        }
      }
    });
    bus.on('unit:heal', (e) => {
      if (e.targetId === this.h.id) c.curado += e.amount;
    });
    bus.on('hero:abilityCast', (e) => {
      const i = this.kit.findIndex((a) => a.id === e.abilityId);
      if (e.id === this.h.id && i >= 0) this.pedida[i] = 0;
    });
    bus.on('economy:gold', (e) => {
      if (e.heroId === this.h.id && e.delta > 0) c.oro += e.delta;
    });
    bus.on('core:leak', (e) => {
      let quien: { rango: number; vida: number; edad: number } | undefined;
      for (const [id, x] of this.cerca) {
        if (x.bicho !== e.enemyDefId || this.ctx.match.units.has(id)) continue;
        quien = { rango: x.rango, vida: x.vida, edad: x.edad };
        this.cerca.delete(id);
        break;
      }
      c.fugas.push({
        ...quien,
        oleada: this.oleada,
        modo: this.modo,
        vivo: this.h.alive,
        bicho: e.enemyDefId,
        lejos: Math.round(dist(this.h.pos, { x: -48, z: 44 })),
      });
    });
    bus.on('unit:death', (e) => {
      if (e.killerId === this.h.id) this.bajas++;
      if (e.id !== this.h.id) return;
      c.muertes.push({ oleada: this.oleada });
      this.muertesSeguidas++;
      this.modo = 'puesto';
    });
    bus.on('wave:announce', (e) => {
      const m = this.ctx.match;
      c.vidasPorOleada[e.wave] = m.cores[0]!.lives;
      c.oroPorOleada[e.wave] = Math.round(c.oro);
      c.nivelPorOleada[e.wave] = this.h.level;
      c.vidaMinima[e.wave - 1] = this.minimaOleada;
      this.minimaOleada = 1;
      for (const k of ['arma', 'habilidad', 'carta'] as const) this.sale[k] *= 0.6;
      if (e.wave % 6 === 0) this.muertesSeguidas = Math.max(0, this.muertesSeguidas - 1);
    });
  }

  // ── Las manos ──────────────────────────────────────────────────────────────

  private ordena(cmd: Command, inmediata = false): void {
    const [a, b] = this.mano.reaccion;
    this.cuenta.ordenes++;
    this.ultima = cmd;
    // Lanzar o andar deja al héroe sin blanco: después hay que volver a señalarlo.
    if (cmd.kind === 'cast' || cmd.kind === 'move' || cmd.kind === 'attackMove') this.fijo = null;
    this.p.manda(cmd, inmediata ? 1 : this.rng.int(a, b));
  }

  private insiste = { id: -1, vida: 0, desde: 0 };
  private readonly imposibles = new Map<number, number>();

  /** Clic en un monstruo, si no lo tenía ya señalado o si lleva un rato sin pegarle. */
  private ataca(b: Bicho): void {
    // A quien no se le baja la vida ni un poco en cinco segundos, se le deja
    // en paz un rato: está donde no se le alcanza.
    const i = this.insiste;
    if (i.id !== b.u.id || b.u.health < i.vida || b.d > this.h.stats.attackRange + 8) {
      this.insiste = { id: b.u.id, vida: b.u.health, desde: this.tic };
    } else {
      i.vida = b.u.health;
      if (this.tic - i.desde > 5 * TIC) this.imposibles.set(b.u.id, this.tic + 15 * TIC);
    }
    const parado = this.tic - this.golpeEn > 2.5 * TIC && this.tic - this.fijoEn > 2.5 * TIC;
    this.destino = null;
    if (this.fijo === b.u.id && !parado) return;
    this.fijo = b.u.id;
    this.fijoEn = this.tic;
    this.ordena({ kind: 'attack', targetId: b.u.id });
  }

  /** ¿Lo tiene a tiro de verdad? Al que tira de lejos se lo tapa un muro. */
  private aTiro(b: Bicho, alcance: number): boolean {
    if (b.d > alcance + b.u.radius) return false;
    return !this.lejos || hasLineOfSight(this.p.terrain, this.h, b.u);
  }

  private tiembla(pos: Vec2): Vec2 {
    // Dos dados por eje: errores pequeños casi siempre, grandes de vez en cuando.
    const e = (): number => (this.rng.next() + this.rng.next() - 1) * this.mano.pulso * 1.6;
    return { x: pos.x + e(), z: pos.z + e() };
  }

  private anda(pos: Vec2, manera: 'move' | 'attackMove' = 'move'): void {
    this.destino = { x: pos.x, z: pos.z };
    this.ordena({ kind: manera, pos: { x: pos.x, z: pos.z } });
  }

  private lista(i: number, reserva = 0): boolean {
    const a = this.kit[i]!;
    if (this.tic < this.vetada[i]!) return false;
    if (this.h.mana < a.manaCost + reserva || this.p.g.abilities.cooldownLeft(this.h.id, a.id) > 0) return false;
    // La pidió y el juego dijo que no (sin nadie a tiro, un muro en medio):
    // nadie aporrea la misma tecla sin parar; un segundo a otra cosa.
    if (this.pedida[i]! > 0 && this.tic > this.pedida[i]! + this.mano.reaccion[1] + 1) {
      this.pedida[i] = 0;
      this.vetada[i] = this.tic + TIC;
      return false;
    }
    return true;
  }
  /** Tic en que pidió cada habilidad, hasta que sale, y hasta cuándo no la vuelve a intentar. */
  private readonly pedida = [0, 0, 0, 0];
  private readonly vetada = [0, 0, 0, 0];

  private lanza(i: number, target: AbilityTarget): void {
    if (this.pedida[i] === 0) this.pedida[i] = this.tic;
    this.ordena({ kind: 'cast', index: i, target });
  }

  /** ¿Lo ve desde donde está? Lo que se lanza a un cuerpo no atraviesa muros. */
  private loVe(b: Bicho): boolean {
    return hasLineOfSight(this.p.terrain, this.h, b.u);
  }

  // ── Los ojos ───────────────────────────────────────────────────────────────

  /** Lo que le queda por andar a un monstruo. */
  private resta(u: UnitState): number {
    const rt = runtimeOf(u.id);
    const lane = rt?.lane ?? [];
    if (lane.length === 0) return dist(u.pos, { x: -48, z: 44 });
    let sumas = this.sumas.get(lane);
    if (!sumas) {
      sumas = new Array<number>(lane.length).fill(0);
      for (let i = lane.length - 2; i >= 0; i--) sumas[i] = sumas[i + 1]! + dist(lane[i]!, lane[i + 1]!);
      this.sumas.set(lane, sumas);
    }
    const i = Math.min(rt!.laneIndex, lane.length - 1);
    return dist(u.pos, lane[i]!) + sumas[i]!;
  }

  /** Los que están a punto de llegar: el aviso de fuga no dice quién era ni cómo iba. */
  private cerca = new Map<number, { bicho: string; rango: number; vida: number; edad: number }>();

  private mira(): Bicho[] {
    const out: Bicho[] = [];
    this.cerca.clear();
    const h = this.h;
    const mitiga = armorMitigation(h.stats.armor);
    const w = Math.max(1, this.oleada);
    const ref = 190 * (Math.pow(1.051, w) + 0.02 * w) * (1 + Math.min(1.5, (w - 1) / 26)) * (w >= 50 ? 2 : 1);
    for (const u of this.ctx.match.units.values()) {
      if (!u.alive || u.faction !== 2 || (this.imposibles.get(u.id) ?? 0) > this.tic) continue;
      const alcance = u.stats.attackRange + u.radius + h.radius;
      const resta = this.resta(u);
      if (resta < 16) {
        const rt = runtimeOf(u.id);
        this.cerca.set(u.id, {
          bicho: u.defId,
          rango: rt?.elite ?? 0,
          vida: Math.round((100 * u.health) / u.stats.maxHealth) / 100,
          edad: Math.round(rt?.age ?? 0),
        });
      }
      out.push({
        u,
        d: dist(u.pos, h.pos),
        resta,
        alcance,
        cuerpo: u.stats.attackRange < 5,
        dps: u.stats.attackDamage * u.stats.attackSpeed * mitiga * (1 - acota(h.stats.evasion, 0, 1)),
        // Lo que cuesta tumbarlo, en monstruos corrientes de esta oleada: un
        // osario entero vale por tres y un esqueleto por un tercio.
        peso: acota(u.health / ref, 0.25, 9),
        quieto: isFrozen(u.id, this.tic),
      });
    }
    return out;
  }

  private restaPuesto(): number {
    // Desde el puesto hasta el Núcleo, por el camino que hacen ellos.
    return this.arriba ? RESTA_CRUCE : this.puesto.z - NUCLEO.z;
  }

  /**
   * Dónde quiere estar ahora mismo. Siempre entre el Núcleo y el que más se ha
   * acercado a él: si la línea avanza, recula con ella; si no, en su puesto.
   */
  private ancla(): Vec2 {
    if (this.arriba) return this.puesto;
    let min = 1e9;
    for (const b of this.linea) if (b.u.alive && !b.quieto && b.resta < min) min = b.resta;
    const delante = this.lejos ? this.h.stats.attackRange * 0.7 : 1.5;
    const cuello = this.ajustes.cuello ?? 0;
    const fondo = this.tanques >= 3 && cuello > 0 ? Math.min(cuello, this.puesto.z) : this.puesto.z;
    return { x: this.puesto.x, z: NUCLEO.z + acota(min - delante, 11, fondo - NUCLEO.z) };
  }

  /**
   * El cruce de arriba: por ahí pasa todo, y quien los mata según llegan no
   * los tiene repartidos por doscientos metros de camino.
   *
   * Los que se le pasan tardan más de un minuto en llegar al Núcleo, así que
   * no se baja a por el primero que se escapa: se baja cuando, saliendo ahora,
   * llegaría justo a cerrarles la puerta. Y se vuelve a subir en cuanto no
   * quede nadie por debajo, cazando de camino a los rezagados.
   */
  private miraElCruce(): void {
    if (!this.subeAlCruce || this.modo !== 'puesto' || !this.h.alive) return;
    const h = this.h;
    const pasados = this.linea.filter((b) => b.u.alive && b.resta < RESTA_CRUCE - 14);
    if (this.arriba) {
      const baja = this.tiempoDeViaje(h.pos, PUESTOS.bajada!) + 3;
      const urgen = pasados.filter((b) => !b.quieto && (b.resta - 30) / Math.max(0.5, b.u.stats.moveSpeed) < baja);
      if (urgen.length === 0) return;
      // «Invocaría los monstruos cuando veo que no llego, para que no se escapen.»
      const primero = urgen.reduce((m, b) => (b.resta < m.resta ? b : m));
      if (primero.resta > 45 && this.frena(primero.u.pos)) return;
      if (this.tic - this.frenaEn > 9 * TIC) this.planta(false);
      return;
    }
    const v = h.health / h.stats.maxHealth;
    if (pasados.length === 0) {
      if (v > 0.55) this.planta(true);
      return;
    }
    // Abajo limpiando y arriba la puerta abierta: que la guarden los suyos.
    const arriba = this.linea.filter((b) => b.u.alive && !b.quieto && b.resta >= RESTA_CRUCE - 14);
    if (arriba.length >= 3 && this.aliados() < 8 && this.frena({ x: -48, z: -34 })) return;
    // «Si ya estoy en la base tienes la opción de parar el tiempo, y limpiar
    // las líneas hasta subir al cruce también.»
    if (pasados.length >= 6 && v > 0.5) this.paraElTiempo();
  }

  /** Una tanda de criaturas propias delante de alguien que se escapa. */
  private frenaEn = -9999;
  private frena(pos: Vec2): boolean {
    if (this.h.influence < SUMMON_COST || this.descansaLaCarta() || this.tic - this.frenaEn < 8 * TIC) return false;
    this.frenaEn = this.tic;
    this.conjura(pos);
    return true;
  }

  /** Lo que se ve en la carta: cuánto falta para poder convocar otra vez. */
  private descansaLaCarta(): boolean {
    return (this.p.g.sabotage.summonCooldownLeft?.(this.h.id) ?? 0) > 0;
  }

  private conjura(pos: Vec2): void {
    this.invocadoEn = this.tic;
    this.cuenta.invocaciones++;
    this.cuenta.conjurosPorOleada[this.oleada] = (this.cuenta.conjurosPorOleada[this.oleada] ?? 0) + 1;
    this.cuenta.ordenes++;
    this.ultima = { kind: 'summon', pos: this.tiembla(pos) };
    this.p.manda(this.ultima, this.mano.conjura);
    this.piensaEn = this.tic + this.mano.conjura + this.mano.cada;
  }

  private paraElTiempo(): boolean {
    if (this.h.gold < 250 || this.tic - this.tiempoEn <= 301 * TIC) return false;
    // El tramo final se anuncia: quien ya ha jugado se lo guarda para la 50.
    if (this.oleada >= 46 && this.oleada < 50 && !this.linea.some((b) => b.resta < 14 && !b.quieto)) return false;
    this.tiempoEn = this.tic;
    this.cuenta.tiempos++;
    this.ordena({ kind: 'invoke', id: 'stopTime' });
    return true;
  }

  private planta(arriba: boolean): void {
    this.arriba = arriba;
    this.puesto = arriba ? PUESTOS.tronco! : PUESTOS.bajada!;
    this.destino = null;
  }

  /** Quedan cuatro rezagados camino abajo y nadie más: se va a por ellos. */
  private rezagado(): Bicho | null {
    if (!this.subeAlCruce || this.arriba) return null;
    const pasados = this.linea.filter((b) => b.u.alive && b.resta < RESTA_CRUCE - 14);
    if (pasados.length === 0 || pasados.length > 4) return null;
    return pasados.reduce((m, b) => (b.resta < m.resta ? b : m));
  }

  /**
   * El que se está colando y aún se puede parar: el que menos camino tiene por
   * delante de los que ya le han pasado, si da tiempo a cogerlo.
   */
  private urgente(bichos: Bicho[]): Bicho | null {
    const h = this.h;
    const yo = this.largo(h.pos, NUCLEO);
    const limite = this.arriba ? 0 : yo - 1;
    let m: Bicho | null = null;
    let max = -1e9;
    const golpe = Math.max(1, h.stats.attackDamage * h.stats.attackSpeed);
    for (const b of bichos) {
      if (!b.u.alive || b.quieto || b.resta > limite) continue;
      const llego = this.tardo(b);
      const llega = this.leFalta(b);
      if (llego > llega + 0.2) continue;
      // Si cuesta un momento, se le quita de en medio en cuanto pasa. Si hay que
      // ir a buscarlo, al que cae de un golpe se le espera hasta el final y al
      // que aguanta diez segundos de paliza hay que ir ya.
      const tumba = Math.min(10, b.u.health / golpe);
      const barato = b.resta < 40 && llego + tumba < (this.lejos ? 3.5 : 1.2);
      if (!barato && llega - llego - tumba > 2.5) continue;
      // Todos cuestan una vida: primero el que se puede tumbar a tiempo.
      const n = -llega - Math.min(8, b.u.health / golpe) * 0.6 + (this.fijo === b.u.id ? 1.5 : 0);
      if (n > max) {
        max = n;
        m = b;
      }
    }
    return m;
  }

  /** Segundos hasta tenerlo a tiro, por donde se puede andar y sin muros en medio. */
  private tardo(b: Bicho): number {
    const h = this.h;
    const alcance = h.stats.attackRange + h.radius;
    const d = dist(b.u.pos, h.pos);
    if (d <= alcance + b.u.radius && (!this.lejos || hasLineOfSight(this.p.terrain, h, b.u))) return 0;
    const recta = Math.max(0, d - alcance - b.u.radius);
    let metros = recta;
    if (b.resta < 48) {
      // Se le corta el paso más abajo del último tramo, no donde está ahora.
      const z = NUCLEO.z + acota(b.resta - b.u.stats.moveSpeed * 1.5, 12, 40);
      const corte = { x: NUCLEO.x, z: Math.round(z / 4) * 4 };
      metros = Math.max(recta, this.largo(h.pos, corte) - alcance * 0.7);
    }
    return metros / Math.max(1, h.stats.moveSpeed);
  }

  /** Segundos que le quedan a un monstruo para entrar en el Núcleo, a ojo. */
  private leFalta(b: Bicho): number {
    const s = Math.max(0, b.resta - 7) / Math.max(0.5, b.u.stats.moveSpeed);
    // El que se ha parado a pelear con una criatura no llega mientras tanto.
    const enganchado = b.u.targetId !== null && b.u.targetId !== this.h.id && Math.hypot(b.u.vel.x, b.u.vel.z) < 0.4;
    return enganchado ? s + 5 : s;
  }

  /** ¿Hay que salir ya hacia la puerta para que no entre nadie? */
  private llaman(margen: number): boolean {
    const ida = this.tiempoDeViaje(this.h.pos, PUESTOS.puerta!) + margen;
    return this.linea.some((b) => b.u.alive && !b.quieto && this.leFalta(b) < ida);
  }

  /** Segundos hasta que alguien llegue al puesto, tal como lo calcula a ojo. */
  private cuandoLlegan(bichos: Bicho[]): number {
    const rp = this.restaPuesto();
    const congelado = Math.max(0, ((siteFrozenUntil().get(0) ?? 0) - this.tic) / TIC);
    let t = 1e9;
    for (const b of bichos) {
      const s = Math.max(0, b.resta - rp) / Math.max(0.5, b.u.stats.moveSpeed) + (b.quieto ? congelado : 0);
      if (s < t) t = s;
    }
    // Los que aún no han salido tienen toda la línea por delante.
    const cuenta = this.p.g.waves.countdown;
    const salen = (cuenta < 0 ? 0 : cuenta) + congelado + (292 - rp) / 5.8;
    t = Math.min(t, salen);
    return t * this.rng.range(0.85, 1.15);
  }

  /**
   * Los tanques que están a punto de llegar al puesto. No le hacen caso a nadie
   * y entran andando, así que con ellos en camino no se sale a buscar a los
   * demás: por la avenida que se deja sola se cuelan cinco en ocho segundos.
   */
  private vienenTanques(): number {
    if (this.arriba || this.guarda() === 0) return 0;
    const rp = this.restaPuesto();
    return this.linea.filter(
      (b) =>
        b.u.alive &&
        !b.quieto &&
        ENEMIES[b.u.defId]?.behavior === 'siege' &&
        (b.resta - rp) / Math.max(0.5, b.u.stats.moveSpeed) < 12,
    ).length;
  }
  private tanques = 0;
  private guardia = false;
  private volviendo = false;

  private guarda(): number {
    return this.ajustes.guarda ?? this.mano.guarda;
  }

  /** Está lejos de la puerta con los tanques encima: vuelve, y no para a medias. */
  private aLaPuerta(): boolean {
    if (!this.guardia) {
      this.volviendo = false;
      return false;
    }
    const a = this.ancla();
    const d = dist(this.h.pos, a);
    if (d > this.guarda() + 3) this.volviendo = true;
    else if (d < 4) this.volviendo = false;
    if (!this.volviendo) return false;
    if (!this.vaHacia(a)) this.anda(a);
    return true;
  }

  /** Segundos que le quedan al tiempo parado, o 0. */
  private congelado(): number {
    return Math.max(0, ((siteFrozenUntil().get(0) ?? 0) - this.tic) / TIC);
  }

  /**
   * Hasta dónde sale del puesto a por uno. Al que viene andando se le espera:
   * si sale a buscarlo a una avenida, por la otra se cuelan los demás. Al que
   * está enganchado con sus criaturas se le va a pegar, que para eso están. Y
   * con el tiempo parado, hasta donde haga falta.
   */
  private correa(b: Bicho): number {
    if (b.quieto) return this.congelado() > 3 ? 85 : 14;
    if (this.guardia) return this.guarda();
    const v = this.h.health / this.h.stats.maxHealth;
    const parado = Math.hypot(b.u.vel.x, b.u.vel.z) < 0.4;
    if (parado) return v > 0.65 ? (this.ajustes.parado ?? (this.clave === 'talon' ? 36 : 20)) : v > 0.45 ? 24 : 12;
    return this.ajustes.correa ?? CORREA[this.clave];
  }

  /** El más cercano de los que caen dentro de la correa. */
  private masCerca(bichos: Bicho[]): Bicho | null {
    let m: Bicho | null = null;
    let min = 1e9;
    const sitio = this.guardia ? this.ancla() : this.puesto;
    for (const b of bichos) {
      if (!b.u.alive || dist(b.u.pos, sitio) > this.correa(b)) continue;
      if (this.arriba && b.resta < RESTA_CRUCE - 20) continue;
      const d = dist(b.u.pos, this.h.pos);
      if (d < min) {
        min = d;
        m = b;
      }
    }
    return m;
  }

  /** ¿Se puede ir en línea recta de a a b andando? */
  private libre(a: Vec2, b: Vec2): boolean {
    const L = dist(a, b);
    const n = Math.max(1, Math.ceil(L / 0.8));
    let hy = this.p.terrain.heightAt(a.x, a.z);
    for (let i = 1; i <= n; i++) {
      const x = a.x + ((b.x - a.x) * i) / n;
      const z = a.z + ((b.z - a.z) * i) / n;
      if (!this.p.terrain.isWalkable(x, z)) return false;
      if (solidHit(x, z, this.h.radius)) return false;
      const y = this.p.terrain.heightAt(x, z);
      if ((y - hy) / (L / n) > MAX_CLIMB) return false;
      hy = y;
    }
    return true;
  }

  /** Metros andando de `a` a uno de los sitios de siempre: tienda, fuente, puesto. */
  private largo(a: Vec2, b: Vec2): number {
    const d = this.camino(a, b);
    return d === Infinity ? dist(a, b) * 1.6 : d;
  }

  /** Lo mismo, y infinito si desde ahí no se llega andando. */
  private camino(a: Vec2, b: Vec2): number {
    const k = `${Math.round(b.x)},${Math.round(b.z)}`;
    let m = this.mapas.get(k);
    if (!m) {
      m = new Distancias(this.rejilla, b);
      this.mapas.set(k, m);
    }
    return m.desde(a);
  }

  // ── Viajar ─────────────────────────────────────────────────────────────────

  /**
   * Ir a un sitio lejano. Talon mira si un Paso del viento le ahorra camino:
   * hacia delante, o por encima del muro que separa la avenida de la plaza.
   */
  private viaja(dest: Vec2): void {
    if (this.clave === 'talon' && this.lista(E) && dist(this.h.pos, dest) > 9) {
      const def = this.kit[E]!;
      const rango = abilityRange(def, this.h.level) - 0.3;
      const base = this.largo(this.h.pos, dest);
      let mejor: Vec2 | null = null;
      let ahorro = 5;
      for (let k = 0; k < 14; k++) {
        const a = (k / 14) * Math.PI * 2;
        for (let d = rango; d >= 4; d -= 0.5) {
          const s = { x: this.h.pos.x + Math.cos(a) * d, z: this.h.pos.z + Math.sin(a) * d };
          if (!this.p.terrain.isWalkable(s.x, s.z) || solidHit(s.x, s.z, this.h.radius)) continue;
          // Nunca a un sitio del que luego no se pueda salir andando.
          const gana = base - this.camino(s, dest);
          if (gana > ahorro) {
            ahorro = gana;
            mejor = s;
          }
          break;
        }
      }
      if (mejor) {
        this.lanza(E, { kind: 'point', pos: mejor });
        return;
      }
    }
    this.anda(dest);
  }

  private tiempoDeViaje(a: Vec2, b: Vec2): number {
    return this.largo(a, b) / Math.max(1, this.h.stats.moveSpeed);
  }

  // ── La cabeza ──────────────────────────────────────────────────────────────

  /** Se llama antes de cada tic. */
  juega(): void {
    const t = this.tic;
    if (t % 6 === 0) this.miraElArma();
    if (t < this.piensaEn) return;
    this.piensaEn = t + this.mano.cada + this.rng.int(-1, 2);
    const h = this.h;

    // Cuánto le están quitando por segundo, con la memoria corta de quien mira
    // una barra bajar.
    const dt = Math.max(1, t - this.golpesDesde) / TIC;
    this.dpsSufrido = this.dpsSufrido * 0.55 + (this.recibidoHace / dt) * 0.45;
    this.recibidoHace = 0;
    this.golpesDesde = t;
    const w = this.oleada;
    if (this.linea.length > 0) {
      this.cuenta.posibles[w] = (this.cuenta.posibles[w] ?? 0) + dt * h.stats.attackSpeed;
      this.cuenta.cola[w] = Math.max(this.cuenta.cola[w] ?? 0, this.linea.length);
    }

    const oferta = this.p.g.draft.offerFor(h.id);
    if (oferta) {
      this.eligeCarta(oferta.cards);
      return;
    }
    if (!h.alive) {
      this.gastaPunto();
      return;
    }
    if (this.modo !== 'puesto') this.cuenta.segundosFuera += dt;

    if (t >= this.miraMapaEn) {
      this.miraMapaEn = t + this.mano.mapa;
      this.linea = this.mira();
      this.miraElCruce();
      this.tanques = this.vienenTanques();
      this.guardia = this.tanques > 0;
      if (this.cierra && this.oleada >= CIERRA) this.puesto = PUESTOS.puerta!;
    }
    const cerca = this.mira().filter((b) => b.d < VISTA);
    if (this.traza && this.oleada >= this.traza[0] && this.oleada <= this.traza[1] && t >= this.trazaEn) {
      this.trazaEn = t + TIC;
      this.apuntaTraza(cerca);
    }
    const apuro = this.dpsSufrido > 0.03 * h.stats.maxHealth;

    // Una urgencia despierta a cualquiera; lo demás se puede pasar por alto.
    if (!apuro && this.rng.bool(this.mano.despiste)) return;

    if (this.sobrevive(cerca)) return;
    if (this.modo === 'compra') {
      if (this.enCompra(cerca)) return;
    } else if (this.modo === 'fuente') {
      if (this.enFuente(cerca)) return;
    }
    if (this.modo === 'puesto') this.enPuesto(cerca);
  }

  /** En qué se le va el tiempo al arma, cinco veces por segundo. Sólo para el informe. */
  private miraElArma(): void {
    const h = this.h;
    if (!h.alive || this.linea.length === 0) return;
    const w = this.oleada;
    const r = (this.cuenta.reparto[w] ??= {});
    const c = (this.cuenta.cruce[w] ??= [0, 0]);
    const s = (this.cuenta.aturdido[w] ??= [0, 0]);
    s[0]! += 0.2;
    if (this.tic < (runtimeOf(h.id)?.stunnedUntilTick ?? 0)) s[1]! += 0.2;
    c[0]!++;
    if (h.pos.z < 0) c[1]!++;
    const alcance = h.stats.attackRange + h.radius;
    const pega = (u: UnitState): boolean =>
      dist(u.pos, h.pos) <= alcance + u.radius && (!this.lejos || hasLineOfSight(this.p.terrain, h, u));
    const blanco = h.targetId === null ? undefined : this.ctx.match.units.get(h.targetId);
    let k: string;
    if (blanco?.alive && pega(blanco)) k = 'pega';
    else {
      let min = 1e9;
      let hay = false;
      for (const u of this.ctx.match.units.values()) {
        if (!u.alive || u.faction !== 2) continue;
        min = Math.min(min, dist(u.pos, h.pos));
        if (!hay && pega(u)) hay = true;
      }
      if (hay) k = `callada:${this.ultima?.kind ?? 'nada'}`;
      else if (this.modo !== 'puesto') k = this.modo;
      else k = min < 30 ? 'cerca' : 'nadie';
    }
    r[k] = (r[k] ?? 0) + 1;
  }

  private apuntaTraza(cerca: Bicho[]): void {
    const h = this.h;
    const p = (n: number): string => n.toFixed(0);
    const pegan = cerca.filter((b) => b.d < b.alcance + 1).reduce((x, b) => x + b.dps, 0);
    const mata = this.bajas;
    this.bajas = 0;
    this.cuenta.traza.push(
      [
        `ol${this.oleada} t${p(this.tic / TIC)} ${this.arriba ? 'ARRIBA' : 'abajo'} ${this.modo}${this.dentro ? ' DENTRO' : ''} (${p(h.pos.x)},${p(h.pos.z)}) mata ${mata} · ${cerca.filter((b) => b.d < 5).length} a 5 m · suyos ${this.aliados()}`,
        `vida ${p((100 * h.health) / h.stats.maxHealth)}% maná ${p((100 * h.mana) / h.stats.maxMana)}%`,
        `sufre ${p(this.dpsSufrido)} · ${cerca.length} cerca, peso ${p(cerca.reduce((x, b) => x + b.peso, 0))}, pegan ${p(pegan)}`,
        `línea ${this.linea.length}, primero a ${p(Math.min(999, ...this.linea.map((b) => b.resta)))} m ${this.retrato()}, pasados ${this.linea.filter((b) => b.u.alive && b.resta < RESTA_CRUCE - 14).map((b) => `${b.u.defId.slice(0, 4)}@${p(b.resta)}`).slice(0, 6).join(' ')}`,
        `nigro ${this.linea
          .filter((b) => b.u.defId.includes('necromancer'))
          .sort((a, b) => a.d - b.d)
          .slice(0, 4)
          .map((b) => `(${b.u.pos.x.toFixed(0)},${b.u.pos.z.toFixed(0)}) a ${b.d.toFixed(0)} ${Math.round((100 * b.u.health) / b.u.stats.maxHealth)}%`)
          .join(' ')}; esq ${this.linea.filter((b) => b.u.defId.includes('skeleton')).length}`,
        `vidas ${this.ctx.match.cores[0]!.lives} oro ${p(h.gold)} infl ${p(h.influence)}`,
        JSON.stringify(this.ultima),
      ].join(' | '),
    );
  }

  /** Quién es el que va más adelantado, cómo está y qué hace. */
  private retrato(): string {
    const b = this.linea.reduce<Bicho | null>((m, x) => (!m || x.resta < m.resta ? x : m), null);
    if (!b) return '';
    const rt = runtimeOf(b.u.id);
    const blanco = b.u.targetId === null ? '-' : b.u.targetId === this.h.id ? 'yo' : 'mios';
    return `[${b.u.defId}/${rt?.elite ?? 0} ${Math.round((100 * b.u.health) / b.u.stats.maxHealth)}% de ${Math.round(b.u.stats.maxHealth / 1000)}k en (${b.u.pos.x.toFixed(0)},${b.u.pos.z.toFixed(0)}) a ${b.d.toFixed(0)} de mi, ${b.quieto ? 'parado' : `${Math.hypot(b.u.vel.x, b.u.vel.z).toFixed(1)} m/s`}, a por ${blanco}]`;
  }

  private eligeCarta(cartas: string[]): void {
    const draft = this.p.g.draft;
    let mejor = cartas[0]!;
    let max = -1e9;
    for (const id of cartas) {
      const n = nota(
        this.plan,
        this.clave,
        id,
        draft.rankOf(this.h.id, id),
        draft.completesEvolution(this.h.id, id) !== null,
        this.rng.next(),
      );
      if (n > max) {
        max = n;
        mejor = id;
      }
    }
    this.cuenta.cartas.push(mejor);
    this.ordena({ kind: 'draftPick', cardId: mejor });
    // Con el mundo parado no corre prisa: hasta que la orden llegue, quieto.
    this.piensaEn = this.tic + this.mano.reaccion[1] + 3;
  }

  private gastaPunto(): boolean {
    if (this.p.g.progression.unspent(this.h.id) <= 0) return false;
    this.ordena({ kind: 'attribute', attribute: this.quePide() ?? this.queRinde(false) });
    return true;
  }

  /**
   * Lo que más daño le da ahora mismo, por moneda si se paga o por punto si no.
   *
   * Es la cuenta que hace a ojo quien lleva unas cuantas partidas: con mucho
   * daño y poca cadencia, destreza; y al revés, poder. El dueño llegó a la 49
   * con 16 puntos en poder y 32 en destreza, y ésta es la regla que da eso.
   */
  private queRinde(paga: boolean): AttributeId {
    const c = this.compras;
    this.mejoras++;
    if (c.unoDeVida > 0 && this.mejoras % c.unoDeVida === 0) return 'vitality';
    if (c.unoDeMana > 0 && this.mejoras % c.unoDeMana === 1) return 'focus';
    const s = this.h.stats;
    const b = this.h.baseStats;
    const pct = (k: 'attackDamage' | 'spellPower'): number =>
      1 + this.h.modifiers.reduce((x, m) => x + (m.op === 'pct' && m.stat === k ? m.value : 0), 0);
    const T = this.sale.arma + this.sale.habilidad + this.sale.carta;
    const [arma, hab, carta] = T > 0
      ? [this.sale.arma / T, this.sale.habilidad / T, this.sale.carta / T]
      : this.lejos && c.habilidadDeAtaque === 1 ? [1, 0, 0] : [0.5, 0.5, 0];
    const deAD = arma + hab * c.habilidadDeAtaque + carta * 0.5;
    const deSP = hab * (1 - c.habilidadDeAtaque) + carta * 0.5;
    const poder = (deAD * 4 * pct('attackDamage')) / Math.max(1, s.attackDamage) +
      (deSP * 6 * pct('spellPower')) / Math.max(20, s.spellPower);
    // Más alcance es tirar antes y a más gente, hasta que se llega al tope.
    const llega = s.attackRange >= b.attackRange * 1.59 ? 0 : this.lejos ? 0.01 : 0.004;
    const destreza = ((arma + carta * 0.5) * 0.02 * b.attackSpeed) / Math.max(0.1, s.attackSpeed) + llega;
    return destreza / (paga ? 420 : 1) > poder / (paga ? 340 : 1) ? 'reach' : 'power';
  }

  /**
   * Lo que está pidiendo la partida, por encima de lo que uno traía pensado:
   * quien va siempre sin maná pone puntos en maná, y quien se muere, en vida.
   */
  private quePide(): 'focus' | 'vitality' | null {
    if (this.manaMedia < 0.3 && this.rng.bool(0.6)) return 'focus';
    if ((this.muertesSeguidas >= 2 || this.vidaMedia < 0.45) && this.rng.bool(0.5)) return 'vitality';
    return null;
  }

  // ── Seguir vivo ────────────────────────────────────────────────────────────

  private pocion(tipo: 'health' | 'mana'): string | null {
    const orden = tipo === 'health'
      ? ['potion.healthSupreme', 'potion.healthGreater', 'potion.healthMinor']
      : ['potion.manaSuperior', 'potion.manaGreater', 'potion.manaMinor'];
    const lleva = orden.filter((id) => this.h.items.includes(id));
    if (lleva.length === 0) return null;
    const falta = tipo === 'health'
      ? 1 - this.h.health / this.h.stats.maxHealth
      : 1 - this.h.mana / this.h.stats.maxMana;
    // La más pequeña que lo arregle; si ninguna llega, la más grande.
    const cura = (id: string): number => findItem(id)?.restore?.[tipo] ?? 0;
    return [...lleva].reverse().find((id) => cura(id) >= falta - 0.1) ?? lleva[0]!;
  }

  private sobrevive(cerca: Bicho[]): boolean {
    const h = this.h;
    const v = h.health / h.stats.maxHealth;
    const encima = cerca.filter((b) => b.d < b.alcance + 1.5 && !b.quieto);
    // Lo que tardaría en caer si nada cambia.
    const segundos = this.dpsSufrido > 0 ? h.health / this.dpsSufrido : 99;
    const mal = v < this.mano.bebe || (segundos < 2.6 && v < 0.8);
    if (!mal || this.dpsSufrido <= 0) {
      if (v < this.mano.huye && this.modo === 'puesto' && !this.pocion('health')) {
        this.retirada(cerca);
        return true;
      }
      return false;
    }

    if (this.curaConHabilidad(cerca, encima, v)) return true;
    const p = this.pocion('health');
    if (p) {
      this.cuenta.pociones++;
      this.ordena({ kind: 'use', itemId: p });
      return true;
    }
    if (this.modo === 'puesto' && (v < this.mano.huye || segundos < 1.8)) {
      this.retirada(cerca);
      return true;
    }
    return false;
  }

  private curaConHabilidad(cerca: Bicho[], encima: Bicho[], v: number): boolean {
    switch (this.clave) {
      case 'vesper':
        if (this.lista(E)) {
          this.lanza(E, { kind: 'unit', id: this.h.id });
          return true;
        }
        if (v < 0.5 && this.lista(R) && cerca.some((b) => b.d < 12)) {
          this.lanza(R, { kind: 'self' });
          return true;
        }
        return false;
      case 'bulwark':
        if (this.lista(E)) {
          this.lanza(E, { kind: 'self' });
          return true;
        }
        if (v < 0.5 && this.lista(R)) {
          this.lanza(R, { kind: 'self' });
          return true;
        }
        return false;
      case 'talon':
        if (encima.length >= 2 && this.lista(E)) {
          this.lanza(E, { kind: 'point', pos: this.hueco(cerca, this.ancla(), 16, abilityRange(this.kit[E]!, this.h.level) - 0.5) });
          return true;
        }
        return false;
      case 'oracle':
        if (encima.length >= 2 && this.lista(E)) {
          this.lanza(E, { kind: 'point', pos: this.tiembla(this.centro(encima)) });
          return true;
        }
        return false;
    }
  }

  /**
   * No puede más: a la fuente. Y ya de camino, dejar a alguien en la puerta:
   * conjurar son dos segundos largos, y quieto no se pasan.
   */
  private retirada(cerca: Bicho[]): void {
    this.modo = 'fuente';
    if (this.subeAlCruce) this.planta(false);
    this.viaja(FUENTE);
    if (cerca.length >= 4) this.tapaElHueco(cerca);
  }

  /** Invocar aliados o parar el tiempo, lo que haya. */
  private tapaElHueco(cerca: Bicho[], apuro = false): boolean {
    const enCamino = cerca.length + this.linea.filter((b) => b.resta < 90).length;
    if (this.invoca(cerca, apuro)) return true;
    return enCamino >= 6 && this.paraElTiempo();
  }

  /**
   * Una tanda de criaturas propias. Con calma, una cada tanto; si se le vienen
   * encima, una cada pocos segundos mientras quede influencia: guardarla para
   * después de perder no le sirve a nadie, y entre una y otra hay que pelear.
   */
  private invoca(cerca: Bicho[], apuro = false): boolean {
    const espera = apuro ? this.mano.respira : 25;
    if (this.h.influence < SUMMON_COST || this.descansaLaCarta() || this.tic - this.invocadoEn < espera * TIC) return false;
    if (apuro) {
      const peso = cerca.reduce((s, b) => s + b.peso, 0);
      if (this.aliados() >= 10 * acota(Math.ceil(peso / 30), 1, 5)) return false;
    }
    const a = cerca.length > 0 ? this.centro(cerca) : this.puesto;
    const hacia = { x: (a.x + this.puesto.x) / 2, z: (a.z + this.puesto.z) / 2 };
    this.conjura(hacia);
    return true;
  }

  /** Las criaturas propias que quedan en pie. */
  private aliados(): number {
    let n = 0;
    for (const u of this.ctx.match.units.values()) {
      if (u.alive && u.team === this.h.team && u.id !== this.h.id && runtimeOf(u.id)?.allied) n++;
    }
    return n;
  }

  // ── Comprar y curarse ──────────────────────────────────────────────────────

  private huecos(): number {
    let n = 0;
    const pilas = new Map<string, number>();
    for (const id of this.h.items) {
      const it = findItem(id);
      if (it?.kind === 'potion') pilas.set(id, (pilas.get(id) ?? 0) + 1);
      else n++;
    }
    for (const [id, k] of pilas) n += Math.ceil(k / (findItem(id)?.stackSize ?? 1));
    return 9 - n;
  }

  private cuantas(tipo: 'health' | 'mana'): number {
    return this.h.items.filter((id) => (findItem(id)?.restore?.[tipo] ?? 0) > 0).length;
  }

  /** Lo siguiente que compraría con el oro que lleva, o null. `gordo`: sin contar pociones. */
  private siguiente(gordo = false): string | null {
    const h = this.h;
    const w = this.oleada;
    const oro = h.gold;
    const quiere = w < 8 ? 2 : w < 20 ? 3 : w < 35 ? 4 : 5;
    const vida = w >= 24 || oro > 2500 ? 'potion.healthSupreme' : w >= 10 ? 'potion.healthGreater' : 'potion.healthMinor';
    const mana = w >= 24 ? 'potion.manaSuperior' : w >= 10 ? 'potion.manaGreater' : 'potion.manaMinor';
    const cabe = (id: string): boolean => {
      const it = findItem(id)!;
      const lleva = h.items.filter((x) => x === id).length;
      return (it.kind === 'potion' && lleva % (it.stackSize ?? 1) !== 0) || this.huecos() > 0;
    };
    const paga = (id: string): boolean => oro >= (findItem(id)?.cost ?? 1e9);

    if (!gordo && this.cuantas('health') < quiere && w >= 1) {
      if (paga(vida) && cabe(vida)) return vida;
      const barata = 'potion.healthMinor';
      if (this.cuantas('health') === 0 && paga(barata) && cabe(barata)) return barata;
    }
    const seco = this.manaMedia < 0.35;
    if (!gordo && (this.compras.bebeMana || seco) && w >= 4 && this.cuantas('mana') < (seco ? 3 : 1) && paga(mana) && cabe(mana)) return mana;

    while (this.equipoHecho < this.compras.equipo.length) {
      const id = this.compras.equipo[this.equipoHecho]!;
      const it = findItem(id)!;
      // Un hueco para la poción, y si el héroe bebe maná, dos.
      const reserva = this.cuantas('health') > 0 ? 0 : 1;
      if (it.kind === 'gear' && (h.items.includes(id) || this.huecos() <= reserva)) {
        this.equipoHecho++;
        continue;
      }
      return paga(id) ? id : null;
    }
    this.libroPedido ??= `book.${this.quePide() ?? this.queRinde(true)}`;
    return paga(this.libroPedido) ? this.libroPedido : null;
  }

  private compraAlgo(): boolean {
    const id = this.siguiente();
    if (!id) return false;
    this.ordena({ kind: 'buy', itemId: id }, true);
    if (id === this.compras.equipo[this.equipoHecho]) this.equipoHecho++;
    else if (id.startsWith('book.')) this.libroPedido = null;
    return true;
  }

  private enCompra(cerca: Bicho[]): boolean {
    const h = this.h;
    // Alguien se está colando mientras compra: se deja la tienda.
    // Quien ya está en la tienda apura: dos o tres clics caben casi siempre.
    const enTienda = dist(h.pos, PUERTA_TIENDA) <= 9.3;
    if (this.llaman(enTienda ? 0.8 : 3) && h.health > 0.4 * h.stats.maxHealth) {
      this.modo = 'puesto';
      return false;
    }
    void cerca;
    // La tienda atiende a diez metros de su puerta, ni uno más.
    if (dist(h.pos, PUERTA_TIENDA) > 9.3) {
      if (!this.vaHacia(TIENDA)) this.viaja(TIENDA);
      return true;
    }
    if (this.tic < this.compraEn) return true;
    if (this.compraAlgo()) {
      // Unas seis compras por segundo a golpe de clic.
      this.compraEn = this.tic + 5;
      this.piensaEn = this.tic + 5;
      return true;
    }
    // Lo que sobra después de guardar para invocar, a oro. También lo hace el dueño.
    if (h.influence > 300 + 2 * SUMMON_COST) {
      this.ordena({ kind: 'buy', itemId: 'exchange.gold' }, true);
      this.piensaEn = this.tic + 5;
      return true;
    }
    this.sinComprarDesde = this.tic;
    this.modo = h.health < 0.85 * h.stats.maxHealth || h.mana < 0.5 * h.stats.maxMana ? 'fuente' : 'puesto';
    return false;
  }

  private enFuente(cerca: Bicho[]): boolean {
    const h = this.h;
    const v = h.health / h.stats.maxHealth;
    const m = h.mana / h.stats.maxMana;
    const listo = (v > 0.92 && m > 0.6) || (v > 0.5 && this.llaman(3));
    if (listo) {
      this.modo = 'puesto';
      return false;
    }
    if (dist(h.pos, FUENTE) > 3.5) {
      if (cerca.length > 0 && this.dpsSufrido > 0 && this.clave === 'talon' && this.lista(E)) {
        this.viaja(FUENTE);
        return true;
      }
      if (!this.vaHacia(FUENTE)) this.viaja(FUENTE);
      return true;
    }
    // Ya en la fuente, y con la tienda al lado: gastar lo que haya.
    this.gastaPunto();
    return true;
  }

  private vaHacia(dest: Vec2): boolean {
    return (
      this.destino !== null &&
      dist(this.destino, dest) < 1.5 &&
      (Math.hypot(this.h.vel.x, this.h.vel.z) > 0.5 || dist(this.h.pos, dest) < 1.4) &&
      !(this.clave === 'talon' && this.lista(E) && dist(this.h.pos, dest) > 14)
    );
  }

  /** ¿Merece la pena ir ahora a la tienda, y hay tiempo? */
  private piensaEnComprar(cerca: Bicho[]): boolean {
    const h = this.h;
    const id = this.siguiente();
    if (!id) return false;
    if (cerca.some((b) => b.d < 18 && !b.quieto)) return false;
    // Con las oleadas encima unas de otras, un viaje tiene que valer la pena.
    if (this.oleada >= 45 && id.startsWith('book.') && this.renta() < 0.02) return false;

    const ida = this.tiempoDeViaje(h.pos, TIENDA);
    // Nadie cruza el mapa por una poción de cincuenta monedas.
    if (ida > 8 && !this.siguiente(true) && !(this.cuantas('health') === 0 && h.gold >= 240)) return false;
    // Desde arriba basta con llegar a tiempo de cerrar la puerta de abajo.
    const vuelta = this.tiempoDeViaje(TIENDA, this.arriba ? PUESTOS.bajada! : this.puesto) + (this.arriba ? -50 : 0);
    const cuesta = findItem(id)?.cost ?? 100;
    const clics = Math.min(12, h.gold / Math.max(100, cuesta)) * 0.2;
    const hay = this.cuandoLlegan(this.linea);
    if (hay > ida + vuelta + clics + 2.5) return true;
    return false;
  }

  /**
   * Hace falta la tienda y no hay hueco: se fabrica. «Si tarda de más, invoca
   * monstruos para frenar la línea mientras no está.»
   */
  private faltaTienda(): boolean {
    const h = this.h;
    const hace = (this.tic - this.sinComprarDesde) / TIC;
    if (hace < 45) return false;
    const sinPociones = this.cuantas('health') === 0 && h.gold > 400 && (this.oleada < 40 || this.vidaMedia < 0.85);
    // Cuatro tratados o más en el bolsillo no matan a nadie.
    return ((h.gold > 1700 && this.renta() >= 0.05) || sinPociones) && this.siguiente() !== null;
  }

  /**
   * Cuánto mejora lo que compraría ahora, sobre lo que ya pega. Por una pieza
   * de equipo se va siempre; por tres tratados que suman un uno por ciento
   * nadie deja solos a cien monstruos.
   */
  private renta(): number {
    const h = this.h;
    const id = this.siguiente(true);
    if (!id) return 0;
    if (!id.startsWith('book.')) return 1;
    return (Math.floor(h.gold / (findItem(id)?.cost ?? 1e9)) * 10) / Math.max(1, h.stats.attackDamage + h.stats.spellPower);
  }

  // ── Pelear ─────────────────────────────────────────────────────────────────

  /**
   * Con el tiempo parado nadie se escapa ni pega: se limpia del Núcleo hacia
   * fuera, primero el montón más gordo de los que estaban a punto de entrar, y
   * se vuelve al puesto antes de que arranque otra vez. «Limpiar las líneas
   * hasta subir al cruce» es del dueño.
   */
  private limpiaParados(): boolean {
    const queda = this.congelado();
    if (queda <= 0) return false;
    const h = this.h;
    // De vuelta con tiempo: quien se queda arriba los ve pasar por la otra avenida.
    if (dist(h.pos, this.puesto) > 20 && queda < this.tiempoDeViaje(h.pos, this.puesto) + 1.5) {
      if (!this.vaHacia(this.puesto)) this.viaja(this.puesto);
      return true;
    }
    if (queda < 4) return false;
    let min = 1e9;
    for (const b of this.linea) if (b.u.alive && b.resta < min) min = b.resta;
    const quietos = this.linea.filter((b) => b.u.alive && b.quieto && b.resta < min + 45);
    if (quietos.length < 6) return false;
    const radio = Math.max(5, this.aura());
    let mejor: Vec2 | null = null;
    let max = 0;
    // Con mirar uno de cada tres basta: están apelotonados.
    for (let i = this.tic % 3; i < quietos.length; i += quietos.length > 30 ? 3 : 1) {
      const c = quietos[i]!.u.pos;
      const viaje = Math.max(0, this.largo(h.pos, c) - radio) / Math.max(1, h.stats.moveSpeed);
      if (viaje > queda - 3) continue;
      let n = 0;
      for (const b of quietos) if (dist(b.u.pos, c) < radio) n += 0.5 + 0.5 * Math.min(3, b.peso);
      const nota = n / (viaje + 2.5);
      if (nota > max) {
        max = nota;
        mejor = c;
      }
    }
    if (!mejor) return false;
    const llega = this.aura() > 0 ? this.aura() * 0.6 : h.stats.attackRange * 0.8;
    if (dist(h.pos, mejor) <= llega + 0.5) return false;
    if (this.grupo && dist(this.grupo, mejor) < 6 && this.vaHacia(this.grupo)) return true;
    this.grupo = { x: mejor.x, z: mejor.z };
    this.viaja(this.grupo);
    return true;
  }
  private grupo: Vec2 | null = null;

  private enPuesto(cerca: Bicho[]): void {
    const h = this.h;
    // Nadie a la vista: huecos para lo demás.
    const amenaza = cerca.filter((b) => b.d < 22);
    const frio = this.congelado() > 3;
    if (amenaza.length === 0 || (frio && amenaza.every((b) => b.quieto) && this.faltaTienda())) {
      if (this.gastaPunto()) return;
      if (this.piensaEnComprar(cerca)) {
        this.vaDeCompras();
        return;
      }
      if (this.limpiaParados()) return;
      // Herido y con tiempo: a la fuente.
      if (h.health < 0.6 * h.stats.maxHealth) {
        const viaje = this.tiempoDeViaje(h.pos, FUENTE) * 2 + 4;
        if (this.cuandoLlegan(this.linea) > viaje) {
          this.modo = 'fuente';
          this.viaja(FUENTE);
          return;
        }
      }
      // Alguien más adelantado que uno mismo, camino del Núcleo.
      const colado = this.urgente(this.linea) ?? this.rezagado() ?? this.masAdelantado(this.linea);
      if (colado) return this.ataca(colado);
      // Los que se han quedado enganchados más arriba, o con el tiempo parado.
      const lejano = this.masCerca(this.linea);
      if (lejano) return this.ataca(lejano);
      if (dist(h.pos, this.puesto) > 3 && !this.vaHacia(this.puesto)) this.viaja(this.puesto);
      return;
    }

    const v = h.health / h.stats.maxHealth;
    const m = h.mana / h.stats.maxMana;
    this.manaMedia = this.manaMedia * 0.985 + m * 0.015;
    this.vidaMedia = this.vidaMedia * 0.985 + v * 0.015;

    if (this.dpsSufrido <= 0 && this.rng.bool(0.15) && this.gastaPunto()) return;
    // Demasiada gente: ayuda antes de que sea tarde. La influencia no sirve
    // para mucho más, así que con una oleada gorda delante se gasta.
    const peso = amenaza.reduce((s, b) => s + b.peso, 0);
    const colados = this.colados(cerca);
    // Con dinero de sobra y sin hueco para gastarlo: los suyos aguantan la
    // línea lo que se tarda en ir y volver, que son unos quince segundos.
    if (colados === 0 && amenaza.length < 25 && peso < 60 && this.faltaTienda() && this.daTiempo()) {
      const guardada = this.tic - this.invocadoEn < 8 * TIC && this.aliados() >= 10;
      if (guardada || this.congelado() > 12) {
        this.vaDeCompras(false);
        return;
      }
      if (this.tapaElHueco(cerca, true)) return;
    }
    const mal = colados >= 2 || (peso >= 14 && v < 0.45) || peso >= 60;
    if (mal && this.invoca(cerca, true)) return;
    if ((peso >= 14 && v < 0.75) || peso >= 20) {
      if (this.invoca(cerca)) return;
    }
    if (mal && this.tapaElHueco(cerca)) return;
    if (this.congelado() > 4 && this.habilidades(amenaza)) return;
    if (this.limpiaParados()) return;
    // El maná, si hace falta.
    if (m < 0.2) {
      const p = this.pocion('mana');
      if (p) {
        this.ordena({ kind: 'use', itemId: p });
        return;
      }
    }
    if (this.habilidades(amenaza)) return;
    if (this.lejos) this.peleaDeLejos(amenaza);
    else this.peleaDeCerca(amenaza);
  }

  /**
   * A la tienda. Quien baja del cruce con la oleada saliendo deja a sus
   * criaturas guardándolo: así lo hace el dueño.
   */
  private vaDeCompras(guarda = true): void {
    if (guarda && this.arriba) {
      const trayecto = this.tiempoDeViaje(this.h.pos, TIENDA) + 24;
      if (this.cuandoLlegan(this.linea) < trayecto) this.invoca([]);
    }
    if (this.subeAlCruce) this.planta(false);
    this.modo = 'compra';
    this.cuenta.viajes++;
    this.destino = null;
    this.viaja(TIENDA);
  }

  /** Ir a la tienda, gastar y volver a la puerta antes que el primero de ellos. */
  private daTiempo(): boolean {
    const viaje = this.tiempoDeViaje(this.h.pos, TIENDA) + this.tiempoDeViaje(TIENDA, PUESTOS.puerta!);
    const parado = this.congelado();
    return !this.linea.some((b) => b.u.alive && this.leFalta(b) + (b.quieto ? parado : 0) < viaje + 5);
  }

  private colados(bichos: Bicho[]): number {
    const mia = this.largo(this.h.pos, NUCLEO);
    return bichos.filter((b) => b.resta < Math.min(26, mia - 2) && !b.quieto).length;
  }

  private masAdelantado(bichos: Bicho[]): Bicho | null {
    let m: Bicho | null = null;
    const tope = this.arriba ? RESTA_CRUCE - 12 : this.restaPuesto() + 12;
    for (const b of bichos) {
      if (!b.u.alive || b.resta > tope) continue;
      // Desde arriba no se persigue a nadie hasta la puerta por gusto.
      if (this.arriba && dist(b.u.pos, this.h.pos) > 45) continue;
      if (!m || b.resta < m.resta) m = b;
    }
    return m;
  }

  private centro(bichos: Bicho[]): Vec2 {
    let x = 0;
    let z = 0;
    let s = 0;
    for (const b of bichos) {
      x += b.u.pos.x * b.peso;
      z += b.u.pos.z * b.peso;
      s += b.peso;
    }
    return { x: x / s, z: z / s };
  }

  /** Lo que importa cada uno según lo poco que le quede: el que está entrando, cuatro veces más. */
  private prisa(b: Bicho): number {
    return this.arriba || b.quieto ? 1 : 1 + 3 * acota((9 - this.leFalta(b)) / 7, 0, 1);
  }

  /** El sitio con más gente dentro de un círculo, entre los que se alcanzan. */
  private corro(bichos: Bicho[], alcance: number, radio: number, conPrisa = false): { pos: Vec2; peso: number; n: number } | null {
    let mejor: { pos: Vec2; peso: number; n: number } | null = null;
    const vistos = bichos.length > 45 ? bichos.slice(0, 45) : bichos;
    for (const c of vistos) {
      if (c.d > alcance) continue;
      let peso = 0;
      let n = 0;
      let x = 0;
      let z = 0;
      for (const b of vistos) {
        if (dist(b.u.pos, c.u.pos) > radio) continue;
        peso += conPrisa ? b.peso * this.prisa(b) : b.peso;
        n++;
        x += b.u.pos.x;
        z += b.u.pos.z;
      }
      if (!mejor || peso > mejor.peso) {
        const m = { x: x / n, z: z / n };
        mejor = { pos: dist(m, this.h.pos) <= alcance ? m : { x: c.u.pos.x, z: c.u.pos.z }, peso, n };
      }
    }
    return mejor;
  }

  /** La línea recta que atraviesa a más gente. */
  private fila(bichos: Bicho[], largo: number, ancho: number): { a: Bicho; peso: number } | null {
    let mejor: { a: Bicho; peso: number } | null = null;
    const o = this.h.pos;
    for (const c of bichos) {
      if (c.d > largo || c.d < 0.5) continue;
      const ux = (c.u.pos.x - o.x) / c.d;
      const uz = (c.u.pos.z - o.z) / c.d;
      let peso = 0;
      for (const b of bichos) {
        const dx = b.u.pos.x - o.x;
        const dz = b.u.pos.z - o.z;
        const a = dx * ux + dz * uz;
        if (a < 0 || a > largo) continue;
        if (Math.abs(dx * uz - dz * ux) > ancho + b.u.radius) continue;
        peso += b.peso;
      }
      if (!mejor || peso > mejor.peso) mejor = { a: c, peso };
    }
    return mejor;
  }

  /** Dónde estarán cuando caiga: la mitad de lo que sería perfecto. */
  private adelanta(pos: Vec2, bichos: Bicho[]): Vec2 {
    let vx = 0;
    let vz = 0;
    let n = 0;
    for (const b of bichos) {
      if (dist(b.u.pos, pos) > 6) continue;
      vx += b.u.vel.x;
      vz += b.u.vel.z;
      n++;
    }
    if (n === 0) return this.tiembla(pos);
    return this.tiembla({ x: pos.x + (vx / n) * 0.45, z: pos.z + (vz / n) * 0.45 });
  }

  private habilidades(b: Bicho[]): boolean {
    const h = this.h;
    const lvl = h.level;
    const v = h.health / h.stats.maxHealth;
    const m = h.mana / h.stats.maxMana;
    const def = (i: number): AbilityDef => this.kit[i]!;
    // Como lo mide el juego: hasta el centro, y a los grandes les cuenta el cuerpo.
    const dentro = (r: number): Bicho[] => b.filter((x) => x.d - Math.max(0, x.u.radius - 0.85) <= r);
    const peso = (l: Bicho[]): number => l.reduce((s, x) => s + x.peso, 0);
    // Cerca de ahí hay alguien a punto de llegar al Núcleo: se tira lo que haya.
    const apura = (pos: Vec2): boolean =>
      b.some((x) => x.resta < Math.min(26, this.restaPuesto()) && dist(x.u.pos, pos) < 5);

    switch (this.clave) {
      case 'bulwark': {
        const r5 = dentro(abilityRadius(def(Q), lvl) - 0.2);
        const r8 = dentro(abilityRadius(def(W), lvl) - 0.5);
        const r12 = dentro(11);
        if (this.lista(R) && (r12.length >= 7 || peso(r12) >= 9 || (v < 0.5 && r12.length >= 3))) {
          this.lanza(R, { kind: 'self' });
          return true;
        }
        if (this.lista(E) && r5.length >= 2 && (v < 0.75 || this.dpsSufrido * 6 > h.health)) {
          this.lanza(E, { kind: 'self' });
          return true;
        }
        // Con tanques en camino, el grito se guarda para ellos: a un esqueleto
        // no hay que llamarlo, que ya viene solo.
        const sordos = r8.filter((x) => !x.quieto && ENEMIES[x.u.defId]?.behavior === 'siege' && x.u.targetId !== h.id);
        const grita = this.guardia && v > 0.5 ? sordos.length >= 1 : r8.length >= 5 || (this.colados(b) >= 1 && r8.length >= 1);
        if (this.lista(W, m > 0.5 ? 0 : 50) && grita) {
          this.lanza(W, { kind: 'self' });
          return true;
        }
        // Con el maná justo, el tajo se guarda para cuando corte a varios.
        if (this.lista(Q) && r5.length >= (m > 0.6 ? 1 : m > 0.3 ? 2 : 3)) {
          this.lanza(Q, { kind: 'self' });
          return true;
        }
        return false;
      }
      case 'oracle': {
        const rR = abilityRange(def(R), lvl) - 1;
        if (this.lista(R)) {
          const c = this.corro(b, rR, abilityRadius(def(R), lvl) * 0.85);
          if (c && (c.peso >= 8 || (c.peso >= 4 && v < 0.5))) {
            this.lanza(R, { kind: 'point', pos: this.adelanta(c.pos, b) });
            return true;
          }
        }
        if (this.lista(W)) {
          const c = this.corro(b, abilityRange(def(W), lvl) - 1, abilityRadius(def(W), lvl) * 0.8);
          if (c && (c.peso >= (m > 0.6 ? 2 : 4) || apura(c.pos))) {
            this.lanza(W, { kind: 'point', pos: this.adelanta(c.pos, b) });
            return true;
          }
        }
        if (this.lista(E)) {
          const pegados = b.filter((x) => x.cuerpo && x.d < x.alcance + 4);
          const c = this.corro(b, abilityRange(def(E), lvl) - 1, abilityRadius(def(E), lvl) * 0.8);
          if (c && (pegados.length >= 3 || (c.peso >= 5 && m > 0.5))) {
            this.lanza(E, { kind: 'point', pos: this.adelanta(c.pos, b) });
            return true;
          }
        }
        if (this.lista(Q) && m > 0.2) {
          const rQ = abilityRange(def(Q), lvl);
          let mejor: Bicho | null = null;
          let max = 0;
          for (const x of b.slice(0, 40)) {
            if (x.d > rQ || !this.loVe(x)) continue;
            const n = b.reduce((s, y) => s + (dist(x.u.pos, y.u.pos) < 6 ? y.peso : 0), 0);
            if (n > max) {
              max = n;
              mejor = x;
            }
          }
          if (mejor && (max >= 2 || m > 0.55 || apura(mejor.u.pos))) {
            this.lanza(Q, { kind: 'unit', id: mejor.u.id });
            return true;
          }
        }
        return false;
      }
      case 'talon': {
        if (this.lista(R)) {
          const c = this.corro(b, abilityRange(def(R), lvl) - 1, abilityRadius(def(R), lvl) * 0.85);
          if (c && (c.peso >= 8 || (c.peso >= 4 && v < 0.5))) {
            this.lanza(R, { kind: 'point', pos: this.adelanta(c.pos, b) });
            return true;
          }
        }
        if (this.lista(W, 40)) {
          const c = this.corro(b, abilityRange(def(W), lvl) - 1, 4.5);
          if (c && (c.peso >= 4 || apura(c.pos))) {
            this.lanza(W, { kind: 'point', pos: this.adelanta(c.pos, b) });
            return true;
          }
        }
        if (this.lista(Q)) {
          const f = this.fila(b, abilityRange(def(Q), lvl), abilityRadius(def(Q), lvl) - 0.2);
          if (f && (f.peso >= 3 || (f.peso >= 1.5 && m > 0.5) || apura(f.a.u.pos))) {
            this.lanza(Q, { kind: 'point', pos: this.adelanta(f.a.u.pos, [f.a]) });
            return true;
          }
        }
        // El Paso también es un 45 % más de cadencia: con gente cerca y maná de
        // sobra, se gasta en disparar más.
        if (this.lista(E, 130) && m > 0.6 && b.length >= 5) {
          this.lanza(E, { kind: 'point', pos: this.hueco(b, this.ancla(), 14, 7) });
          return true;
        }
        return false;
      }
      case 'vesper': {
        const r12 = dentro(12);
        if (this.lista(R) && (peso(r12) >= 9 || (v < 0.5 && r12.length >= 2))) {
          this.lanza(R, { kind: 'self' });
          return true;
        }
        if (this.lista(E) && v < 0.7 && this.dpsSufrido > 0) {
          this.lanza(E, { kind: 'unit', id: h.id });
          return true;
        }
        if (this.lista(W)) {
          const c = this.corro(b, abilityRange(def(W), lvl) - 1, abilityRadius(def(W), lvl) * 0.8);
          if (c && (c.peso >= (m > 0.6 ? 2 : 4) || apura(c.pos))) {
            this.lanza(W, { kind: 'point', pos: this.adelanta(c.pos, b) });
            return true;
          }
        }
        if (this.lista(Q)) {
          const f = this.fila(b.filter((x) => x.d < 12 && this.loVe(x)), abilityRange(def(Q), lvl), 1.1);
          if (f && (f.peso >= 2 || v < 0.8 || m > 0.55)) {
            this.lanza(Q, { kind: 'unit', id: f.a.u.id });
            return true;
          }
        }
        return false;
      }
    }
  }

  /**
   * A dónde apartarse: el mejor de dieciséis rumbos, contando quién llega a
   * pegar allí, cuánto se aleja uno del puesto y si se puede ir andando.
   */
  private hueco(bichos: Bicho[], ancla: Vec2, correa: number, largo = 5): Vec2 {
    const h = this.h;
    let mejor: Vec2 = { x: h.pos.x, z: h.pos.z };
    let max = -1e9;
    const alcanzo = h.stats.attackRange + h.radius;
    const vivos = bichos.filter((b) => !b.quieto && b.d < 20);
    for (let k = 0; k < 16; k++) {
      const a = (k / 16) * Math.PI * 2;
      const P = { x: h.pos.x + Math.cos(a) * largo, z: h.pos.z + Math.sin(a) * largo };
      if (!this.libre(h.pos, P) || this.camino(P, FUENTE) === Infinity) continue;
      let riesgo = 0;
      let tiro = 0;
      for (const b of vivos) {
        const d0 = Math.max(0.1, b.d);
        const paso = Math.min(d0, b.u.stats.moveSpeed * 0.6);
        const f = {
          x: b.u.pos.x + ((h.pos.x - b.u.pos.x) / d0) * paso,
          z: b.u.pos.z + ((h.pos.z - b.u.pos.z) / d0) * paso,
        };
        const d = dist(P, f);
        if (b.cuerpo) riesgo += b.dps * acota((b.alcance + 3.5 - d) / 3.5, 0, 1);
        else riesgo += b.dps * (d < b.alcance ? 0.35 : 0);
        if (dist(P, b.u.pos) < alcanzo + b.u.radius) tiro = 1;
      }
      const fuera = Math.max(0, dist(P, ancla) - correa);
      const n =
        -(riesgo / Math.max(1, h.stats.maxHealth)) * 60 -
        0.5 * fuera * fuera * 0.2 +
        (this.lejos ? tiro * 1.5 : 0) +
        (this.ultimoHueco && dist(P, this.ultimoHueco) < 4 ? 0.6 : 0) -
        (P.z < 55 && ancla.z > 55 ? 2 : 0) +
        this.rng.range(0, 0.4);
      if (n > max) {
        max = n;
        mejor = P;
      }
    }
    this.ultimoHueco = mejor;
    return mejor;
  }

  /** A quién disparar: el que se cuela, el que invoca, el que está a punto de caer. */
  private blanco(bichos: Bicho[], alcance: number): Bicho | null {
    let mejor: Bicho | null = null;
    let max = -1e9;
    const golpe = Math.max(1, this.h.stats.attackDamage * this.h.stats.attackSpeed);
    for (const b of bichos) {
      if (!this.aTiro(b, alcance)) continue;
      let n = -b.d * 0.5;
      if (!this.arriba && (b.resta < 34 || this.leFalta(b) < 8)) {
        n += 6 + Math.max((34 - b.resta) * 0.7, (8 - this.leFalta(b)) * 3);
      }
      else if (this.arriba && b.resta < RESTA_CRUCE - 8) n += 6;
      // Lo que cae de uno o dos golpes, primero: son bocas menos.
      n -= Math.min(6, b.u.health / golpe) * 0.7;
      if (b.u.defId.includes('necromancer')) n += 8;
      // Los demás vienen a por el héroe; éstos pasan de largo y son los que entran.
      if (ENEMIES[b.u.defId]?.behavior === 'siege') n += 6;
      if (!b.cuerpo) n += 3;
      n += (1 - b.u.health / b.u.stats.maxHealth) * 5;
      if (this.fijo === b.u.id) n += 4;
      if (n > max) {
        max = n;
        mejor = b;
      }
    }
    return mejor;
  }

  /**
   * Hasta dónde llega lo que hace daño alrededor de uno mismo, si es que esta
   * partida vive de eso. Con la Brasa o el Sudario encendidos de fuego o de
   * rayo, el sitio bueno es el centro del montón y no once metros más atrás:
   * es como el dueño pasó de la 49 a la 58. Los que pegan de cerca, siempre.
   */
  private aura(): number {
    if (!this.lejos) return 5;
    if (this.tic < this.auraEn) return this.auraDe;
    this.auraEn = this.tic + 3 * TIC;
    const d = this.p.g.draft;
    const id = this.h.id;
    const evo = d.evolutionsOf(id).map((x) => x.id);
    const tiene = (re: string, otra: string): boolean => evo.some((x) => x.startsWith(`evo.${re}.`) || x === otra);
    const brasa = d.rankOf(id, 'brasa');
    if (brasa >= 3 || (brasa > 0 && tiene('brasa', 'pira'))) this.auraDe = [0, 3, 3.6, 4.2, 5][brasa]!;
    else if (d.rankOf(id, 'sudario') >= 3 || tiene('sudario', 'molino')) this.auraDe = 3.2;
    else this.auraDe = 0;
    return this.auraDe;
  }
  private auraEn = -1;
  private auraDe = 0;
  private dentro = false;

  /** Meterse en el montón mientras el cuerpo aguante, y salir cuando no. */
  private metido(b: Bicho[]): boolean {
    const aura = this.aura();
    if (aura === 0) return false;
    const h = this.h;
    const v = h.health / h.stats.maxHealth;
    const segundos = this.dpsSufrido > 0 ? h.health / this.dpsSufrido : 99;
    if (this.dentro) {
      if (v < 0.5 || segundos < 3) this.dentro = false;
    } else if (v > 0.72 && segundos > 6) this.dentro = true;
    if (!this.dentro) {
      this.monton = null;
      return false;
    }
    // Quien ha decidido ir a un montón, va: no cambia de idea a cada paso.
    const M = this.monton;
    if (M && this.tic < M.hasta && dist(h.pos, M.pos) > 1.5) {
      if (b.filter((x) => dist(x.u.pos, M.pos) < aura + 1.5).length >= 3) {
        if (!this.vaHacia(M.pos)) this.anda(M.pos);
        return true;
      }
    }
    this.monton = null;
    const c = this.corro(b, 20, aura, true);
    if (!c || c.n < 3) return false;
    // A los que vienen andando se les espera cerca del puesto; a los que están
    // parados peleando con sus criaturas hay que ir a buscarlos.
    const quietos = b.filter((x) => dist(x.u.pos, c.pos) < aura && Math.hypot(x.u.vel.x, x.u.vel.z) < 0.4).length;
    const hasta = this.guardia ? this.guarda() : this.lejos || quietos * 2 >= c.n ? 24 : 14;
    if (dist(c.pos, this.ancla()) > (this.ajustes.metido ?? hasta)) return false;
    const aqui = b.reduce((s, x) => s + (x.d - x.u.radius < aura ? x.peso * this.prisa(x) : 0), 0);
    if (c.peso < aqui * 1.5 || dist(c.pos, h.pos) < 1.5) return false;
    this.monton = { pos: { x: c.pos.x, z: c.pos.z }, hasta: this.tic + 2.5 * TIC };
    this.anda(this.monton.pos);
    return true;
  }
  private monton: { pos: Vec2; hasta: number } | null = null;

  /** Lo que tiene delante más lo que vio en el minimapa la última vez que miró. */
  private conElMapa(b: Bicho[]): Bicho[] {
    const ya = new Set(b.map((x) => x.u.id));
    return [...b, ...this.linea.filter((x) => x.u.alive && x.resta < 70 && !ya.has(x.u.id))];
  }

  private peleaDeLejos(b: Bicho[]): void {
    const h = this.h;
    const alcance = h.stats.attackRange + h.radius - 0.4;
    const encima = b.filter((x) => x.cuerpo && !x.quieto && x.d < x.alcance + 1.6 + x.u.stats.moveSpeed * 0.35);
    const objetivo = this.blanco(b, alcance);
    const fuga = this.urgente(this.conElMapa(b));
    if (fuga && !this.aTiro(fuga, alcance)) return this.ataca(fuga);
    if (this.aLaPuerta()) return;
    if (this.metido(b)) return;

    // Con la vida entera no se corre de un esqueleto que quita un uno por ciento.
    const v = h.health / h.stats.maxHealth;
    const quitan = encima.reduce((s, x) => s + x.dps, 0);
    const asusta = v < 0.7 || quitan * 6 > h.health;
    if (encima.length > 0 && asusta && !this.dentro && this.rng.bool(this.mano.esquiva)) {
      // Andar y disparar a la vez: el arma no deja de tirar mientras haya un
      // blanco a tiro. Si el que tiene se le ha quedado lejos, coge otro.
      const actual = h.targetId === null ? null : b.find((x) => x.u.id === h.targetId);
      if (objetivo && (!actual || !this.aTiro(actual, alcance)) && this.rng.bool(0.6)) {
        this.fijo = null;
        return this.ataca(objetivo);
      }
      this.anda(this.hueco(b, this.ancla(), 13));
      return;
    }
    if (objetivo) return this.ataca(objetivo);
    // A la vista pero fuera de tiro: el que esté más a mano.
    const va = this.masCerca(b);
    if (va) return this.ataca(va);
    this.vuelve();
  }

  private vuelve(): void {
    const a = this.ancla();
    if (dist(this.h.pos, a) > 4 && !this.vaHacia(a)) this.anda(a);
  }

  private peleaDeCerca(b: Bicho[]): void {
    const h = this.h;
    const v = h.health / h.stats.maxHealth;
    const encima = b.filter((x) => !x.quieto && x.d < x.alcance + 1);
    const colado = this.urgente(this.conElMapa(b));
    // Le aprietan y no tiene con qué: dar unos pasos atrás mientras vuelven las
    // habilidades. Corre más que casi todos.
    const segundos = this.dpsSufrido > 0 ? h.health / this.dpsSufrido : 99;
    if (encima.length >= 2 && (v < 0.4 || segundos < 3.5) && this.rng.bool(this.mano.esquiva * 0.7)) {
      this.anda(this.hueco(b, this.ancla(), 12));
      return;
    }
    if (colado) return this.ataca(colado);
    if (this.aLaPuerta()) return;
    // El nigromante no viene: se queda detrás levantando esqueletos. Hay que ir.
    if (v > 0.5) {
      const nigro = b.reduce<Bicho | null>(
        (m, x) =>
          x.u.defId.includes('necromancer') && !x.quieto && x.d < 14 && dist(x.u.pos, this.ancla()) < 22 && (!m || x.d < m.d) ? x : m,
        null,
      );
      if (nigro) return this.ataca(nigro);
    }
    if (this.metido(b)) return;
    const objetivo = this.blanco(b, 3.5) ?? this.masCerca(b);
    if (objetivo) return this.ataca(objetivo);
    this.vuelve();
  }
}
