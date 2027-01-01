/**
 * El ajuste automático de la calidad gráfica: baja cuando hace falta, vuelve
 * cuando sobra, y no estropea la imagen si bajarla no arregla nada.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LADDER, QualityGovernor, isTier } from '../src/render/governor.ts';
import { graphicsKind, shortName } from '../src/render/hardware.ts';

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
  let enMedia = 0;
  const pasos = juega(g, 600, (r) => {
    const ms = conPantalla(equipo[r.tier] * r.scale);
    if (r.tier === 'medium') enMedia += ms / 1000;
    return ms;
  });
  // Cada intento de volver a subir que falla espera más que el anterior.
  assert.ok(pasos.length <= 14, `${pasos.length} cambios en diez minutos`);
  assert.ok(enMedia > 560, `sólo ${enMedia.toFixed(0)} s de 600 donde va bien`);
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

test('en un equipo muy justo se llega pronto a algo jugable', () => {
  // Una integrada básica que empieza en alta: unas ocho imágenes por segundo.
  const g = new QualityGovernor('high');
  const coste = { low: 34, medium: 75, high: 125, ultra: 200 };
  const pasos = juega(g, 60, (r) => conPantalla(coste[r.tier] * r.scale * r.scale));
  const bien = pasos.find((p) => coste[p.tier] * p.scale * p.scale < 1000 / 45);
  assert.ok(bien && bien.t < 13, `tarda ${bien?.t.toFixed(1)} s`);
  assert.equal(g.rung.tier, 'low');
});

test('reconoce qué tarjeta hay debajo', () => {
  const casos = {
    'ANGLE (Intel, Intel(R) UHD Graphics 620 (0x00005917) Direct3D11 vs_5_0 ps_5_0, D3D11)': ['basic', 'Intel UHD Graphics 620'],
    'ANGLE (Intel, Intel(R) HD Graphics 4000 Direct3D11 vs_5_0 ps_5_0, D3D11)': ['basic', 'Intel HD Graphics 4000'],
    'ANGLE (Intel, Intel(R) Iris(R) Xe Graphics (0x00009A49) Direct3D11 vs_5_0 ps_5_0, D3D11)': ['integrated', 'Intel Iris Xe Graphics'],
    'ANGLE (Intel, Intel(R) Arc(TM) A750 Graphics (0x000056A1) Direct3D11 vs_5_0 ps_5_0, D3D11)': ['other', 'Intel Arc A750 Graphics'],
    'ANGLE (AMD, AMD Radeon(TM) Graphics (0x00001636) Direct3D11 vs_5_0 ps_5_0, D3D11)': ['integrated', 'AMD Radeon Graphics'],
    'ANGLE (AMD, AMD Radeon(TM) Vega 8 Graphics (0x000015D8) Direct3D11 vs_5_0 ps_5_0, D3D11)': ['integrated', 'AMD Radeon Vega 8 Graphics'],
    'ANGLE (AMD, AMD Radeon RX 6600 (0x000073FF) Direct3D11 vs_5_0 ps_5_0, D3D11)': ['other', 'AMD Radeon RX 6600'],
    'ANGLE (NVIDIA, NVIDIA GeForce GTX 970 (0x000013C2) Direct3D11 vs_5_0 ps_5_0, D3D11)': ['other', 'NVIDIA GeForce GTX 970'],
    'ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero) (0x0000C0DE)), SwiftShader driver)': ['software', null],
    'ANGLE (Microsoft, Microsoft Basic Render Driver (0x0000008C) Direct3D11 vs_5_0 ps_5_0, D3D11)': ['software', null],
    'ANGLE (Apple, ANGLE Metal Renderer: Apple M1, Unspecified Version)': ['other', 'Apple M1'],
    'Adreno (TM) 650': ['other', 'Adreno 650'],
    '': ['other', ''],
  };
  for (const [texto, [clase, nombre]] of Object.entries(casos)) {
    assert.equal(graphicsKind(texto), clase, texto);
    if (nombre !== null) assert.equal(shortName(texto), nombre);
  }
});
