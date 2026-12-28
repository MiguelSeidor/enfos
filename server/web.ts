/**
 * La web que sirve el servidor de partidas: el juego ya construido. Owner: NET.
 *
 * Está abierta a cualquiera, así que aquí no se da nada por bueno: la dirección
 * puede venir mal escrita, pedir ficheros de fuera de la carpeta o llegar con
 * cabeceras inventadas, y ninguna de las tres cosas puede ni enseñar un fichero
 * que no toca ni tumbar las partidas de los demás.
 */

import type { IncomingMessage, ServerResponse } from 'node:http';
import { createReadStream, type Stats } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { extname, normalize, resolve, sep } from 'node:path';
import { pipeline } from 'node:stream';
import { promisify } from 'node:util';
import { gzip } from 'node:zlib';

const comprime = promisify(gzip);

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.webm': 'video/webm',
  '.mp4': 'video/mp4',
  '.mp3': 'audio/mpeg',
  '.ogg': 'audio/ogg',
  '.woff2': 'font/woff2',
  '.glb': 'model/gltf-binary',
  '.ktx2': 'image/ktx2',
  '.wasm': 'application/wasm',
};

/** Lo que encoge al comprimirlo. Una foto o un modelo ya vienen comprimidos. */
const ENCOGE = new Set(['.html', '.js', '.css', '.json', '.svg']);

/**
 * Lo que el navegador del jugador tiene permiso para hacer en esta página.
 *
 * Es la segunda barrera: si algún día se cuela texto de otro jugador en la
 * página, no podrá ejecutar nada, ni cargar nada de fuera, ni mandar a ninguna
 * parte la clave del asiento. `blob:` lo necesitan las texturas que vienen
 * dentro de los modelos, y los estilos en línea, los paneles del juego.
 */
