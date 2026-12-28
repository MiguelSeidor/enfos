/**
 * Equipo contra equipo: los héroes pueden pegarse con los del otro lado.
 *
 * Ver `tools/partidas/duelo.ts`, que lanza todo lo que tiene cada héroe en una
 * partida de 2 contra 2.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ejecuta } from './ejecuta.js';

test('un héroe hace daño a los héroes rivales con todo lo que tiene, y nunca a los suyos', async () => {
  const { fallos, tabla, llega, vuelve } = await ejecuta('duelo');
  assert.deepEqual(fallos, []);
  assert.equal(Object.keys(tabla).length, 8);
  assert.ok(llega > 0);
  assert.ok(vuelve > 0);
});
