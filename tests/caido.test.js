import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ejecuta } from './ejecuta.js';

test('con el heroe caido la tienda de sabotaje sigue abierta, en solitario y en linea', async () => {
  const { fallos, hecho } = await ejecuta('caido');
  assert.deepEqual(fallos, []);
  assert.ok(hecho.solo.includes('sab.summon'));
  assert.equal(hecho['en linea'].length, 7);
});
