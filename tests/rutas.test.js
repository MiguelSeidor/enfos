/**
 * Nadie se queda clavado contra una pared.
 *
 * Desde cualquier sitio que se pueda pisar y del que haya salida, el buscador
 * de caminos tiene que saber llegar a la fuente y al cruce de arriba, y el
 * héroe tiene que recorrer esa ruta sin pararse. Se prueba sobre el terreno de
 * verdad.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ejecuta } from './ejecuta.js';

test('desde cualquier sitio pisable hay camino a la fuente y al cruce', async () => {
  const r = await ejecuta('salidas', 3);
  assert.ok(r.probados > 1500, `sólo se han probado ${r.probados}`);
  assert.equal(r.malos, 0, `sin camino desde ${JSON.stringify(r.ejemplos)}`);
});

test('el héroe recorre la ruta entera sin quedarse contra un escalón', async () => {
  const r = await ejecuta('andar', 6);
  assert.ok(r.probados > 400, `sólo se han probado ${r.probados}`);
  assert.equal(r.malos, 0, `se queda desde ${JSON.stringify(r.ejemplos)}`);
});

test('pinchar en el suelo es ir recto, y pinchar en la piedra no para el juego', async () => {
  const r = await ejecuta('rectas', 800);
  assert.ok(r.rectas > 200 && r.piedra > 200, `se han probado ${r.rectas} y ${r.piedra}`);
  assert.equal(r.torcidas, 0, `torcidas: ${JSON.stringify(r.ejemplos)}`);
  assert.ok(r.parones <= 2, `parones: ${JSON.stringify(r.ejemplos)}`);
  assert.ok(r.busquedasPorOrden < 1.5, `busca camino ${r.busquedasPorOrden} veces por orden`);
});
