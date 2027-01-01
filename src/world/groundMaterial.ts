/**
 * Ground and cliff surface shading. Owner: TERRAIN agent.
 *
 * Two materials, both built on `MeshStandardMaterial` + `onBeforeCompile` so we
 * keep three's shadows, IBL, fog and the composer's tone mapping.
 *
 * ## Why this is flat colour and not textures
 *
 * The props, the heroes and the creeps all come from KayKit packs: one atlas of
 * flat hand-painted colour, no normal maps, all form carried by geometry. A
 * photographic splat terrain underneath that reads as two different games
 * stacked on each other — the ground has surface detail the things standing on
 * it do not.
 *
 * So both materials here shade from a palette lifted out of `dungeon_texture.png`
 * (sampled at the pack's own UVs — see the table by `PALETTE`) and carry no
 * albedo or normal maps at all. What replaces texture detail:
 *
 *  - GROUND: four palette colours blended by the baked control map with a
 *    near-winner-takes-all pick, then value-quantised on a 2 m world grid so
 *    the heightfield reads as laid modular tiles the way the pack's floors do.
 *  - CLIFF: one stone colour value-quantised on a running-bond brick grid with
 *    mortar lines, plus a vegetation cap on upward faces.
 *
 * Both keep the terrain AO attribute and the wet-shore darkening. Neither calls
 * `materials.textures()` any more, so the six 512² procedural ground bakes
 * never run.
 */

import * as THREE from 'three';
import { packColour } from '@/art/kaykit';
import { RELIEF_GLSL, reliefUniforms } from '@/art/relief';
import { WATER_GLSL, waterUniforms } from '@/art/waterMap';
import { fx } from '@/render/fx';
import { MAP_HALF, MAP_SIZE, WATER_SURFACE } from './layout';
import { splatAt, type TerrainFieldData } from './field';

const CONTROL_RES = 640;
const TINT_RES = 256;

/**
 * The pack's own colours, sampled from `dungeon_texture.png` at the UVs of the
 * assets named — every value below is a pixel KayKit painted, not a guess:
 *
 *   grass  #339c8d  floor_dirt_small_weeds, floor_tile_small_weeds_A (the
 *                   vegetation teal; the pack has no yellow-green anywhere)
 *   dirt   #8e857d  floor_dirt_large, floor_tile_large (one warm grey-tan
 *                   serves both dirt and cut stone in the pack)
 *   rock   #5d5048  floor_tile_large_rocks, the dark rubble band
 *   path   #8f999f  pillar_decorated, the cool blue-grey dressed stone
 *   cliff  #848e94  wall_* body, with #4c5256 as its shadow step
 *
 * `path` is deliberately the cool stone rather than the warm `floor_tile`
 * grey, which in the pack is all but identical to dirt. The lane has to read
 * as a lane from RTS height, and hue separation is the only thing that does
 * that once the surface detail is gone.
 */
const PALETTE = {
  // Vegetation: a muted base with a toned-down teal as the accent on top.
  // Dropped in straight, #339c8d over a whole field reads as a swimming pool —
  // in the pack it only ever appears as weed patches a tile or two across. Both
  // are also biased warmer than the pixels they came from, because the fill is
  // a blue-grey sky at 0x9aa8ba and the rim is 0xa8c2ea: anything neutral-teal
  // under those two lands on mint.
  grass: 0x44654f,
  grassWeed: 0x3c8f6a,
  // Darkened hard from the pack's #8e857d / #8f999f. Those are floor tiles lit
  // by a dungeon's torches; out under a key at 8.2 the lane rendered as a strip
  // of white paper and the basin as bare sand. Both also pulled away from the
  // key's own 0xffcb92, which was turning any warm neutral to terracotta.
  dirt: 0x6e665c,
  rock: 0x554a43,
  path: 0x6b7276,
  // Pulled toward its own luminance for the same reason the vegetation is
  // warmed: against the blue rim the pack's cool wall grey read as sky blue.
  cliff: 0x8a8d90,
  cliffDark: 0x51534f,
} as const;

/**
 * Metres per quantised colour tile on the ground.
 *
 * 4 m on purpose: it is the terrain's own `CELL`, so the colour grid lands on
 * the terrace grid instead of cutting across it. At 2 m the tiles were a few
 * pixels across at overview distance and the whole map read as confetti.
 */
const TILE = 4.0;

/** Brick size on cliff faces, metres: run × course. */
const BRICK = new THREE.Vector2(1.7, 0.85);

