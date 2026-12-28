/**
 * Una cifra y su unidad no se separan nunca al saltar de línea: "120 s" partido
 * deja una "s" sola en mitad de la carta.
 */
export function unirCifras(text: string): string {
  return text.replace(/(\d) (%|s|m)(?!\p{L})/gu, '$1\u00a0$2');
}
