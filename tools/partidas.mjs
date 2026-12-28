/**
 * Juega partidas enteras con un jugador que imita a una persona, y dice cómo
 * de difícil es cada manera de jugar.
 *
 *   node tools/partidas.mjs --hero talon --plan rayo --seeds 4
 *   node tools/partidas.mjs --todo --seeds 5            los cuatro héroes, todos los planes
 *   node tools/partidas.mjs --todo --mano novata        otra persona a los mandos
 *   node tools/partidas.mjs --hero oracle --detalle     de dónde sale el daño y dónde se pierde
 *   node tools/partidas.mjs --todo --prueba idea.txt    con unos números cambiados sólo para medirlos
 *   node tools/partidas.mjs --todo --sinfin             hasta la 60 aunque se pierda, contando los que se cuelan
 *   node tools/partidas.mjs --hero talon --fuente DIR   con el juego que haya en DIR/src: una versión de antes
 *
 * El juego corre aquí dentro, sin navegador: ver `tools/partidas/motor.ts`. El
 * jugador está en `tools/partidas/jugador.ts` y sus planes de cartas en
 * `tools/partidas/planes.ts`.
 *
 * ## El criterio
 *
 * Una combinación de héroe y plan se juega con varias semillas y se clasifica
 * por cuántas gana la persona «normal»:
 *
 *   Fácil      gana 3 de cada 4 o más
 *   Medio      gana entre 2 de cada 5 y 3 de cada 4
 *   Difícil    gana alguna vez, menos de 2 de cada 5
 *   Imposible  no gana nunca
 *
 * Ganar o perder es un sí o un no, y con dos docenas de partidas manda más el
 * azar que lo que se está probando. Para comparar dos versiones del juego vale
 * mucho más `--sinfin`: se sigue jugando con vidas de prestado y se cuentan los
 * que se cuelan. Con doce o más, esa partida se habría perdido.
 */

import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync, appendFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { cpus } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CACHE = path.join(RAIZ, 'node_modules', '.cache', 'partidas');

const arg = (n, def) => {
  const i = process.argv.indexOf(`--${n}`);
  if (i < 0) return def;
  const v = process.argv[i + 1];
  return v === undefined || v.startsWith('--') ? true : v;
};

const HEROES = ['bulwark', 'oracle', 'talon', 'vesper'];
const PLANES_TODOS = ['fuegorayo', 'fuego', 'hielo', 'rayo', 'veneno', 'mezcla', 'reliquias', 'golpe', 'hechizo', 'aguante', 'azar'];

export const clase = (ganadas, jugadas) => {
  const p = ganadas / Math.max(1, jugadas);
  return p >= 0.75 ? 'Fácil' : p >= 0.4 ? 'Medio' : p > 0 ? 'Difícil' : 'Imposible';
};

/**
 * Cambios que se quieren medir sin tocar el juego: se aplican a la copia que se
 * empaqueta y a nada más. El fichero trae, por cada cambio,
 *
 *   @@@ src/gameplay/units.ts
 *   <<<<
 *   texto que hay
 *   ====
 *   texto que se prueba
 *   >>>>
 *
 * y cada texto viejo tiene que aparecer una sola vez, o no se mide nada.
 */
function cambiosDe(fichero, fuente) {
  const cambios = new Map();
  let suyo = null;
  let modo = '';
  let viejo = [];
  let nuevo = [];
  for (const l of readFileSync(fichero, 'utf8').split(/\r?\n/)) {
    if (!modo && l.startsWith('@@@ ')) {
      suyo = path.join(path.resolve(fuente), l.slice(4).trim());
      if (!cambios.has(suyo)) cambios.set(suyo, []);
    } else if (!modo && l === '<<<<') [modo, viejo, nuevo] = ['viejo', [], []];
    else if (modo === 'viejo' && l === '====') modo = 'nuevo';
    else if (modo === 'nuevo' && l === '>>>>') {
      cambios.get(suyo).push([viejo.join('\n'), nuevo.join('\n')]);
      modo = '';
    } else if (modo === 'viejo') viejo.push(l);
    else if (modo === 'nuevo') nuevo.push(l);
  }
  for (const [f, lista] of cambios) {
    let txt = readFileSync(f, 'utf8').replaceAll('\r\n', '\n');
    for (const [a, b] of lista) {
      if (txt.split(a).length !== 2) throw new Error(`${fichero}: en ${f} no aparece una sola vez:\n${a}`);
      txt = txt.replace(a, () => b);
    }
    cambios.set(f, txt);
  }
  return cambios;
}

