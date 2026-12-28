/**
 * Pinta las casillas de la paleta de un personaje con los colores elegidos.
 *
 * Cada casilla es un degradado, y ese degradado es el sombreado que le dio quien
 * dibujó el personaje. Así que no se rellena de un color liso: se cambia el tono y
 * se conserva cuánto se aparta cada punto de la luz media de la casilla. La media
 * es la de los puntos que el cuerpo usa de verdad, para que el color que se elige
 * sea el que se ve.
 *
 * Se trabaja en OKLab porque ahí «igual de claro» lo es también a la vista: en HSL
 * un amarillo y un azul con el mismo número salen uno chillón y otro negro.
 */

import * as THREE from 'three';
import type { AuthoredCharacter } from '../build/authoredCharacter';
import { VESTUARIO, coloresDe, skinDe } from '../skins';

const COLUMNAS = 8;
const FILAS = 4;
/** Lo que se conserva del claroscuro. */
const RELIEVE = 0.92;

type Lab = [number, number, number];

const aLineal = (c: number): number => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const aPantalla = (c: number): number =>
  Math.round(255 * Math.min(1, Math.max(0, c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055)));

function aLab(r255: number, g255: number, b255: number): Lab {
  const r = aLineal(r255 / 255);
  const g = aLineal(g255 / 255);
  const b = aLineal(b255 / 255);
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}

function aRgb([L, A, B]: Lab): [number, number, number] {
  const l = (L + 0.3963377774 * A + 0.2158037573 * B) ** 3;
  const m = (L - 0.1055613458 * A - 0.0638541728 * B) ** 3;
  const s = (L - 0.0894841775 * A - 1.291485548 * B) ** 3;
  return [
    aPantalla(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s),
    aPantalla(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s),
    aPantalla(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s),
  ];
}

const texturas = new Map<string, THREE.Texture>();
const originales = new Map<string, { px: Uint8ClampedArray; luces: Map<number, number> }>();
const materiales = new Map<string, THREE.Material[]>();

/** La luz media de lo que el cuerpo usa de cada casilla. */
function lucesUsadas(source: AuthoredCharacter, px: Uint8ClampedArray, w: number, h: number): Map<number, number> {
  const uv = source.mesh.geometry.getAttribute('uv');
  const suma = new Map<number, [number, number]>();
  for (let i = 0; i < uv.count; i++) {
    const u = Math.min(0.9999, Math.max(0, uv.getX(i)));
    const v = Math.min(0.9999, Math.max(0, uv.getY(i)));
    const celda = Math.floor(v * FILAS) * COLUMNAS + Math.floor(u * COLUMNAS);
    const o = (Math.floor(v * h) * w + Math.floor(u * w)) * 4;
    const s = suma.get(celda) ?? [0, 0];
    s[0] += aLab(px[o]!, px[o + 1]!, px[o + 2]!)[0];
    s[1]++;
    suma.set(celda, s);
  }
  return new Map([...suma].map(([c, [t, n]]) => [c, t / n]));
}