/**
 * Facet size, metres.
 *
 * The pack's own surfaces have no bump at all — every bit of form in a KayKit
 * model is in the mesh, which is why they read as hand-made rather than as a
 * photograph. The terrain cannot follow that literally: it is a heightfield of
 * roughly 1 m triangles over 240 m, and an artist's chisel does not scale.
 *
 * So the chisel is faked where it is cheapest to fake: the normal is tilted by
 * a constant amount per cell of this size, which makes the key light catch
 * each cell a shade differently. That is the same cue a faceted low-poly model
 * gives, and it is what the first version of this material was missing — flat
 * colour on a flat normal is a sheet of paper, however well the colour is
 * chosen.
 *
 * 1.7 m: a little under two of the terrain's own 1 m triangles, so the facets
 * do not line up with the mesh and give away the trick.
 */
const FACET = 1.7;

/** Lado de la tabla del ruido: se repite cada 256 celdas, más de lo que mide el mapa salvo en el grano fino. */
const NOISE_RES = 256;

let noiseTable: THREE.DataTexture | null = null;

/**
 * Los mismos números que daba `wHash21` en cada esquina, ya calculados.
 *
 * El suelo mira el ruido doce veces por punto, y cada una eran cuatro cuentas
 * largas: con la calidad baja era lo más caro de toda la imagen. Leerlo de una
 * tabla da el mismo dibujo.
 */
function noiseTexture(): THREE.DataTexture {
  if (noiseTable) return noiseTable;
  const f = Math.fround;
  const fract = (v: number): number => f(v - Math.floor(v));
  const data = new Uint8Array(NOISE_RES * NOISE_RES);
  for (let j = 0; j < NOISE_RES; j++) {
    for (let i = 0; i < NOISE_RES; i++) {
      const x = i < NOISE_RES / 2 ? i : i - NOISE_RES;
      const y = j < NOISE_RES / 2 ? j : j - NOISE_RES;
      let px = fract(f(x * f(127.1)));
      let py = fract(f(y * f(311.7)));
      const d = f(f(px * f(px + f(34.23))) + f(py * f(py + f(34.23))));
      px = f(px + d);
      py = f(py + d);
      data[j * NOISE_RES + i] = Math.round(fract(f(f(px * py) * f(95.4307))) * 255);
    }
  }
  const tex = new THREE.DataTexture(data, NOISE_RES, NOISE_RES, THREE.RedFormat);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.magFilter = tex.minFilter = THREE.LinearFilter;
  tex.needsUpdate = true;
  noiseTable = tex;
  return tex;
}

/** Shared GLSL: cheap value noise, for splat edges and the vegetation cap. */
const NOISE_GLSL = /* glsl */ `
uniform sampler2D uNoise;
float wHash21(vec2 p){
  p = fract(p * vec2(127.1, 311.7));
  p += dot(p, p + 34.23);
  return fract(p.x * p.y * 95.4307);
}
float wNoise(vec2 p){
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  // La tarjeta mezcla las cuatro esquinas ella sola al leer entre medias.
  return textureLod(uNoise, (i + u + 0.5) / ${NOISE_RES.toFixed(1)}, 0.0).r;
}
float wFbm(vec2 p){
  return wNoise(p) * 0.6 + wNoise(p * 2.13 + 7.3) * 0.3 + wNoise(p * 4.7 + 1.9) * 0.1;
}
/**
 * Three discrete value steps from a hash: 0.0, 0.5, 1.0.
 *
 * The whole point of the style. A continuous hash is noise; three steps is a
 * painter picking from a three-tone ramp, which is what the pack's textures
 * are.
 */
float wStep3(float h){
  return floor(h * 3.0) * 0.5;
}
`;

const VERTEX_HEAD = /* glsl */ `
varying vec3 vWorldPos;
varying vec3 vWorldNrm;
varying float vTerrainAo;
attribute float aAo;
`;

const VERTEX_BODY = /* glsl */ `
vec4 wPos_ = modelMatrix * vec4( transformed, 1.0 );
vWorldPos = wPos_.xyz;
vWorldNrm = normalize( mat3( modelMatrix ) * objectNormal );
vTerrainAo = aAo;
`;

function injectVaryings(shader: THREE.WebGLProgramParametersWithUniforms): void {
  shader.vertexShader = shader.vertexShader
    .replace('#include <common>', `#include <common>\n${VERTEX_HEAD}`)
    .replace('#include <begin_vertex>', `#include <begin_vertex>\n${VERTEX_BODY}`);
}

/**
 * Terrain AO, shared by both materials.
 *
 * Replaces three's `aomap_fragment`, which wants a UV-mapped texture; ours is
 * a baked per-vertex attribute from the heightfield.
 */