/** Empaqueta el juego y el jugador en un fichero que Node pueda correr. */
export async function empaqueta(nombre = 'corre', prueba = undefined, fuente = RAIZ) {
  mkdirSync(CACHE, { recursive: true });
  const cambios = prueba ? cambiosDe(prueba, fuente) : new Map();
  const salida = path.join(CACHE, `${nombre}-${process.pid}.mjs`);
  // Dos megas por tanda, y se lanzan cientos: al acabar no queda ninguno.
  process.on('exit', () => rmSync(salida, { force: true }));
  await build({
    entryPoints: [path.join(RAIZ, 'tools', 'partidas', `${nombre}.ts`)],
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node22',
    outfile: salida,
    logLevel: 'warning',
    absWorkingDir: RAIZ,
    alias: { '@': path.join(path.resolve(fuente), 'src') },
    plugins: [
      {
        name: 'prueba',
        setup(b) {
          if (cambios.size === 0) return;
          b.onLoad({ filter: /\.ts$/ }, (a) =>
            cambios.has(path.normalize(a.path)) ? { contents: cambios.get(path.normalize(a.path)), loader: 'ts' } : undefined,
          );
        },
      },
    ],
  });
  return salida;
}

/** Reparte los encargos entre varios procesos, de uno en uno. */
export function reparte(fichero, encargos, manos, alAcabar) {
  const cola = [...encargos];
  const hechos = [];
  const obrero = () =>
    new Promise((ok, mal) => {
      const siguiente = () => {
        const e = cola.shift();
        if (!e) return ok();
        const hijo = spawn(process.execPath, ['--max-old-space-size=1500', fichero], {
          stdio: ['pipe', 'pipe', 'inherit'],
        });
        let txt = '';
        hijo.stdout.on('data', (d) => (txt += d));
        hijo.on('error', mal);
        hijo.on('close', (cod) => {
          if (cod !== 0) return mal(new Error(`la partida ${JSON.stringify(e)} ha fallado (${cod})`));
          const r = JSON.parse(txt.trim());
          hechos.push(r);
          alAcabar?.(r, hechos.length, encargos.length);
          siguiente();
        });
        hijo.stdin.end(JSON.stringify({ mapa: path.join(RAIZ, 'public', 'map', 'overlay.json'), encargos: [e] }));
      };
      siguiente();
    });
  return Promise.all(Array.from({ length: Math.min(manos, encargos.length) }, obrero)).then(() => hechos);
}

const media = (l) => l.reduce((s, x) => s + x, 0) / Math.max(1, l.length);
const col = (t, n) => String(t).padEnd(n);
const der = (t, n) => String(t).padStart(n);

function resumen(rs) {
  const grupos = new Map();
  for (const r of rs) {
    const k = `${r.heroe}|${r.plan}`;
    if (!grupos.has(k)) grupos.set(k, []);
    grupos.get(k).push(r);
  }
  const filas = [...grupos.entries()].sort();
  console.log(`\n${col('héroe', 9)}${col('plan', 11)}${der('gana', 7)}${der('oleada', 8)}${der('peor', 6)}${der('vidas', 7)}${der('muertes', 9)}  criterio`);
  for (const [k, l] of filas) {
    const [h, p] = k.split('|');
    const g = l.filter((r) => r.gana).length;
    console.log(
      `${col(h, 9)}${col(p, 11)}${der(`${g}/${l.length}`, 7)}${der(media(l.map((r) => r.oleada)).toFixed(1), 8)}` +
        `${der(Math.min(...l.map((r) => r.oleada)), 6)}${der(media(l.map((r) => r.vidas)).toFixed(1), 7)}` +
        `${der(media(l.map((r) => r.cuenta.muertes.length)).toFixed(1), 9)}  ${clase(g, l.length)}`,
    );
  }
  console.log('');
  for (const h of HEROES) {
    const l = rs.filter((r) => r.heroe === h);
    if (l.length === 0) continue;
    const g = l.filter((r) => r.gana).length;
    console.log(
      `${col(h, 9)} gana ${g} de ${l.length} (${Math.round((100 * g) / l.length)} %), oleada media ${media(l.map((r) => r.oleada)).toFixed(1)}`,
    );
  }
}

