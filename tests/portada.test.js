/**
 * Que la portada y el README cuenten el juego que hay: si cambia el número de
 * cartas o la espera al convocar, esto falla hasta que se cambien allí también.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { ejecuta } from './ejecuta.js';

const raiz = path.resolve(import.meta.dirname, '..');
const portada = readFileSync(path.join(raiz, 'index.html'), 'utf8').replace(/\s+/g, ' ');
// En la carpeta que se publica ya está en su sitio.
const aqui = path.join(raiz, 'tools', 'README.publico.md');
const readme = readFileSync(existsSync(aqui) ? aqui : path.join(raiz, 'README.md'), 'utf8').replace(/\s+/g, ' ');

test('las cifras de la portada y del README son las del juego', async () => {
  const j = await ejecuta('portada');
  assert.deepEqual([j.cartas, j.evoluciones, j.oleadas], [84, 59, 60], 'han cambiado: hay que reescribirlas en los dos sitios');
  assert.match(portada, /Ochenta y cuatro cartas/);
  assert.match(portada, /cincuenta y nueve evoluciones/);
  assert.match(portada, /Sesenta oleadas/);
  assert.ok(readme.includes(`${j.cartas} cartas`) && readme.includes(`${j.evoluciones} evoluciones`));
  assert.ok(readme.includes(`${j.espera} segundos`), 'la espera al convocar');
  for (const h of j.heroes) {
    const nombre = h[0].toUpperCase() + h.slice(1);
    assert.ok(portada.includes(nombre) && readme.includes(nombre), nombre);
  }
});

test('todas las imágenes de la portada existen', () => {
  const pedidas = new Set([...portada.matchAll(/\/(landing\/[\w-]+\.(?:jpg|webm|png))/g)].map((m) => m[1]));
  assert.ok(pedidas.size > 10);
  for (const f of pedidas) assert.ok(existsSync(path.join(raiz, 'public', f)), f);
});
