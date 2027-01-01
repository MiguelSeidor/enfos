/**
 * Sombras nítidas donde algo toca el suelo y difuminadas según se alejan.
 *
 * three sólo sabe difuminar todas las sombras por igual: la del pie de un
 * personaje salía tan blanda como la de una torre a quince metros. Aquí se mira
 * primero a qué distancia está lo que tapa el sol, y de ahí sale el ancho del
 * borde, como en la realidad.
 *
 * El dato viaja dentro de `light.shadow.radius`, que three ya manda a todos los
 * materiales y este filtro no usaba. Por eso cambiar de calidad no recompila
 * nada: 0 es el filtro de siempre.
 */

import * as THREE from 'three';

/** Centímetros de borde por cada metro hasta lo que hace la sombra. */
const SPREAD = 0.055;
/** Lo más ancho que llega a ser medio borde, en metros. */
const WIDEST = 0.55;

/**
 * Empaqueta las dos medidas en un número: la parte entera es el borde más ancho
 * en puntos del mapa de sombras, y los decimales, cuánto crece con la distancia.
 */
export function softness(texel: number, depthRange: number, radius: number): number {
  const widest = Math.min(48, Math.max(2, Math.round(WIDEST / texel)));
  return widest + Math.min(0.99, (depthRange * SPREAD) / (radius * 2));
}

const HELPERS = /* glsl */ `
	float shadowDepth( sampler2D map, vec2 uv ) {
		return unpackRGBAToDepth( textureLod( map, uv, 0.0 ) );
	}

	float quickShadow( sampler2D map, vec2 size, vec3 at ) {
		vec2 p = at.xy * size;
		vec2 f = fract( p );
		vec2 uv = ( floor( p ) + 0.5 ) / size;
		vec3 d = vec3( 1.0 / size, 0.0 );
		vec3 above = step( vec3( at.z ), vec3( shadowDepth( map, uv - d.xy ), shadowDepth( map, uv - d.zy ), shadowDepth( map, uv + vec2( d.x, - d.y ) ) ) );
		vec3 level = step( vec3( at.z ), vec3( shadowDepth( map, uv - d.xz ), shadowDepth( map, uv ), shadowDepth( map, uv + d.xz ) ) );
		vec3 below = step( vec3( at.z ), vec3( shadowDepth( map, uv + vec2( - d.x, d.y ) ), shadowDepth( map, uv + d.zy ), shadowDepth( map, uv + d.xy ) ) );
		// Each row and column weighs what the point's own two-texel window covers of it.
		vec3 wx = vec3( 1.0 - f.x, 1.0, f.x );
		return dot( vec3( dot( above, wx ), dot( level, wx ), dot( below, wx ) ), vec3( 1.0 - f.y, 1.0, f.y ) ) * 0.25;
	}

	vec2 shadowTap( int i, float count, float turn ) {
		float a = float( i ) * 2.39996323 + turn;
		return sqrt( ( float( i ) + 0.5 ) / count ) * vec2( cos( a ), sin( a ) );
	}

	// slope: how fast the lit surface itself gets deeper across the map. Without
	// it, a wide filter on sloping ground finds the ground in front of the ground.
	float contactShadow( sampler2D map, vec2 size, float measures, vec3 at, vec2 slope ) {
		float widest = floor( measures ) / size.x;
		float turn = fract( 52.9829189 * fract( dot( gl_FragCoord.xy, vec2( 0.06711056, 0.00583715 ) ) ) ) * 6.2831853;

		float gap = at.z - shadowDepth( map, at.xy );
		float found = step( 0.0, gap );
		gap = max( gap, 0.0 );
		for ( int i = 0; i < 8; i ++ ) {
			vec2 o = shadowTap( i, 8.0, turn ) * widest;
			float g = at.z + dot( o, slope ) - shadowDepth( map, at.xy + o );
			if ( g > 0.0 ) { gap += g; found += 1.0; }
		}
		if ( found < 0.5 ) return 1.0;
		if ( found > 8.5 ) return 0.0;

		float width = clamp( gap / found * fract( measures ), 1.5 / size.x, widest );
		float lit = 0.0;
		for ( int i = 0; i < 28; i ++ ) {
			vec2 o = shadowTap( i, 28.0, turn ) * width;
			lit += step( at.z + dot( o, slope ), shadowDepth( map, at.xy + o ) );
		}
		return lit / 28.0;
	}
`;

