/**
 * Con qué tarjeta gráfica se está dibujando, para empezar con una calidad que
 * aguante.
 *
 * Todo ordenador empezaba en «Alta», que es lo que pide una tarjeta dedicada:
 * en un portátil sin ella eran menos de diez imágenes por segundo hasta que el
 * ajuste automático terminaba de bajar. Sin nada del navegador, para poder
 * probarlo: `tests/calidad.test.js`.
 */

export type GraphicsKind =
  /** Dibuja el procesador: la aceleración está apagada o falta el controlador. */
  | 'software'
  /** Integrada básica: la de casi cualquier portátil de oficina. */
  | 'basic'
  /** Integrada buena. */
  | 'integrated'
  /** Dedicada, o no se sabe. */
  | 'other';

export function graphicsKind(name: string): GraphicsKind {
  if (/swiftshader|llvmpipe|softpipe|basic render|software/i.test(name)) return 'software';
  if (/\barc\b/i.test(name)) return /arc(\(tm\))? [ab]\d/i.test(name) ? 'other' : 'integrated';
  if (/\biris\b/i.test(name)) return 'integrated';
  if (/\bintel\b|\bu?hd graphics\b/i.test(name)) return 'basic';
  // «Radeon Graphics» y «Vega 8» son las que van dentro del procesador; las
  // dedicadas llevan RX, R9, Pro o un número suelto.
  if (/radeon(\(tm\))?( r[2-7])? graphics|vega \d{1,2} graphics|radeon(\(tm\))? \d{3}m\b/i.test(name)) return 'integrated';
  return 'other';
}

/** Lo que se le dice a quien juega sin tarjeta: así no hay calidad que valga. */
export const NO_CARD_NOTICE =
  'El navegador no está usando la tarjeta gráfica y el juego irá a tirones. ' +
  'Activa la aceleración por hardware (o aceleración de gráficos) en los ajustes del navegador, apartado Sistema, y reinícialo.';

/** La tarjeta de este equipo. Lo rellena `readGraphics` al arrancar. */
export const graphics: { name: string; kind: GraphicsKind } = { name: '', kind: 'other' };

export function readGraphics(gl: WebGLRenderingContext | WebGL2RenderingContext): void {
  // Firefox ya lo dice en RENDERER; los demás, sólo con la extensión.
  const info = gl.getExtension('WEBGL_debug_renderer_info');
  const raw = String(gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER) ?? '');
  graphics.name = shortName(raw);
  graphics.kind = graphicsKind(raw);
}

/** «ANGLE (Intel, Intel(R) UHD Graphics 620 (0x5917) Direct3D11 vs_5_0…» se queda en lo que entiende alguien. */
export function shortName(raw: string): string {
  const inside = /^ANGLE \([^,]+, (.+)$/.exec(raw)?.[1] ?? raw;
  return inside
    .replace(/^ANGLE Metal Renderer: /, '')
    .replace(/ \(0x[0-9a-f]+\).*$/i, '')
    .replace(/ (Direct3D|OpenGL|vs_\d).*$/i, '')
    .replace(/,.*$/, '')
    .replace(/\((R|TM)\)/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
}
