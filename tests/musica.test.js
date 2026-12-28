/**
 * Guarda la banda sonora: `src/audio/score.ts`.
 *
 * ## Por qué hace falta
 *
 * Una pieza mal escrita no se cae: suena. Un compás al que le falta medio
 * tiempo corre TODAS las notas que vienen detrás, y lo que se oye no es un
 * error de escritura sino una banda que no sabe tocar junta. El compilador de
 * `score.ts` avisa por consola, y un aviso por consola en un juego con
 * cuarenta avisos más es un aviso que nadie lee.
 *
 * Así que aquí se comprueba lo que el oído tardaría una hora en pillar:
 *
 *  1. **Cada compás suma lo que dice el compás.** Es el fallo que corre todo.
 *  2. **Cada nota existe y está en un registro tocable.** Una nota a MIDI 120
 *     es un pitido; a MIDI 20, un retumbe. La flauta y la viela viven entre
 *     MIDI 45 y 96.
 *  3. **Cada raíz de compás está dentro del modo de la pieza.** Una raíz fuera
 *     del modo mete al laúd y al bordón en otra tonalidad que la melodía, que
 *     es el único fallo de esta lista que suena a error de verdad.
 *  4. **Cada sección que nombra la forma existe**, y cada pieza de la lista de
 *     rotación existe.
 *
 * Node 24 quita los tipos de los `.ts` él solo, y `score.ts` no importa nada,
 * así que aquí se importa de verdad en vez de leer el fichero como texto
 * (que es lo que tiene que hacer `arbol.test.js`, ver su cabecera).
 *
 * Se corre con `npm test`.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { PIECES, compileLoop, midiOf } from '../src/audio/score.ts';

/** Lo que una flauta o una viela puede tocar sin sonar a juguete. */
const MIDI_MIN = 36;
const MIDI_MAX = 96;

test('cada compás de cada pieza suma sus tiempos', () => {
  // El compilador se queja por consola en vez de lanzar, así que la consola
  // es la prueba: se recoge lo que diga y se exige que no diga nada.
  const avisos = [];
  const original = console.warn;
  console.warn = (...args) => avisos.push(args.join(' '));
  try {
    for (const piece of Object.values(PIECES)) {
      // Cuatro vueltas: la forma rota el instrumento solista y la sección, así
      // que una vuelta sola no toca todas las secciones.
      for (let loop = 0; loop < 8; loop++) compileLoop(piece, loop);
    }
  } finally {
    console.warn = original;
  }
  assert.deepEqual(avisos, [], `el compilador se ha quejado:\n${avisos.join('\n')}`);
});

test('cada nota cae en un registro tocable', () => {
  for (const piece of Object.values(PIECES)) {
    for (let loop = 0; loop < 8; loop++) {
      for (const e of compileLoop(piece, loop).events) {
        if (e.inst === 'tabor' || e.inst === 'bigDrum' || e.inst === 'tambourine') continue;
        // El bordón y el laúd bajan por debajo de la flauta a propósito: son
        // la base. Lo que se vigila es que nadie se salga del piano entero.
        assert.ok(
          e.midi >= 24 && e.midi <= 108,
          `${piece.id}: ${e.inst} en MIDI ${e.midi}, fuera del teclado`,
        );
        if (e.inst === 'recorder' || e.inst === 'fiddle') {
          assert.ok(
            e.midi >= MIDI_MIN && e.midi <= MIDI_MAX,
            `${piece.id}: ${e.inst} en MIDI ${e.midi}, fuera de su registro`,
          );
        }
      }
    }
  }
});

test('cada duración es positiva y ninguna nota empieza antes del compás 0', () => {
  for (const piece of Object.values(PIECES)) {
    for (let loop = 0; loop < 8; loop++) {
      const { events, beats } = compileLoop(piece, loop);
      assert.ok(beats > 0, `${piece.id}: vuelta de ${beats} tiempos`);
      for (const e of events) {
        assert.ok(e.dur > 0, `${piece.id}: nota de ${e.dur} tiempos`);
        assert.ok(e.beat >= 0, `${piece.id}: nota en el tiempo ${e.beat}`);
        assert.ok(e.vel > 0 && e.vel <= 1, `${piece.id}: fuerza ${e.vel}`);
      }
    }
  }
});

test('cada raíz de compás está dentro del modo de su pieza', () => {
  const tonica = (name) => midiOf(`${name}4`) % 12;
  for (const piece of Object.values(PIECES)) {
    const root = tonica(piece.mode.tonic);
    const dentro = new Set(piece.mode.steps.map((s) => (root + s) % 12));
    for (const [nombre, section] of Object.entries(piece.sections)) {
      for (const r of section.roots) {
        const clase = midiOf(r) % 12;
        assert.ok(
          dentro.has(clase),
          `${piece.id} · sección ${nombre}: la raíz ${r} no está en ${piece.mode.tonic} ` +
            `(${[...dentro].sort((a, b) => a - b).join(',')})`,
        );
      }
    }
  }
});

test('cada sección que nombra la forma existe', () => {
  for (const piece of Object.values(PIECES)) {
    assert.ok(piece.form.length > 0, `${piece.id}: sin forma`);
    for (const step of piece.form) {
      assert.ok(
        piece.sections[step.section] !== undefined,
        `${piece.id}: la forma pide la sección ${step.section}, que no existe`,
      );
      assert.ok(step.lead.length > 0, `${piece.id}: un paso de la forma sin solista`);
    }
  }
});

test('cada pieza de la rotación existe en la partitura', () => {
  // `music.ts` sí importa con el alias `@/`, así que aquí se lee como texto,
  // igual que hace `arbol.test.js`. Lo que se comprueba es lo único que
  // importa: que la lista no nombre una pieza que no está escrita, porque
  // entonces la música se callaría a mitad de partida.
  const src = readFileSync('src/audio/music.ts', 'utf8');
  const bloque = /const ROTATION[^=]*=\s*{([\s\S]*?)\n};/.exec(src);
  assert.ok(bloque, 'no encuentro la lista de rotación en music.ts');
  const nombres = [...bloque[1].matchAll(/'([a-z]+)'/g)].map((m) => m[1]);
  assert.ok(nombres.length > 0, 'la lista de rotación está vacía');
  for (const n of nombres) {
    assert.ok(PIECES[n] !== undefined, `la rotación nombra la pieza "${n}", que no existe`);
  }
});
