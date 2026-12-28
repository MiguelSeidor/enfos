/**
 * Que ningún conjunto de colores se quede corto: un color por parte, escrito como
 * el servidor lo acepta, y un vestuario para cada héroe del juego.
 *
 * Lo corre `tests/colores.test.js`.
 */

import { HERO_KEYS, isSkin } from '@/net/protocol';
import { MUESTRAS, VESTUARIO, coloresDe, skinDe } from '@/units/skins';

const fallos: string[] = [];
const exige = (si: boolean, que: string): void => void (si || fallos.push(que));

for (const hero of HERO_KEYS) {
  const v = VESTUARIO[hero];
  if (!v) {
    fallos.push(`${hero} no tiene vestuario`);
    continue;
  }
  const celdas = v.partes.flatMap((p) => p.celdas.map(String));
  exige(new Set(celdas).size === celdas.length, `${hero}: una casilla en dos partes`);
  exige(v.conjuntos[0]?.skin === '', `${hero}: el primero es el original`);
  for (const c of v.conjuntos) {
    exige(isSkin(c.skin), `${hero}, ${c.nombre}: mal escrito`);
    exige(c.skin === '' || c.skin.split('.').length === v.partes.length, `${hero}, ${c.nombre}: no cuadra con sus partes`);
    exige(skinDe(coloresDe(hero, c.skin)) === c.skin, `${hero}, ${c.nombre}: no vuelve igual`);
  }
  for (const p of v.partes) exige(/^[0-9a-f]{6}$/.test(p.suyo), `${hero}, ${p.nombre}: color de serie`);
}
for (const m of MUESTRAS) exige(/^[0-9a-f]{6}$/.test(m), `muestra ${m}`);
for (const malo of ['<svg>', 'FFFFFF', '-.', '.', 'ffffff,000000', '-.-.-.-.-.-.-.-.-', 'ffffff\n', null, 3, ['-']]) {
  exige(!isSkin(malo), `deja pasar ${JSON.stringify(malo)}`);
}
console.log(JSON.stringify({ fallos, heroes: HERO_KEYS.length }));
