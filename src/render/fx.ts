/**
 * Los mandos que comparten los sombreados del mapa, del agua y de los cuerpos.
 *
 * Cada uno es un objeto que los materiales guardan por referencia: cambiar su
 * `value` cambia todos a la vez y sin recompilar nada, que es lo que permite
 * bajar la calidad en mitad de una oleada sin que se note el cambio.
 */

import * as THREE from 'three';

export const NO_MIRROR = -1e4;

export const fx = {
  /** Segundos de reloj, para lo que se mueve solo. */
  time: { value: 0 },
  /** Relieve y rugosidad de suelo y muros. 0 los apaga y no se leen texturas. */
  relief: { value: 1 },
  /** Luz que atraviesa la piel, las hojas y el cristal. */
  skin: { value: 1 },
  /** Monstruos con menos triángulos. Lo mira `units/unitView.ts`. */
  lightBodies: { value: false },
  /** Filo de luz del cielo en el contorno de los cuerpos. */
  rim: { value: 0.5 },
  /** Luz ondulante del agua. */
  caustics: { value: 1 },
  /** Hacia el sol, en el mundo. */
  sunDir: { value: new THREE.Vector3(0, 1, 0) },
  /** Color del sol ya multiplicado por su fuerza. */
  sunColor: { value: new THREE.Color(1, 1, 1) },
  /** Color de la luz que baja del cielo. */
  skyColor: { value: new THREE.Color(1, 1, 1) },
  /** Metros que abarca de cerca a lejos el mapa de sombras. */
  sunReach: { value: 1 },
  /** Seis centímetros, medidos en el mapa de sombras. */
  sunHand: { value: 0.001 },
  /** Lo que se ve reflejado en el agua, y cómo leerlo desde un punto del mapa. */
  mirror: { value: null as THREE.Texture | null },
  mirrorMatrix: { value: new THREE.Matrix4() },
  /** Altura del agua a la que corresponde ese reflejo. Muy abajo: no hay. */
  mirrorHeight: { value: NO_MIRROR },
  /** Entra poco a poco al acercarse, o el agua cambiaría de golpe. */
  mirrorFade: { value: 0 },
};

/** Una superficie de agua que puede reflejar. */
export interface WaterBody {
  /** Lo que ocupa. La cara de arriba es la superficie. */
  box: THREE.Box3;
  /** Se esconde mientras se dibuja el reflejo: el agua no se refleja en sí misma. */
  mesh: THREE.Object3D;
}

/** La llena `world/water.ts` y la lee el dibujado, que elige cuál refleja. */
export const waterBodies: WaterBody[] = [];