const AO_GLSL = /* glsl */ `
float ao_ = clamp(vTerrainAo, 0.0, 1.0);
reflectedLight.indirectDiffuse *= ao_;
reflectedLight.indirectSpecular *= mix(1.0, ao_, 0.6);
`;

export interface GroundMaterialResult {
  material: THREE.MeshStandardMaterial;
  /**
   * Re-bakes the splat control map from an edited field.
   *
   * The control map is baked on the CPU from levels and masks, so an authored
   * terrain edit leaves it describing the map as it used to be — grass where
   * the author just dug a channel. Only the control map is re-baked: the tint
   * map is seeded noise and does not depend on the field.
   */
  refresh(field: TerrainFieldData): void;
  dispose(): void;
}

/**
 * The cliff material has no baked control map — it shades from world position
 * and normal alone — so it has nothing to re-bake when the field changes.
 */
export interface CliffMaterialResult {
  material: THREE.MeshStandardMaterial;
  dispose(): void;
}

/**
 * Bakes the splat control map. R/G/B/A = grass / dirt / rock / path weight.
 * Baking on the CPU (rather than deriving it in the shader) is what lets the
 * lane, the shorelines and the landmark plazas be authored precisely instead of
 * falling out of whatever the slope happens to be.
 */
function bakeControlMap(field: TerrainFieldData): THREE.DataTexture {
  const size = CONTROL_RES;
  const data = new Uint8Array(size * size * 4);
  const w = new Float32Array(4);
  for (let j = 0; j < size; j++) {
    const z = -MAP_HALF + ((j + 0.5) / size) * MAP_SIZE;
    for (let i = 0; i < size; i++) {
      const x = -MAP_HALF + ((i + 0.5) / size) * MAP_SIZE;
      splatAt(field, x, z, w);
      const o = (j * size + i) * 4;
      data[o] = Math.round(w[0] * 255);
      data[o + 1] = Math.round(w[1] * 255);
      data[o + 2] = Math.round(w[2] * 255);
      data[o + 3] = Math.round(w[3] * 255);
    }
  }
  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  tex.colorSpace = THREE.NoColorSpace;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Macro tint. Deliberately NOT mirrored: the geometry has to be symmetric for
 * fairness, but colour does not, and an unmirrored tint is what stops the two
 * halves of the arena from reading as a copy-paste.
 *
 * Applied far more gently than it was over the photographic layers — a flat
 * palette has no speckle to hide a wash in, so anything stronger shows up as
 * a stain rather than as variation.
 */
function bakeTintMap(seed: number): THREE.DataTexture {
  const size = TINT_RES;
  const data = new Uint8Array(size * size * 4);
  const rand = (i: number, j: number, s: number): number => {
    let h = Math.imul(i * 374761393 + j * 668265263 + s * 2246822519, 3266489917);
    h = (h ^ (h >>> 15)) >>> 0;
    return h / 4294967296;
  };
  const smooth = (x: number, y: number, s: number): number => {
    const xi = Math.floor(x);
    const yi = Math.floor(y);
    const fx = x - xi;
    const fy = y - yi;
    const ux = fx * fx * (3 - 2 * fx);
    const uy = fy * fy * (3 - 2 * fy);
    const a = rand(xi, yi, s);
    const b = rand(xi + 1, yi, s);
    const c = rand(xi, yi + 1, s);
    const d = rand(xi + 1, yi + 1, s);
    return (a + (b - a) * ux) * (1 - uy) + (c + (d - c) * ux) * uy;
  };
  for (let j = 0; j < size; j++) {
    for (let i = 0; i < size; i++) {
      const u = (i / size) * 7;
      const v = (j / size) * 7;
      const n1 = smooth(u, v, seed) * 0.6 + smooth(u * 2.7, v * 2.7, seed + 91) * 0.4;
      const n2 = smooth(u * 1.6 + 12, v * 1.6 + 5, seed + 41);
      const n3 = smooth(u * 0.8 + 3, v * 0.8 + 21, seed + 77);
      const o = (j * size + i) * 4;
      // Around 0.5 = neutral. Slight green/ochre drift plus a dryness channel.
      data[o] = Math.round(THREE.MathUtils.clamp(0.5 + (n2 - 0.5) * 0.34, 0, 1) * 255);
      data[o + 1] = Math.round(THREE.MathUtils.clamp(0.5 + (n1 - 0.5) * 0.3, 0, 1) * 255);
      data[o + 2] = Math.round(THREE.MathUtils.clamp(0.5 + (n3 - 0.5) * 0.36, 0, 1) * 255);
      data[o + 3] = Math.round(THREE.MathUtils.clamp(n1 * 0.7 + n3 * 0.3, 0, 1) * 255);
    }
  }
  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  tex.colorSpace = THREE.NoColorSpace;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearFilter;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  return tex;
}

export function createGroundMaterial(
  field: TerrainFieldData,
  seed: number,
): GroundMaterialResult {
  const control = bakeControlMap(field);
  const tint = bakeTintMap(seed);

  const material = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    // Matches what the baked props carry, so ground and the things standing on
    // it take the key light the same way.
    roughness: 0.85,
    metalness: 0,
  });
  material.name = 'terrain.ground';

  material.onBeforeCompile = (shader) => {
    injectVaryings(shader);

    shader.uniforms.uNoise = { value: noiseTexture() };
    shader.uniforms.uControl = { value: control };
    shader.uniforms.uTint = { value: tint };
    shader.uniforms.uGrass = { value: packColour(PALETTE.grass) };
    shader.uniforms.uGrassWeed = { value: packColour(PALETTE.grassWeed) };
    shader.uniforms.uDirt = { value: packColour(PALETTE.dirt) };
    shader.uniforms.uRock = { value: packColour(PALETTE.rock) };
    shader.uniforms.uPath = { value: packColour(PALETTE.path) };
    shader.uniforms.uTile = { value: TILE };
    // Per-layer tile amplitude: grass / dirt / rock / path. Tiles are meant to
    // be noticed on the floor you are standing on, not to be the first thing
    // you see about the map — which is what the distance fade below is for,
    // and why these can be this strong.
    // How far a tile's value may step from its neighbours, per layer: grass,
    // dirt, rock, path.
    //
    // Roughly doubled on dirt and path from the first pass. Those two are what
    // the lane and the basin are made of -- the biggest unbroken areas on the
    // map, and the ones the camera spends the match looking at -- and at three
    // and seven hundredths the step was under the threshold where a value
    // difference reads as a different tile at all. Grass stays low: a meadow
    // is not laid, and a quantised meadow is a chessboard.
    shader.uniforms.uTileAmp = { value: new THREE.Vector4(0.05, 0.115, 0.1, 0.12) };
    // Matte, all of it. The first pass gave the lane 0.76 to suggest polished
    // flagstone, and under a key at 8.2 the GGX lobe that opens up at that
    // roughness put a sheen over the whole road: the paving read as wet paper
    // whatever its albedo was. The pack is flat-shaded hand-painted colour and
    // has no gloss anywhere.
    shader.uniforms.uLayerRough = { value: new THREE.Vector4(0.93, 0.92, 0.9, 0.91) };
    shader.uniforms.uFacet = { value: FACET };
    // How hard the facets tilt, per layer: grass, dirt, rock, path.
    //
    // Grass and rock are broken ground and take the most. The path is the one
    // surface that was LAID, and a laid floor that undulates reads as subsidence
    // rather than as texture, so it gets a third of what the grass does.
    shader.uniforms.uFacetAmp = { value: new THREE.Vector4(0.30, 0.22, 0.34, 0.10) };
    shader.uniforms.uWaterLevel = { value: WATER_SURFACE };
    Object.assign(shader.uniforms, reliefUniforms(fx.relief), waterUniforms(fx));

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        /* glsl */ `#include <common>
        varying vec3 vWorldPos;
        varying vec3 vWorldNrm;
        varying float vTerrainAo;
        ${RELIEF_GLSL}
        ${WATER_GLSL}
        uniform sampler2D uControl;
        uniform sampler2D uTint;
        uniform vec3 uGrass; uniform vec3 uGrassWeed;
        uniform vec3 uDirt; uniform vec3 uRock; uniform vec3 uPath;
        uniform float uTile;
        uniform vec4 uTileAmp;
        uniform vec4 uLayerRough;
        uniform float uFacet;
        uniform vec4 uFacetAmp;
        uniform float uWaterLevel;
        ${NOISE_GLSL}
        float gRough;
        `,
      )
      .replace(
        '#include <map_fragment>',
        /* glsl */ `
        vec2 mapUv_ = (vWorldPos.xz + ${MAP_HALF.toFixed(1)}) / ${MAP_SIZE.toFixed(1)};
        vec4 ctrl_ = texture2D(uControl, mapUv_);

        // Perturb each weight with its own noise field so the linear boundary
        // between two layers dissolves into an organic, eroded edge.
        vec2 np_ = vWorldPos.xz * 0.42;
        vec4 n4_ = vec4(wNoise(np_), wNoise(np_ * 1.9 + 13.7),
                        wNoise(np_ * 0.7 + 41.2), wNoise(np_ * 2.6 + 5.4));
        vec4 w_ = max(ctrl_ + (n4_ - 0.5) * 0.34, 0.0);
        // Fourth power, where the textured version used the square. The pack
        // never gradients one material into another, so the pick wants to be
        // near winner-takes-all. It stays a mix, which is what keeps the edge
        // antialiased instead of crawling as the camera moves.
        w_ *= w_;
        w_ *= w_;
        w_ /= (w_.x + w_.y + w_.z + w_.w + 1e-4);

        // Modular-tile read. The pack's floors are discrete tiles, each flat;
        // quantising on a world-space grid gives the heightfield that same
        // look without adding a single vertex. Three steps, not a gradient —
        // see wStep3.
        //
        // Faded out with distance, exactly as the old photographic detail
        // octave was. A tile is a floor you walk on; at overview height it is
        // a few pixels across and quantised value there is just noise.
        //
        // 85..190 m, not the 42..110 this started at. That range was chosen
        // against a close shot and it put the fade in the middle of where the
        // game is actually played: an RTS camera at a normal working zoom sits
        // 60..90 m from the ground it is looking at, so every bit of surface
        // detail was already half gone by the time anyone saw it, and the lane
        // came back as a sheet of blank paper. 190 m is past the far edge of
        // the map from the overview, which is the only place the confetti
        // this fade exists to prevent ever appeared.
        float camD_ = distance(cameraPosition, vWorldPos);
        float tileFade_ = 1.0 - smoothstep(85.0, 190.0, camD_);
        vec2 tileId_ = floor(vWorldPos.xz / uTile);
        float step3_ = wStep3(wHash21(tileId_ + 0.5));

        // Weed. Rare and grouped rather than one tile in three salted evenly:
        // a coarse noise field decides where weed is allowed at all, and only
        // the top step inside it actually gets any.
        float weedZone_ = smoothstep(0.52, 0.72, wFbm(vWorldPos.xz * 0.035));
        // It grows in clumps: by the tile, a meadow was a chessboard.
        float clump_ = smoothstep(0.55, 0.74, wNoise(vWorldPos.xz / uTile * 1.3 + (n4_.xy - 0.5) * 0.9)
          + (n4_.w - 0.5) * 0.12) * 0.45;
        float weed_ = clump_ * weedZone_ * tileFade_;
        vec3 grass_ = mix(uGrass, uGrassWeed, weed_);
        vec3 albedo_ = grass_ * w_.x + uDirt * w_.y + uRock * w_.z + uPath * w_.w;

        float amp_ = dot(w_, uTileAmp) * tileFade_;
        float tv_ = 1.0 + (step3_ - 0.5) * 2.0 * amp_;

        // A second grid six tiles across, so tiles gather into patches instead
        // of salting evenly over the whole map.
        //
        // NOT faded, unlike the tiles it groups. A 24 m patch is a hundred
        // pixels wide even from the overview, which is a shape and not
        // confetti — it is the only thing in this material that keeps a big
        // flat field from reading as one colour at full zoom out.
        float patch_ = wHash21(floor(vWorldPos.xz / (uTile * 6.0)) + 17.3);
        tv_ *= 1.0 + (patch_ - 0.5) * 0.13;
        albedo_ *= tv_;

        // The joint between tiles. This is what makes the grid read as a floor
        // that was laid rather than as a checkerboard: the pack's own tiles are
        // separated by modelled bevels, and a value step with no seam between
        // the steps has no reason to be there. Weighted away from grass — a
        // meadow has no grout — and gone by 38 m, where the line is sub-pixel.
        float joint_ = 1.0;
        if (tileFade_ > 0.001) {
          vec2 tf_ = fract(vWorldPos.xz / uTile);
          float d_ = min(min(tf_.x, 1.0 - tf_.x), min(tf_.y, 1.0 - tf_.y));
          // Out to 95 m rather than 38, for the same reason the tile fade
          // moved: the joint is the line that turns a value step into a laid
          // floor, and at 38 m it was gone before the working camera ever got
          // to see it.
          float laid_ = (1.0 - w_.x) * (1.0 - smoothstep(42.0, 95.0, camD_));
          joint_ = mix(1.0, mix(0.80, 1.0, smoothstep(0.0, 0.03, d_)), laid_);
        }
        albedo_ *= joint_;

        // Tooth. A fine, almost-but-not-quite-invisible grain, so a surface
        // seen from two metres away has something in it at the scale the eye
        // is actually looking at. Four per cent either way: any more and flat
        // colour turns into television static, which is the opposite of the
        // look. Gone by 26 m, where it would only shimmer.
        float grainFade_ = 1.0 - smoothstep(9.0, 26.0, camD_);
        albedo_ *= 1.0 + (wNoise(vWorldPos.xz * 2.9) - 0.5) * 0.085 * grainFade_;

        // The facet field. Three discrete steps per cell, so the gradient to
        // its neighbours is also discrete: the tilt is constant across a cell
        // and changes in one jump at its edge, which is what a facet is.
        // Same correction as the tile fade: 34..92 m put the facets out of
        // reach of the working camera, and the facets are what give the key
        // light something to catch.
        float facetFade_ = 1.0 - smoothstep(72.0, 168.0, camD_);
        // Turned 31 degrees off the world axes. Square on, the facet grid, the
        // 4 m tile grid and the terrain's own triangles all line up, and the
        // ground reads as a chessboard -- which is exactly what it did at
        // close range before this rotation.
        const mat2 kFacetRot = mat2(0.857, 0.515, -0.515, 0.857);
        vec2 fcell_ = floor((kFacetRot * vWorldPos.xz) / uFacet);
        float fh_ = wStep3(wHash21(fcell_ + 2.37));
        vec2 facetTilt_ = (kFacetRot * vec2(
          wStep3(wHash21(fcell_ + vec2(1.0, 0.0) + 2.37)) - fh_,
          wStep3(wHash21(fcell_ + vec2(0.0, 1.0) + 2.37)) - fh_
        )) * dot(w_.zw, uFacetAmp.zw) * facetFade_;
        // Only stone has faces. Grass and earth take the same amount of lean in
        // slow swells instead, out of noise already paid for by the splat edges.
        facetTilt_ += (n4_.yw - 0.5) * dot(w_.xy, uFacetAmp.xy) * facetFade_;
        // The facets tint NOTHING. Tinting them as well as tilting them was
        // the first attempt, and it doubled the step: every cell came out a
        // flat square of its own colour and the ground was a tiled floor. A
        // facet is something the light finds, not something that is painted.

        // What carries the map at overview height, once the tiles and the
        // facets have gone: a very low frequency wash, so a 240 m field of one
        // flat colour still has somewhere lighter and somewhere darker.
        albedo_ *= 0.86 + wFbm(vWorldPos.xz * 0.017) * 0.29;

        // Unmirrored macro tint, so the two halves of the arena never read as
        // a copy. Far gentler than over the photographic layers: flat colour
        // has no speckle for a wash to hide in.
        vec4 tint_ = texture2D(uTint, mapUv_);
        albedo_ *= vec3(0.955) + tint_.rgb * 0.09;

        gRough = dot(w_, uLayerRough);

        // Relief. The facets above are one tilt per 1.7 m; this is what is in
        // between: chisel marks on the stone, clods in the earth, and the
        // rounded edge of every slab. All of it only leans the normal, so the
        // light finds it and the painted colour stays flat.
        vec2 lean_ = facetTilt_ * (1.0 - uRelief);
        if (uRelief > 0.0) {
          vec4 turf_ = reliefAt(uTurfRelief, vWorldPos.xz, 3.4);
          vec4 earth_ = reliefAt(uEarthRelief, vWorldPos.xz, 4.6);
          vec4 stone_ = reliefAt(uStoneRelief, vWorldPos.xz, 4.1);
          // The road was laid and walked on: the same stone, worn nearly flat.
          lean_ += (turf_.xy * w_.x * 0.8 + earth_.xy * w_.y * 0.9
            + stone_.xy * (w_.z * 1.0 + w_.w * 0.4)) * uRelief;
          albedo_ *= 1.0 + (turf_.z * w_.x * 0.5 + earth_.z * w_.y * 0.32
            + stone_.z * (w_.z * 0.4 + w_.w * 0.22)) * uRelief;
          gRough = clamp(gRough + (turf_.w * w_.x * 0.2 + earth_.w * w_.y * 0.24
            + stone_.w * (w_.z + w_.w) * 0.34) * uRelief, 0.42, 1.0);

          // Each slab sits a hair out of level and its edge is worn round.
          // Distances are to the nearest edge, so the lean always points out.
          float slab_ = (1.0 - w_.x) * (1.0 - smoothstep(60.0, 120.0, camD_)) * uRelief;
          vec2 at_ = fract(vWorldPos.xz / uTile) - 0.5;
          vec2 worn_ = sign(at_) * (1.0 - smoothstep(0.0, 0.04, 0.5 - abs(at_)));
          vec2 level_ = vec2(wHash21(tileId_ + 5.1), wHash21(tileId_ + 9.7)) - 0.5;
          lean_ += (worn_ * 0.5 + level_ * 0.1) * slab_;
        }

        // Wet, darker ground where the river reaches the bank.
        float wet_ = 1.0 - smoothstep(0.0, 0.7, vWorldPos.y - uWaterLevel);
        albedo_ *= mix(1.0, 0.56, wet_);
        // Under the surface the shine belongs to the water, not to the bed.
        gRough = mix(gRough, 0.35, wet_ * 0.85 * step(uWaterLevel, vWorldPos.y));

        diffuseColor.rgb = albedo_;
        `,
      )
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = clamp(gRough, 0.05, 1.0);')
      .replace('#include <metalnessmap_fragment>', 'float metalnessFactor = 0.0;')
      // The lean is worked out in the world and has to be turned to the
      // camera's axes, which is where three keeps its normal. It used to be
      // added there directly, so the same slab was lit differently depending
      // on which way the player had turned the view.
      .replace(
        '#include <normal_fragment_maps>',
        /* glsl */ `#include <normal_fragment_maps>
        normal = normalize((viewMatrix * vec4(normalize(normalize(vWorldNrm) + vec3(lean_.x, 0.0, lean_.y)), 0.0)).xyz);`,
      )
      // The river bends the sun onto its own bed.
      .replace(
        '#include <lights_fragment_end>',
        /* glsl */ `#include <lights_fragment_end>
        float below_ = uWaterLevel - vWorldPos.y;
        if (uCaustics > 0.0 && below_ > 0.0) {
          float web_ = causticAt(vWorldPos.xz * 0.6 + vec2(0.35, -0.42) * below_);
          reflectedLight.directDiffuse *= mix(1.0, 0.3 + web_ * 1.5, smoothstep(0.0, 0.3, below_) * uCaustics);
        }`,
      )
      .replace('#include <aomap_fragment>', AO_GLSL);
  };
  material.customProgramCacheKey = () => 'terrain.ground.kaykit.v9';

  return {
    material,
    refresh(next: TerrainFieldData): void {
      // Re-bake into the existing texture's image and flag it, rather than
      // swapping the texture object: the uniform was captured by
      // `onBeforeCompile` and replacing the object would leave the compiled
      // program pointing at the old one.
      const rebaked = bakeControlMap(next);
      control.image = rebaked.image;
      control.needsUpdate = true;
      rebaked.dispose();
    },
    dispose(): void {
      control.dispose();
      tint.dispose();
      material.dispose();
    },
  };
}

