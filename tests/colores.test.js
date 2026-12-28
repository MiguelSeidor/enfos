/** Los conjuntos de colores de los héroes. Lo que mira está en `tools/partidas/colores.ts`. */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ejecuta } from './ejecuta.js';

test('cada héroe tiene sus colores bien escritos', async () => {
  const { fallos, heroes } = await ejecuta('colores');
  assert.deepEqual(fallos, []);
  assert.ok(heroes >= 4);
});
