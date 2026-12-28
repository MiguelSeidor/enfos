/** El lado de Node del contraste: ver `tools/partidas/contraste.mjs`. */

import { readFileSync } from 'node:fs';
import { abrePartida } from './motor';
import { Jugador, MANOS } from './jugador';
import { PLANES } from './planes';
import { juegaConHuellas } from './huella';

const e = JSON.parse(readFileSync(0, 'utf8')) as {
  mapa: string; heroe: string; plan: string; mano: string; semilla: number; puesto: string; tics: number; cada: number;
};
const overlay = JSON.parse(readFileSync(e.mapa, 'utf8')) as never;
const p = await abrePartida(e.heroe, e.semilla, overlay, e.semilla);
const j = new Jugador(p, PLANES[e.plan]!, MANOS[e.mano]!, e.semilla, e.puesto);
process.stdout.write(JSON.stringify(juegaConHuellas(p, j, e.tics, e.cada)));
