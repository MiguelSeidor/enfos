/**
 * ¿Juega Node la misma partida que el navegador?
 *
 * Todo lo que mide `tools/partidas.mjs` sale de correr el juego sin navegador.
 * Si aquí dentro algo fuera distinto --- una pared, una piedra, un orden de
 * módulos --- los resultados serían de otro juego. Esto juega la misma partida
 * en los dos sitios, con el mismo jugador, y compara una huella cada medio
 * minuto: posiciones, vidas, oro y el estado del azar.
 *
 * Con el servidor de desarrollo levantado:
 *   node tools/partidas/contraste.mjs --hero talon --minutos 20
 */

import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { GPU_ARGS } from '../landing-stage.mjs';
import { empaqueta } from '../partidas.mjs';

const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const arg = (n, def) => {
  const i = process.argv.indexOf(`--${n}`);
  return i < 0 ? def : process.argv[i + 1];
};
const URL_JUEGO = arg('url', 'http://127.0.0.1:5173/play/');
const heroes = String(arg('hero', 'talon')).split(',');
const plan = arg('plan', 'fuego');
const semilla = Number(arg('semilla', 4242));
const minutos = Number(arg('minutos', 20));
const TICS = Math.round(minutos * 60 * 30);
const CADA = 900;

const fichero = await empaqueta('contraste');

function enNode(e) {
  return new Promise((ok, mal) => {
    const hijo = spawn(process.execPath, [fichero], { stdio: ['pipe', 'pipe', 'inherit'] });
    let txt = '';
    hijo.stdout.on('data', (d) => (txt += d));
    hijo.on('close', (c) => (c === 0 ? ok(JSON.parse(txt)) : mal(new Error(`Node salió con ${c}`))));
    hijo.stdin.end(JSON.stringify({ ...e, mapa: path.join(RAIZ, 'public', 'map', 'overlay.json') }));
  });
}

async function enNavegador(e) {
  const browser = await chromium.launch({ headless: true, args: GPU_ARGS });
  try {
    const page = await browser.newPage({ viewport: { width: 640, height: 360 } });
    page.on('pageerror', (x) => console.log('  error en la página:', String(x).slice(0, 300)));
    await page.goto(`${URL_JUEGO}?seed=${e.semilla}&hero=${e.heroe}`, { waitUntil: 'domcontentloaded', timeout: 120000 });
    await page.waitForFunction(() => Boolean(window.__GAME__), null, { timeout: 120000 });
    await page.evaluate(async (x) => {
      const g = window.__GAME__;
      g.engine.setPaused(true);
      await g.startMatch(x.heroe);
      const [{ Jugador, MANOS }, { PLANES }, { juegaConHuellas }] = await Promise.all([
        import(/* @vite-ignore */ '/tools/partidas/jugador.ts'),
        import(/* @vite-ignore */ '/tools/partidas/planes.ts'),
        import(/* @vite-ignore */ '/tools/partidas/huella.ts'),
      ]);
      const G = g.gameplay;
      const mov = g.engine.modules.find((m) => m.terrain && typeof m.terrain.isWalkable === 'function');
      const p = {
        engine: g.engine,
        g: G,
        terrain: mov.terrain,
        hero: G.match.playerHero,
        manda: (cmd, dentroDe = 0) => G.commands.book(G.commands.nextTick + dentroDe, [{ slot: 0, cmd }]),
      };
      if (g.engine.tick !== 0) throw new Error(`la partida ya había empezado: tic ${g.engine.tick}`);
      const j = new Jugador(p, PLANES[x.plan], MANOS[x.mano], x.semilla, x.puesto);
      window.__CONTRASTE__ = (tics, cada) => juegaConHuellas(p, j, tics, cada);
    }, e);
    const out = [];
    for (let hechos = 0; hechos < e.tics; hechos += CADA) {
      out.push(...(await page.evaluate(([t, c]) => window.__CONTRASTE__(t, c), [CADA, CADA])));
    }
    return out;
  } finally {
    await browser.close();
  }
}

let mal = 0;
await Promise.all(
  heroes.map(async (heroe) => {
    const e = { heroe, plan, mano: 'normal', semilla, puesto: heroe === 'talon' ? 'tronco' : 'bajada', tics: TICS, cada: CADA };
    const [a, b] = await Promise.all([enNode(e), enNavegador(e)]);
    const i = a.findIndex((x, k) => x !== b[k]);
    if (i < 0) console.log(`BIEN  ${heroe}: ${a.length} huellas iguales, hasta ${a.at(-1)}`);
    else {
      mal++;
      console.log(`MAL   ${heroe}: se separan en la huella ${i}\n  node       ${a[i]}\n  navegador  ${b[i]}`);
      if (i > 0) console.log(`  la anterior, igual: ${a[i - 1]}`);
    }
  }),
);
process.exit(mal ? 1 : 0);