const PERMISOS = [
  "default-src 'self'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "media-src 'self' data: blob:",
  "font-src 'self' data:",
  "connect-src 'self' data: blob:",
  "worker-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join('; ');

function cabeceras(req: IncomingMessage, res: ServerResponse): void {
  // Safari antiguo no entiende que 'self' incluye el ws:// de la misma web, así
  // que se le nombra. Un `host` con letras raras no llega a la cabecera.
  const host = /^[\w.:[\]-]+$/.test(req.headers.host ?? '') ? req.headers.host! : null;
  const segura = req.headers['x-forwarded-proto'] === 'https';
  res.setHeader(
    'content-security-policy',
    host ? PERMISOS.replace("connect-src 'self'", `connect-src 'self' ${segura ? 'wss' : 'ws'}://${host}`) : PERMISOS,
  );
  res.setHeader('x-content-type-options', 'nosniff');
  res.setHeader('x-frame-options', 'DENY');
  res.setHeader('referrer-policy', 'no-referrer');
  res.setHeader('cross-origin-opener-policy', 'same-origin');
  res.setHeader('permissions-policy', 'camera=(), microphone=(), geolocation=(), payment=(), usb=()');
  if (segura) res.setHeader('strict-transport-security', 'max-age=31536000');
}

function corta(res: ServerResponse, estado: number, texto = ''): void {
  res.writeHead(estado, { 'content-type': 'text/plain; charset=utf-8' }).end(texto);
}

/** `bytes=a-b`, un solo trozo, que es lo único que piden los reproductores. */
function trozoDe(range: string | undefined, largo: number): { a: number; b: number } | 'mal' | null {
  if (!range) return null;
  const m = /^bytes=(\d*)-(\d*)$/.exec(range);
  if (!m || (m[1] === '' && m[2] === '')) return null;
  const a = m[1] === '' ? Math.max(0, largo - Number(m[2])) : Number(m[1]);
  const b = m[1] === '' || m[2] === '' ? largo - 1 : Math.min(largo - 1, Number(m[2]));
  return a > b || a >= largo ? 'mal' : { a, b };
}

export function creaWeb(carpeta: string): (req: IncomingMessage, res: ServerResponse) => Promise<void> {
  const raiz = resolve(carpeta);
  /** Lo ya comprimido, para no comprimir lo mismo con cada visita. Son cuatro ficheros. */
  const encogidos = new Map<string, Buffer>();

  async function busca(ruta: string): Promise<{ fichero: string; info: Stats } | null> {
    const fichero = resolve(raiz, ruta);
    if (fichero !== raiz && !fichero.startsWith(raiz + sep)) return null;
    try {
      const info = await stat(fichero);
      return info.isFile() ? { fichero, info } : null;
    } catch {
      return null;
    }
  }

  return async (req, res) => {
    cabeceras(req, res);
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.setHeader('allow', 'GET, HEAD');
      return corta(res, 405);
    }
    let pathname: string;
    try {
      pathname = decodeURIComponent(new URL(req.url ?? '/', 'http://localhost').pathname);
    } catch {
      return corta(res, 400);
    }
    if (pathname === '/health') return corta(res, 200, 'ok');
    if (pathname.includes('\0')) return corta(res, 400);

    // Dos páginas: la portada en `/` y el juego en `/play/`. Una carpeta es el
    // `index.html` que tiene dentro.
    const rel = normalize(pathname).replace(/^[/\\]+/, '');
    const carpetaPedida = rel === '' || pathname.endsWith('/');
    let hallado = await busca(carpetaPedida ? `${rel}/index.html`.replace(/^[/\\]+/, '') : rel);
    // Lo que no existe cae en su página: bajo `/play`, el juego; el resto, la
    // portada. Mandar a la portada a quien vuelve a su partida se la quitaría.
    // Sólo si parece una página: a un modelo o a un `.js` que falta hay que
    // decirle que falta, no darle una página con otro nombre.
    if (!hallado && (carpetaPedida || extname(rel) === '')) {
      hallado = await busca(rel.startsWith('play') ? 'play/index.html' : 'index.html');
    }
    if (!hallado) return corta(res, 404, 'No está. Si falta todo, hay que construir el cliente: npm run build');

    const { fichero, info } = hallado;
    const tipo = extname(fichero).toLowerCase();
    res.setHeader('content-type', MIME[tipo] ?? 'application/octet-stream');
    // Lo de `assets/` lleva la versión en el nombre y no cambia nunca. Lo demás
    // conserva el nombre de una versión a otra: se pregunta siempre, y si es el
    // mismo se contesta con un 304 vacío.
    res.setHeader(
      'cache-control',
      fichero.startsWith(resolve(raiz, 'assets') + sep) ? 'public, max-age=31536000, immutable' : 'no-cache',
    );
    const etag = `"${info.size.toString(36)}-${Math.round(info.mtimeMs).toString(36)}"`;
    res.setHeader('etag', etag);
    if (req.headers['if-none-match'] === etag) {
      res.writeHead(304).end();
      return;
    }

    if (ENCOGE.has(tipo) && info.size > 1024 && /\bgzip\b/.test(String(req.headers['accept-encoding'] ?? ''))) {
      const clave = `${fichero}|${etag}`;
      let cuerpo = encogidos.get(clave);
      if (!cuerpo) {
        cuerpo = await comprime(await readFile(fichero));
        if (encogidos.size > 64) encogidos.clear();
        encogidos.set(clave, cuerpo);
      }
      res.setHeader('vary', 'accept-encoding');
      res.writeHead(200, { 'content-encoding': 'gzip', 'content-length': cuerpo.length });
      res.end(req.method === 'HEAD' ? undefined : cuerpo);
      return;
    }

    res.setHeader('accept-ranges', 'bytes');
    const trozo = trozoDe(req.headers.range, info.size);
    if (trozo === 'mal') {
      res.writeHead(416, { 'content-range': `bytes */${info.size}` }).end();
      return;
    }
    const { a, b } = trozo ?? { a: 0, b: info.size - 1 };
    res.writeHead(trozo ? 206 : 200, {
      'content-length': info.size === 0 ? 0 : b - a + 1,
      ...(trozo ? { 'content-range': `bytes ${a}-${b}/${info.size}` } : {}),
    });
    if (req.method === 'HEAD' || info.size === 0) {
      res.end();
      return;
    }
    // A trozos y no entero en memoria: cien personas pidiendo a la vez el vídeo
    // de la portada eran ochocientos megas. Y si se van a la mitad, se cierra.
    pipeline(createReadStream(fichero, { start: a, end: b }), res, () => {});
  };
}