function detalle(rs) {
  for (const r of rs) {
    const c = r.cuenta;
    const total = Object.values(c.dano).reduce((s, x) => s + x, 0);
    const top = Object.entries(c.dano).sort((a, b) => b[1] - a[1]).slice(0, 9);
    console.log(`\n── ${r.heroe} · ${r.plan} · semilla ${r.semilla} · ${r.gana ? 'GANA' : `cae en la ${r.oleada}`} · nivel ${r.nivel} · ${r.minutos} min de juego`);
    console.log('  ', JSON.stringify(r.stats));
    console.log('   daño:', top.map(([k, v]) => `${k} ${Math.round((100 * v) / total)}%`).join(' · '));
    const porOleada = new Map();
    for (const f of c.fugas) porOleada.set(f.oleada, [...(porOleada.get(f.oleada) ?? []), `${f.vivo ? f.modo : 'muerto'}`]);
    console.log('   fugas:', [...porOleada].map(([o, l]) => `ol.${o}×${l.length}(${[...new Set(l)].join(',')})`).join(' ') || 'ninguna');
    console.log('   muertes:', c.muertes.map((m) => m.oleada).join(' ') || 'ninguna');
    console.log(`   pociones ${c.pociones} · invocaciones ${c.invocaciones} · parar el tiempo ${c.tiempos} · viajes a la tienda ${c.viajes} · fuera del puesto ${Math.round(c.segundosFuera)} s · ${Math.round(c.ordenes / r.minutos)} órdenes por minuto`);
    console.log('   evoluciones:', r.evoluciones.join(', ') || 'ninguna');
    const usa = [5, 10, 15, 20, 25, 30, 35, 40, 45, 50, 55, 60].filter((o) => c.posibles[o]);
    console.log('   arma en uso:', usa.map((o) => `ol.${o}: ${Math.round((100 * (c.golpes[o] ?? 0)) / c.posibles[o])} % (cola ${c.cola[o]})`).join(' · '));
    if (r.heroe === 'talon') {
      const por = [];
      for (let a = 1; a <= r.oleada; a += 5) {
        let n = 0, s = 0;
        for (let o = a; o < a + 5; o++) { n += c.cruce?.[o]?.[0] ?? 0; s += c.cruce?.[o]?.[1] ?? 0; }
        por.push(`${a}-${a + 4}: ${n ? Math.round((100 * s) / n) : 0}`);
      }
      console.log(`   en el cruce, % del tiempo: ${por.join(' · ')}`);
    }
    for (let a = 1; a <= r.oleada; a += 10) {
      const s = {};
      let n = 0;
      for (let o = a; o < a + 10; o++) for (const [k, v] of Object.entries(c.reparto?.[o] ?? {})) {
        s[k] = (s[k] ?? 0) + v;
        n += v;
      }
      const lista = Object.entries(s).sort((x, y) => y[1] - x[1]).map(([k, v]) => `${k} ${Math.round((100 * v) / n)}`);
      console.log(`   tiempo ol.${a}-${a + 9}: ${lista.join(' · ')}`);
    }
    const marcas = [10, 20, 30, 40, 50, 60].filter((o) => c.nivelPorOleada[o] !== undefined);
    console.log('   por oleada:', marcas.map((o) => `ol.${o}: nivel ${c.nivelPorOleada[o]}, oro ${c.oroPorOleada[o]}, vidas ${c.vidasPorOleada[o]}`).join(' · '));
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const heroes = arg('todo') || !arg('hero') ? HEROES : String(arg('hero')).split(',');
  const planes = arg('todo') || !arg('plan') ? PLANES_TODOS : String(arg('plan')).split(',');
  const semillas = Number(arg('seeds', 3));
  const desde = Number(arg('desde', 1));
  const mano = String(arg('mano', 'normal'));
  const puesto = arg('puesto', undefined);
  const hasta = arg('waves', undefined);
  const manos = Number(arg('procesos', Math.max(1, Math.min(6, cpus().length - 2))));
  const salida = arg('salida', undefined);

  const traza = arg('traza') ? String(arg('traza')).split('-').map(Number) : undefined;
  if (traza && traza.length === 1) traza.push(traza[0]);

  const ajustes = arg('ajustes') ? JSON.parse(String(arg('ajustes'))) : undefined;

  const encargos = [];
  // Por semilla primero: si se corta a medias, lo que hay es una muestra pareja.
  for (let s = 0; s < semillas; s++) {
    for (const plan of planes) {
      for (const heroe of heroes) {
        encargos.push({
          heroe, plan, mano, semilla: desde + s * 7, puesto, hasta: hasta ? Number(hasta) : undefined, traza, ajustes,
          sinfin: Boolean(arg('sinfin')),
        });
      }
    }
  }
  const fichero = await empaqueta('corre', arg('prueba'), arg('fuente'));
  if (salida) {
    mkdirSync(path.dirname(path.resolve(salida)), { recursive: true });
    writeFileSync(salida, '');
  }
  const t0 = Date.now();
  const rs = await reparte(fichero, encargos, manos, (r, n, total) => {
    if (salida) appendFileSync(salida, `${JSON.stringify(r)}\n`);
    if (!arg('callado')) {
      console.log(
        `${der(n, 4)}/${total} ${col(r.heroe, 8)} ${col(r.plan, 10)} s${col(r.semilla, 4)} ${r.gana ? 'GANA  ' : `cae ${r.oleada}`} vidas ${der(r.vidas, 2)} cuelan ${der(r.colados, 3)} nivel ${r.nivel} muertes ${r.cuenta.muertes.length} (${r.segundosReales} s)`,
      );
    }
  });
  if (traza) for (const r of rs) console.log(r.cuenta.traza.join('\n'));
  if (arg('detalle')) detalle(rs);
  resumen(rs);
  console.log(`\n${rs.length} partidas en ${Math.round((Date.now() - t0) / 1000)} s`);
}

export { resumen, detalle, HEROES, PLANES_TODOS, readFileSync, existsSync };