/** Lo que se pone en `light.shadow.radius` para el filtro de nueve lecturas en vez de dieciséis. */
export const QUICK_SHADOW = -1;

/**
 * El brillo del cielo con una lectura: la que ya se hace para la luz de ambiente.
 *
 * Con superficies tan mates como las de este mapa, lo que se refleja es casi lo
 * mismo que lo que ilumina. Lo enciende `LightRig.setPlainSky`.
 */
export function installPlainSky(): void {
  const chunks = THREE.ShaderChunk as Record<string, string>;
  const source = chunks.envmap_physical_pars_fragment!;
  if (source.includes('plainSky')) return;
  const swap = (text: string, from: string, to: string): string => {
    if (!text.includes(from)) throw new Error(`[cielo] three ya no contiene: ${from}`);
    return text.replace(from, () => to);
  };
  let out = swap(source, '\tvec3 getIBLIrradiance(', '\tvec3 plainSky = vec3( 0.0 );\n\n\tvec3 getIBLIrradiance(');
  out = swap(
    out,
    'return PI * envMapColor.rgb * envMapIntensity;',
    'plainSky = envMapColor.rgb * abs( envMapIntensity );\n\t\t\treturn PI * plainSky;',
  );
  out = swap(
    out,
    '\t\t\tvec3 reflectVec = reflect( - viewDir, normal );',
    '\t\t\tif ( envMapIntensity < 0.0 ) return plainSky;\n\n\t\t\tvec3 reflectVec = reflect( - viewDir, normal );',
  );
  chunks.envmap_physical_pars_fragment = out;
}

/** Antes de que se compile el primer material. */
export function installSoftShadows(): void {
  const chunks = THREE.ShaderChunk as Record<string, string>;
  const source = chunks.shadowmap_pars_fragment!;
  if (source.includes('contactShadow')) return;

  const swap = (text: string, from: string, to: string): string => {
    // Si una versión nueva de three cambia este trozo, mejor saberlo aquí que
    // quedarse sin sombras sin ningún aviso.
    if (!text.includes(from)) throw new Error(`[sombras] three ya no contiene: ${from}`);
    return text.replace(from, () => to);
  };

  let out = swap(source, '\tfloat getShadow(', `${HELPERS}\n\tfloat getShadow(`);
  out = swap(
    out,
    '\t\tif ( frustumTest ) {',
    /* glsl */ `
		// Outside the branch: derivatives are only defined where every pixel of
		// the group runs them.
		vec3 across = dFdx( shadowCoord.xyz );
		vec3 along = dFdy( shadowCoord.xyz );
		float spin = across.x * along.y - across.y * along.x;
		vec2 slope = abs( spin ) < 1e-14 ? vec2( 0.0 ) : vec2(
			along.y * across.z - across.y * along.z,
			across.x * along.z - along.x * across.z ) / spin;
		slope = clamp( slope, vec2( - 1.5 ), vec2( 1.5 ) );

		if ( frustumTest ) {`,
  );
  const soft = '#elif defined( SHADOWMAP_TYPE_PCF_SOFT )\n';
  out = swap(out, soft, `${soft}\n\t\t\tif ( shadowRadius >= 1.0 ) {\n\t\t\t\tshadow = contactShadow( shadowMap, shadowMapSize, shadowRadius, shadowCoord.xyz, slope );\n\t\t\t} else if ( shadowRadius < 0.0 ) {\n\t\t\t\tshadow = quickShadow( shadowMap, shadowMapSize, shadowCoord.xyz );\n\t\t\t} else {\n`);
  const end = '\t\t#elif defined( SHADOWMAP_TYPE_VSM )';
  out = swap(out, end, `\t\t\t}\n\n${end}`);
  // Each group of four pixels shares what it found: four different samplings for
  // the price of one, which is what turns the grain into a gradient.
  const last = '\t\treturn mix( 1.0, shadow, shadowIntensity );';
  out = swap(
    out,
    last,
    /* glsl */ `
		#ifdef SHADOWMAP_TYPE_PCF_SOFT
			if ( shadowRadius >= 1.0 ) {
				vec2 side = mod( floor( gl_FragCoord.xy ), 2.0 ) - 0.5;
				shadow -= dFdx( shadow ) * side.x;
				shadow -= dFdy( shadow ) * side.y;
			}
		#endif
${last}`,
  );
  chunks.shadowmap_pars_fragment = out;
}
