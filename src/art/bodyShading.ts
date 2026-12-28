/**
 * La luz de los cuerpos: la piel deja pasar el sol y el cielo dibuja el borde.
 *
 * Héroes y monstruos vienen pintados de color liso, sin nada que diga de qué
 * están hechos, y a pleno sol todos parecían del mismo plástico. Dos cosas lo
 * arreglan sin tocar los modelos:
 *
 *  - **Piel, tela y hoja**: el sol que entra por un lado sale teñido por el
 *    otro. Cuánto cuerpo atraviesa se lee en el mapa de sombras, así que una
 *    oreja se enciende y un torso no, y detrás de un muro no pasa nada.
 *  - **Filo de cielo**: el contorno coge la luz fría de arriba. Es lo que separa
 *    a un monstruo del suelo cuando los dos están en sombra.
 *
 * El metal y la piedra se quedan fuera solos: en estos paquetes son grises, y
 * lo que decide es cuánto color tiene la pintura.
 */

import type * as THREE from 'three';
import { fx } from '@/render/fx';

const PARS = /* glsl */ `#include <common>
uniform float uSkin;
uniform float uRim;
uniform float uSunReach;
uniform float uSunHand;
uniform vec3 uSkyColor;`;

const LIGHT = /* glsl */ `#include <lights_fragment_end>
{
  vec3 pigment = material.diffuseColor;
  float most = max( pigment.r, max( pigment.g, pigment.b ) );
  float least = min( pigment.r, min( pigment.g, pigment.b ) );
  float alive = uSkin * smoothstep( 0.22, 0.7, ( most - least ) / max( most, 1e-4 ) );

  #if defined( USE_SHADOWMAP ) && NUM_DIR_LIGHT_SHADOWS > 0
    if ( alive > 0.0 && receiveShadow ) {
      vec3 at = vDirectionalShadowCoord[ 0 ].xyz / vDirectionalShadowCoord[ 0 ].w;
      // Four readings a hand apart: with one, the edge of whatever is in front
      // came out cut with scissors in the middle of a back.
      float turn = fract( 52.9829189 * fract( dot( gl_FragCoord.xy, vec2( 0.06711056, 0.00583715 ) ) ) ) * 6.2831853;
      vec2 hand = vec2( cos( turn ), sin( turn ) ) * uSunHand;
      vec4 depths = vec4(
        unpackRGBAToDepth( textureLod( directionalShadowMap[ 0 ], at.xy + hand, 0.0 ) ),
        unpackRGBAToDepth( textureLod( directionalShadowMap[ 0 ], at.xy - hand, 0.0 ) ),
        unpackRGBAToDepth( textureLod( directionalShadowMap[ 0 ], at.xy + vec2( - hand.y, hand.x ) * 0.6, 0.0 ) ),
        unpackRGBAToDepth( textureLod( directionalShadowMap[ 0 ], at.xy + vec2( hand.y, - hand.x ) * 0.6, 0.0 ) ) );
      vec4 crossed = max( at.z - depths, 0.0 ) * uSunReach;
      float facing = dot( normal, directionalLights[ 0 ].direction );
      float through = dot( exp( - crossed * 5.0 ), vec4( 0.25 ) ) * ( 1.0 - smoothstep( - 0.2, 0.45, facing ) );
      vec3 flesh = pigment * pigment / max( most, 1e-4 ) * vec3( 1.18, 0.96, 0.78 );
      reflectedLight.directDiffuse += directionalLights[ 0 ].color * RECIPROCAL_PI * flesh * through * alive * 0.46;
    }
  #endif

  float edge = pow( 1.0 - saturate( dot( normal, geometryViewDir ) ), 3.0 );
  float above = inverseTransformDirection( normal, viewMatrix ).y * 0.5 + 0.5;
  reflectedLight.indirectSpecular += uSkyColor * edge * ( 0.2 + 0.8 * above ) * uRim;
}`;

/**
 * Comprime los claros del color de base, no la exposición.
 *
 * Bajar el material entero apagaba también las telas. Aquí un tono medio pasa
 * intacto y el más claro se queda en un tercio, que es lo que
 * devuelve las cuencas y las grietas a una calavera a pleno sol.
 */
const TAME_WHITES = /* glsl */ `#include <map_fragment>
{
  float whitest = min( diffuseColor.r, min( diffuseColor.g, diffuseColor.b ) );
  diffuseColor.rgb *= mix( 1.0, 0.36, smoothstep( 0.05, 0.19, whitest ) );
}`;

/** Para lo que no es un personaje pero también deja pasar la luz. */
export function shadeTranslucent(shader: THREE.WebGLProgramParametersWithUniforms): void {
  shader.uniforms.uSkin = fx.skin;
  shader.uniforms.uRim = fx.rim;
  shader.uniforms.uSunReach = fx.sunReach;
  shader.uniforms.uSunHand = fx.sunHand;
  shader.uniforms.uSkyColor = fx.skyColor;
  shader.fragmentShader = shader.fragmentShader
    .replace('#include <common>', PARS)
    .replace('#include <lights_fragment_end>', LIGHT);
}

export function shadeBody(shader: THREE.WebGLProgramParametersWithUniforms): void {
  shadeTranslucent(shader);
  shader.fragmentShader = shader.fragmentShader.replace('#include <map_fragment>', TAME_WHITES);
}
