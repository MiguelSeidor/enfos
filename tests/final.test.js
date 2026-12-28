/**
 * Cómo acaba una partida y cada cuánto se convoca. Ver `tools/partidas/final.ts`.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ejecuta } from './ejecuta.js';

test('se gana sin nadie en pie, la prórroga se dobla y convocar tiene espera', async () => {
  const { fallos, prorroga, ganador } = await ejecuta('final');
  assert.deepEqual(fallos, []);
  assert.ok(prorroga.length >= 5, `sólo se han visto ${prorroga.length} oleadas`);
  assert.equal(ganador, 0);
});

test('nadie se queda empujando un escalón, y de cualquier sitio se sale', async () => {
  const [escalones, normales, generales] = await Promise.all([
    ejecuta('escalones'),
    ejecuta('salen'),
    ejecuta('salen', 'general'),
  ]);
  assert.ok(escalones.sueltos > 200);
  assert.deepEqual(escalones.parados, []);
  assert.ok(normales.sueltos > 600);
  assert.deepEqual(normales.encerrados, []);
  assert.deepEqual(generales.encerrados, []);
});
