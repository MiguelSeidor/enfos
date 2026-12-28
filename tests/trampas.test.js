/**
 * Nadie gana nada escribiéndose las órdenes a mano, ni deja a los demás
 * esperando para siempre.
 *
 * Ver `tools/partidas/trampas.ts` y `tools/partidas/espera.ts`, que lo prueban
 * en partidas de verdad.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ejecuta } from './ejecuta.js';

test('lo que manda un jugador no estropea la partida de los demás', { concurrency: true }, async (t) => {
  await Promise.all([
    t.test('las órdenes falsificadas no dan oro, ni rompen números, ni cuelgan la partida', async () => {
      const { fallos, probadas } = await ejecuta('trampas');
      assert.ok(probadas > 200);
      assert.deepEqual(fallos, []);
    }),
    t.test('quien no elige carta no deja la partida parada para siempre', async () => {
      const { fallos } = await ejecuta('espera');
      assert.deepEqual(fallos, []);
    }),
  ]);
});