/** La paleta del héroe con esos colores, o la suya si no hay ninguno. */
export function paletaPintada(hero: string, skin: string, source: AuthoredCharacter): THREE.Texture | null {
  const base = (source.materials[0] as THREE.MeshStandardMaterial | undefined)?.map ?? null;
  const colores = coloresDe(hero, skin);
  const clave = skinDe(colores);
  if (!base?.image || clave === '') return base;
  const id = `${hero}|${clave}`;
  const hecha = texturas.get(id);
  if (hecha) return hecha;

  const imagen = base.image as CanvasImageSource & { width: number; height: number };
  const w = imagen.width;
  const h = imagen.height;
  const lienzo = document.createElement('canvas');
  lienzo.width = w;
  lienzo.height = h;
  const g = lienzo.getContext('2d');
  if (!g) return base;
  let original = originales.get(hero);
  if (!original) {
    g.drawImage(imagen, 0, 0);
    const { data } = g.getImageData(0, 0, w, h);
    original = { px: data, luces: lucesUsadas(source, data, w, h) };
    originales.set(hero, original);
  }
  const { luces } = original;
  const datos = new ImageData(new Uint8ClampedArray(original.px), w, h);
  const px = datos.data;
  const cw = w / COLUMNAS;
  const ch = h / FILAS;

  VESTUARIO[hero]!.partes.forEach((parte, i) => {
    const color = colores[i];
    if (!color) return;
    const n = parseInt(color, 16);
    const [L, A, B] = aLab(n >> 16, (n >> 8) & 255, n & 255);
    // Ni negro cerrado ni blanco puro: el sombreado necesita sitio a los dos lados.
    const centro = Math.min(0.9, Math.max(0.24, L));
    for (const [fila, columna] of parte.celdas) {
      const media = luces.get(fila * COLUMNAS + columna);
      if (media === undefined) continue;
      for (let y = fila * ch; y < (fila + 1) * ch; y++) {
        // Las filas son casi lisas: el punto igual al de al lado se copia.
        let antes = -1;
        for (let x = columna * cw; x < (columna + 1) * cw; x++) {
          const o = (y * w + x) * 4;
          const este = (px[o]! << 16) | (px[o + 1]! << 8) | px[o + 2]!;
          if (este === antes) {
            px[o] = px[o - 4]!;
            px[o + 1] = px[o - 3]!;
            px[o + 2] = px[o - 2]!;
            continue;
          }
          antes = este;
          const luz = aLab(px[o]!, px[o + 1]!, px[o + 2]!)[0];
          const nueva = Math.min(0.98, Math.max(0.05, centro + (luz - media) * RELIEVE));
          // En lo muy oscuro y lo muy claro no cabe tanto color.
          const viveza = Math.min(1, nueva / centro, (1.02 - nueva) / (1.02 - centro));
          const [r, v, b] = aRgb([nueva, A * viveza, B * viveza]);
          px[o] = r;
          px[o + 1] = v;
          px[o + 2] = b;
        }
      }
    }
  });
  g.putImageData(datos, 0, 0);

  const textura = new THREE.CanvasTexture(lienzo);
  textura.flipY = base.flipY;
  textura.colorSpace = base.colorSpace;
  textura.wrapS = base.wrapS;
  textura.wrapT = base.wrapT;
  textura.minFilter = base.minFilter;
  textura.magFilter = base.magFilter;
  textura.anisotropy = base.anisotropy;
  textura.channel = base.channel;
  texturas.set(id, textura);
  return textura;
}

/** Los materiales del campo con esa paleta. Los comparten los héroes iguales. */
export function materialesPintados(hero: string, skin: string, source: AuthoredCharacter): THREE.Material[] {
  const mapa = paletaPintada(hero, skin, source);
  const base = (source.materials[0] as THREE.MeshStandardMaterial | undefined)?.map ?? null;
  if (!mapa || mapa === base) return source.materials;
  const id = `${hero}|${skinDe(coloresDe(hero, skin))}`;
  let hechos = materiales.get(id);
  if (!hechos) {
    hechos = source.materials.map((m) => {
      const copia = m.clone() as THREE.MeshStandardMaterial;
      // `clone` no se lleva los retoques del sombreado.
      copia.onBeforeCompile = m.onBeforeCompile;
      if (copia.map === base) copia.map = mapa;
      return copia;
    });
    materiales.set(id, hechos);
  }
  return hechos;
}

/**
 * Suelta las paletas que se probaron hace más tiempo, menos las del campo.
 *
 * Arrastrar por el selector libre pasa por cientos de colores, y cada paleta son
 * cuatro megas en la tarjeta gráfica.
 */
export function olvidaPaletas(quedan: number): void {
  for (const [id, textura] of texturas) {
    if (texturas.size <= quedan) return;
    if (materiales.has(id)) continue;
    textura.dispose();
    texturas.delete(id);
  }
}
