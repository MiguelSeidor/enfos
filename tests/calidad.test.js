/**
 * El ajuste automático de la calidad gráfica: baja cuando hace falta, vuelve
 * cuando sobra, y no estropea la imagen si bajarla no arregla nada.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LADDER, QualityGovernor, isTier } from '../src/render/governor.ts';

/**
 * Juega `segundos` con un equipo que tarda `coste(escalón)` ms por imagen y
 * devuelve por dónde ha ido pasando.
 */
function juega(gob, segundos, coste) {
  const pasos = [];
  let t = 0;
  while (t < segundos) {
    const dt = coste(gob.rung, t) / 1000;
    t += dt;
    const nuevo = gob.step(dt);
    if (nuevo) pasos.push({ t, tier: nuevo.tier, scale: nuevo.scale });
  }
  return pasos;
}

const PANTALLA = 1000 / 60;
const conPantalla = (ms) => Math.max(PANTALLA, ms);

test('un equipo al que le sobra se queda donde el jugador lo puso', () => {
  for (const tier of ['low', 'medium', 'high', 'ultra']) {
    const g = new QualityGovernor(tier);
    assert.deepEqual(juega(g, 120, () => PANTALLA), []);
    assert.equal(g.rung.tier, tier);
    assert.equal(g.rung.scale, 1);
  }
});

test('si no llega baja, y cuando el campo se vacía vuelve a lo elegido sin pasarse', () => {
  const g = new QualityGovernor('high');
  const pesada = { low: 13, medium: 21, high: 30, ultra: 44 };
  const baja = juega(g, 30, (r) => conPantalla(pesada[r.tier] * r.scale));
  assert.equal(g.rung.tier, 'medium');
  assert.equal(baja.length, 1);
  const vuelve = juega(g, 120, () => PANTALLA);
  assert.equal(g.rung.tier, 'high');
  assert.equal(vuelve.length, 1);
});

test('no sube y baja sin parar', () => {
  const g = new QualityGovernor('ultra');
  const equipo = { low: 9, medium: 12, high: 26, ultra: 40 };
  const pasos = juega(g, 600, (r) => conPantalla(equipo[r.tier] * r.scale));
  // Cada intento de volver a subir que falla espera más que el anterior.
  assert.ok(pasos.length <= 14, `${pasos.length} cambios en diez minutos`);
  assert.equal(g.rung.tier, 'medium');
});

test('en baja y aún lento dibuja menos píxeles en vez de rendirse', () => {
  const g = new QualityGovernor('medium');
  juega(g, 60, (r) => conPantalla((r.tier === 'low' ? 30 : 55) * r.scale * r.scale));
  assert.equal(g.rung.tier, 'low');
  assert.ok(g.rung.scale < 1);
});

test('si bajar no arregla nada, devuelve la calidad y deja de insistir', () => {
  // El navegador ahorrando energía: 30 por segundo se dibuje lo que se dibuje.
  const g = new QualityGovernor('ultra');
  const pasos = juega(g, 100, () => 1000 / 30);
  assert.equal(g.rung.tier, 'ultra');
  assert.deepEqual(pasos.map((p) => p.tier), ['high', 'medium', 'ultra']);
  assert.ok(pasos.at(-1).t < 16, `tarda ${pasos.at(-1).t.toFixed(1)} s en darse cuenta`);
});

test('elegir a mano perdona los castigos y empieza desde ahí', () => {
  const g = new QualityGovernor('high');
  juega(g, 20, (r) => (r.tier === 'high' ? 30 : PANTALLA));
  assert.equal(g.rung.tier, 'medium');
  assert.equal(g.choose('high').tier, 'high');
  assert.equal(g.requested, 'high');
  assert.deepEqual(juega(g, 20, () => PANTALLA), []);
});

test('apagado no toca nada', () => {
  const g = new QualityGovernor('ultra');
  g.enabled = false;
  assert.deepEqual(juega(g, 60, () => 80), []);
  assert.equal(g.rung.tier, 'ultra');
});

test('en pausa no cuenta el tiempo', () => {
  const g = new QualityGovernor('ultra');
  for (let i = 0; i < 1000; i++) assert.equal(g.step(0), null);
  assert.equal(g.rung.tier, 'ultra');
});

test('sólo valen los niveles que existen', () => {
  for (const malo of ['Ultra', '', null, undefined, 3, 'constructor', '__proto__']) assert.equal(isTier(malo), false);
  for (const { tier } of LADDER) assert.equal(isTier(tier), true);
});
