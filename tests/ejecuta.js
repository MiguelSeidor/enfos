/**
 * Empaquetar un fichero de `tools/partidas`, ejecutarlo y leer lo que dice.
 *
 * El nombre no acaba en `.test.js` a propósito: no es una prueba, es
 * lo que comparten las que juegan una partida de verdad.
 */

import { execFile } from 'node:child_process';
import { rmSync } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { build } from 'esbuild';

const corre = promisify(execFile);

/** `mas`: lo que ese fichero pida detrás del mapa. */
export async function ejecuta(nombre, ...mas) {
  const raiz = path.resolve(import.meta.dirname, '..');
  const salida = path.join(raiz, 'node_modules', '.cache', 'partidas', `${[nombre, ...mas].join('-')}-${process.pid}.mjs`);
  await build({
    entryPoints: [path.join(raiz, 'tools', 'partidas', `${nombre}.ts`)],
    bundle: true,
    platform: 'node',
    format: 'esm',
    outfile: salida,
    alias: { '@': path.join(raiz, 'src') },
    logLevel: 'error',
  });
  try {
    const mapa = path.join(raiz, 'public', 'map', 'overlay.json');
    const { stdout } = await corre(process.execPath, [salida, mapa, ...mas.map(String)], { encoding: 'utf8', timeout: 90_000 });
    return JSON.parse(stdout);
  } finally {
    rmSync(salida, { force: true });
  }
}
