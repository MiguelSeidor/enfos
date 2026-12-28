/**
 * El grito de Bulwark ata de verdad y la lluvia de Talon desnuda de verdad.
 *
 * Las dos cosas las decía el texto de la habilidad y no pasaban. Ver
 * `tools/partidas/promesas.ts`, que monta la escena sobre el terreno de la
 * partida y mira qué hacen los monstruos.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ejecuta } from './ejecuta.js';

test('las habilidades hacen lo que dice su texto', async () => {
  const { fallos } = await ejecuta('promesas');
  assert.deepEqual(fallos, []);
});
