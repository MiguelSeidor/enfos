/**
 * Lo que conjura un jugador nace donde se pisa y pelea para él.
 *
 * Ver `tools/partidas/conjuros.ts`, que conjura por todo el mapa en una partida
 * de verdad.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ejecuta } from './ejecuta.js';

test('los conjurados nacen en suelo firme, son de su bando y nadie anda hacia atrás', async () => {
  const { fallos, riscos, conjurados, prole, crias } = await ejecuta('conjuros');
  assert.ok(riscos > 25, `sólo se ha señalado piedra ${riscos} veces`);
  assert.ok(conjurados > 2000);
  assert.ok(prole > 0);
  assert.ok(crias > 80, `los nigromantes enemigos sólo levantan ${crias}`);
  assert.deepEqual(fallos, []);
});