/**
 * Cliff faces: dressed stone masonry.
 *
 * The pack models its bricks. At RTS distance a value step per brick plus a
 * mortar line reads the same for the price of one hash, and it means a 30 m
 * cliff run never shows a repeating stamp — the grid is world-space, so every
 * brick on the map is its own.
 */
export function createCliffMaterial(): CliffMaterialResult {
  const material = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    roughness: 0.9,
    metalness: 0,
  });
  material.name = 'terrain.cliff';

  material.onBeforeCompile = (shader) => {
    injectVaryings(shader);

    shader.uniforms.uNoise = { value: noiseTexture() };
    shader.uniforms.uStone = { value: packColour(PALETTE.cliff) };
    shader.uniforms.uStoneDark = { value: packColour(PALETTE.cliffDark) };
    // Moss on stone is the weed accent, not the field base.
    shader.uniforms.uGrass = { value: packColour(PALETTE.grassWeed) };
    shader.uniforms.uBrick = { value: BRICK };
    shader.uniforms.uWaterLevel = { value: WATER_SURFACE };
    Object.assign(shader.uniforms, reliefUniforms(fx.relief), waterUniforms(fx));

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        /* glsl */ `#include <common>
        varying vec3 vWorldPos;
        varying vec3 vWorldNrm;
        varying float vTerrainAo;
        ${RELIEF_GLSL}
        ${WATER_GLSL}
        uniform float uWaterLevel;
        uniform vec3 uStone;
        uniform vec3 uStoneDark;
        uniform vec3 uGrass;
        uniform vec2 uBrick;
        ${NOISE_GLSL}
        float cRough;
        `,
      )
      .replace(
        '#include <map_fragment>',
        /* glsl */ `
        vec3 wn_ = normalize(vWorldNrm);
        // How vertical this fragment is. The brick grid is laid on the face,
        // so it has to fade out before it can stripe anything near-horizontal.
        float vert_ = 1.0 - smoothstep(0.35, 0.78, abs(wn_.y));

        // Run along the face: whichever horizontal axis the face points least
        // along, which for an axis-aligned step face is exact and for a
        // diagonal one is near enough at this distance.
        float alongZ_ = step(abs(wn_.z), abs(wn_.x));
        float run_ = mix(vWorldPos.x, vWorldPos.z, alongZ_);
        float course_ = floor(vWorldPos.y / uBrick.y);
        // Running bond: every other course offset by half a brick, which is
        // what stops the joints from lining up into a visible column.
        float bond_ = mod(course_, 2.0) * 0.5;
        float along_ = run_ / uBrick.x + bond_;

        float step3_ = wStep3(wHash21(vec2(floor(along_), course_) + 3.7));
        vec3 albedo_ = mix(uStoneDark, uStone, 0.42 + step3_ * 0.58);

        // Mortar. Faded out past 55 m, where the joint is sub-pixel and would
        // only alias into a shimmer.
        vec2 bf_ = vec2(fract(along_), fract(vWorldPos.y / uBrick.y));
        vec2 edge_ = min(bf_, 1.0 - bf_);
        float joint_ = smoothstep(0.0, 0.06, min(edge_.x, edge_.y));
        float camD_ = distance(cameraPosition, vWorldPos);
        joint_ = mix(1.0, joint_, (1.0 - smoothstep(55.0, 95.0, camD_)) * vert_);
        albedo_ *= mix(0.72, 1.0, joint_);

        // Where the face is not vertical the brick pattern is wrong, so blend
        // back to plain stone with a little noise instead.
        vec3 plain_ = mix(uStoneDark, uStone, 0.5 + (wStep3(wNoise(vWorldPos.xz * 0.55)) - 0.5) * 0.5);
        albedo_ = mix(plain_, albedo_, vert_);

        // Vegetation creeps over anything approaching horizontal. A hard-ish
        // noise threshold, not a smooth falloff: the pack's moss has an edge.
        float cap_ = smoothstep(0.58, 0.82, wn_.y);
        cap_ *= smoothstep(0.44, 0.56, wFbm(vWorldPos.xz * 0.3));
        albedo_ = mix(albedo_, uGrass, cap_);

        cRough = mix(0.9, 0.94, cap_);

        // Every block stands on its own: worn edges, a face that is not quite
        // flush with its neighbours', and chisel marks across it.
        vec3 leaning_ = wn_;
        if (uRelief > 0.0) {
          float near_ = (1.0 - smoothstep(75.0, 140.0, camD_)) * vert_ * uRelief;
          vec2 block_ = vec2(floor(along_), course_);
          vec2 at_ = bf_ - 0.5;
          vec2 worn_ = sign(at_) * (1.0 - smoothstep(0.0, 0.11, (0.5 - abs(at_)) * uBrick));
          vec2 set_ = vec2(wHash21(block_ + 4.3), wHash21(block_ + 8.9)) - 0.5;
          vec4 rel_ = reliefAt(uStoneRelief, vec2(run_, vWorldPos.y) + step3_ * 1.7, 3.1);
          vec2 lean_ = (worn_ * 0.7 + set_ * 0.26) * near_ + rel_.xy * 0.62 * uRelief * mix(0.4, 1.0, vert_);
          leaning_ = normalize(wn_ + mix(vec3(1.0, 0.0, 0.0), vec3(0.0, 0.0, 1.0), alongZ_) * lean_.x + vec3(0.0, lean_.y, 0.0));
          albedo_ *= 1.0 + rel_.z * 0.36 * uRelief;
          cRough = clamp(cRough + (rel_.w * 0.3 + (set_.x - 0.15) * 0.16) * uRelief, 0.45, 1.0);
        }

        diffuseColor.rgb = albedo_;
        `,
      )
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = cRough;')
      .replace('#include <metalnessmap_fragment>', 'float metalnessFactor = 0.0;')
      .replace(
        '#include <normal_fragment_maps>',
        /* glsl */ `#include <normal_fragment_maps>
        normal = normalize((viewMatrix * vec4(leaning_, 0.0)).xyz);`,
      )
      // What bounces off the river plays over the walls of the gorge.
      .replace(
        '#include <lights_fragment_end>',
        /* glsl */ `#include <lights_fragment_end>
        float over_ = vWorldPos.y - uWaterLevel;
        if (uCaustics > 0.0 && over_ < 4.0 && abs(vWorldPos.x) < 15.0) {
          float web_ = causticAt(vec2(run_, vWorldPos.y) * 0.55);
          float near_ = 1.0 - smoothstep(0.0, 4.0, max(over_, 0.0));
          reflectedLight.indirectDiffuse += uSunColor * RECIPROCAL_PI * material.diffuseColor * web_ * near_ * near_ * 0.3 * uCaustics;
        }`,
      )
      .replace('#include <aomap_fragment>', AO_GLSL);
  };
  material.customProgramCacheKey = () => 'terrain.cliff.kaykit.v4';

  return {
    material,
    dispose(): void {
      material.dispose();
    },
  };
}
