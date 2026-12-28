/**
 * Environment props. Owner: TERRAIN agent.
 *
 * The bar (GDD §16, qa/REVIEW_RUBRIC.md §5): no empty ground inside the play
 * space. Everything here must be instanced and frustum-culled — this module is
 * allowed to add thousands of objects but only a handful of draw calls.
 *
 * ## Placement is authored, never derived
 *
 * An earlier pass placed braziers by walking the lane polyline and offsetting
 * perpendicular to it. The arithmetic was sound and the result was nonsense —
 * torches in the middle of the road and inside cliff faces — because the lane
 * polyline says where the route *passes*, not where its shoulders are, and no
 * offset recovers that.
 *
 * Every prop here comes from `MapOverlay.props`, placed by hand in the editor
 * (`?edit=1`). This module only draws what it is told to.
 *
 * ## Budget
 *
 * Three draw calls regardless of prop count: lit geometry, the packs' own
 * flames, and the additive sprite flames, one merged mesh each. No real
 * lights — one point light per torch would be dozens of shadow casters, and
 * the renderer's shadow setup is fitted to a single key light. The hot core of
 * a flame sits above the composer's bloom threshold, so its glow is free.
 *
 * ## Every flame moves on its own clock
 *
 * The flames carry an `aFlame` vertex attribute: x is a per-prop phase, y is
 * how far up its own flame the vertex sits. One shader then leans each flame
 * around and flickers it at its own offset, out of a single shared material.
 * The first version animated `material.opacity` instead, which is one number
 * for the whole map and reads as a synchronised pulse — twenty torches
 * breathing in time is unmistakably not fire.
 */

import * as THREE from 'three';
import { roughen } from '@/art/relief';
import { fx } from '@/render/fx';
import type { GameContext, GameModule } from '@/core/contracts';
import { TerrainKey, type TerrainService } from '@/core/services';
import { PACK_ROUGHNESS, propTint } from '@/art/kaykit';
import { PROP_GEOMETRY, propAtlasTexture } from './propGeometry';
import { loadOverlay, type MapOverlay } from './overlay';

export class PropsModule implements GameModule {
  readonly id = 'props';
  readonly order = 110;

  private readonly root = new THREE.Group();
  private terrain!: TerrainService;
  private solidMesh: THREE.Mesh | null = null;
  private fireMesh: THREE.Mesh | null = null;
  private glowMesh: THREE.Mesh | null = null;
  /** Shared by both flame materials, so both read the same clock. */
  private readonly clock = { value: 0 };

  init(ctx: GameContext): void {
    this.root.name = 'props';
    ctx.scene.add(this.root);
    // Terrain must exist first; props sit on its height field.
    this.terrain = ctx.services.get(TerrainKey);
    // Loaded here as well as in the terrain module. The fetch is cached, and
    // the alternative — waiting to be told — would couple this module to the
    // terrain's load order for no benefit. In edit mode the editor calls
    // `rebuild` again on every change, so this only matters for normal play.
    void loadOverlay().then((overlay) => this.rebuild(overlay));
  }

  /**
   * Rebuilds every prop from the overlay.
   *
   * Full rebuild rather than incremental: props are merged into two meshes, so
   * adding one means re-merging anyway, and an author places tens of props, not
   * thousands.
   */
  rebuild(overlay: MapOverlay): void {
    this.clear();
    if (overlay.props.length === 0) return;

    const solid: THREE.BufferGeometry[] = [];
    const fire: THREE.BufferGeometry[] = [];
    const glow: THREE.BufferGeometry[] = [];

    for (const placement of overlay.props) {
      const build = PROP_GEOMETRY[placement.kind];
      if (!build) continue;
      const parts = build();
      const y = this.terrain.heightAt(placement.x, placement.z);
      // Where a prop stands is the only thing distinguishing two torches, so it
      // is also what distinguishes their flames.
      const phase = phaseAt(placement.x, placement.z);

      const place = (geo: THREE.BufferGeometry, into: THREE.BufferGeometry[], flame: boolean): void => {
        // Before placing: the attribute is a fraction of the flame's own
        // height, and after translating to the terrain it would be a fraction
        // of the distance to the world origin.
        if (flame) addFlameAttribute(geo, phase);
        geo.scale(placement.scale, placement.scale, placement.scale);
        geo.rotateY(placement.rot);
        geo.translate(placement.x, y, placement.z);
        into.push(geo);
      };
      for (const g of parts.solid) place(g, solid, false);
      for (const g of parts.fire) place(g, fire, true);
      for (const g of parts.emissive) place(g, glow, true);
    }

    if (solid.length > 0) {
      const merged = mergeGeometries(solid);
      // The KayKit atlas once the pack is loaded, the old flat stone colour
      // when it is not. One material either way, which is what keeps every
      // prop on the map at a single draw call.
      const atlas = propAtlasTexture();
      this.solidMesh = new THREE.Mesh(
        merged,
        atlas
          ? // `color` is the pack-exposure tint, not decoration: unscaled, the
            // light end of the dungeon atlas is over the bloom threshold under
            // this key and a torch renders as a white block. See art/kaykit.ts.
            new THREE.MeshStandardMaterial({
              map: atlas,
              color: propTint(),
              roughness: PACK_ROUGHNESS,
              metalness: 0,
              // Only when something in the batch actually carries one: with
              // no `color` attribute present, this would render every prop
              // black.
              vertexColors: merged.getAttribute('color') !== undefined,
            })
          : new THREE.MeshStandardMaterial({ color: 0x5f574c, roughness: 0.9, metalness: 0.05 }),
      );
      roughen(this.solidMesh.material as THREE.MeshStandardMaterial, fx.relief, 2.6, 1.1);
      this.solidMesh.castShadow = true;
      this.solidMesh.receiveShadow = true;
      this.root.add(this.solidMesh);
    }

    if (fire.length > 0) {
      // The pack's own flame, drawn unlit. `color` multiplies the atlas, chosen
      // so the pale core (#fdd961, luminance 1.5 after this) crosses the
      // composer's 1.05 bloom threshold and the deeper orange body (#faa53a,
      // 1.03) does not. Boosting the whole flame past the threshold instead is
      // what turns a torch into a white blob at overview distance.
      const material = new THREE.MeshBasicMaterial({
        map: propAtlasTexture() ?? undefined,
        color: new THREE.Color(2.4, 2.0, 1.6),
      });
      animateFlame(material, this.clock, { sway: 0.09, flicker: 0.16, alpha: false });
      this.fireMesh = new THREE.Mesh(mergeGeometries(fire), material);
      // Fire is light, not matter: it neither occludes nor casts.
      this.fireMesh.castShadow = false;
      this.fireMesh.receiveShadow = false;
      this.root.add(this.fireMesh);
    }

    if (glow.length > 0) {
      const material = new THREE.MeshBasicMaterial({
        map: flameTexture(),
        // Past white on purpose: additive blending multiplies by this, and it
        // is what carries the core over the composer's 1.05 bloom threshold. A
        // colour clamped to 0xff… renders as a flat orange decal with no glow.
        color: new THREE.Color(2.1, 1.35, 0.62),
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
        blending: THREE.AdditiveBlending,
      });
      animateFlame(material, this.clock, { sway: 0.07, flicker: 0.22, alpha: true });
      this.glowMesh = new THREE.Mesh(mergeGeometries(glow), material);
      this.glowMesh.castShadow = false;
      this.glowMesh.receiveShadow = false;
      this.root.add(this.glowMesh);
    }
  }

  update(dt: number): void {
    // One number for the whole map; every flame's own offset comes out of its
    // vertex attribute, in the shader.
    this.clock.value += dt;
  }

  private clear(): void {
    for (const mesh of [this.solidMesh, this.fireMesh, this.glowMesh]) {
      if (!mesh) continue;
      mesh.geometry.dispose();
      (mesh.material as THREE.Material).dispose();
      mesh.removeFromParent();
    }
    this.solidMesh = null;
    this.fireMesh = null;
    this.glowMesh = null;
  }

  dispose(): void {
    this.clear();
    this.root.removeFromParent();
  }
}

/** The attributes a merge carries, in one fixed order, with their fallbacks. */
const LAYOUT: { name: string; size: number; blank: number[] }[] = [
  { name: 'position', size: 3, blank: [0, 0, 0] },
  { name: 'normal', size: 3, blank: [0, 1, 0] },
  { name: 'uv', size: 2, blank: [0, 0] },
  { name: 'aFlame', size: 2, blank: [0, 0] },
  // Per-prop tint from the bake. White for anything the bake did not tint, so
  // adding one tinted prop does not change the look of the other seventy.
  { name: 'color', size: 3, blank: [1, 1, 1] },
];

/**
 * Concatenates geometries, keeping every attribute any of them carries.
 *
 * Expands to non-indexed *first*, then sizes the buffers. The counts differ
 * between indexed and expanded forms, and sizing from the indexed count
 * silently drops the tail — writes past the end of a `Float32Array` do not
 * throw. That bug once cost the portal its lintel.
 *
 * A part missing an attribute the batch has gets that attribute's fallback
 * rather than being rejected, which is what lets a procedural flame quad and a
 * baked one merge even though only one of them was built from a model.
 */
function mergeGeometries(parts: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const expanded = parts.map((p) => {
    const src = p.index ? p.toNonIndexed() : p;
    if (src !== p) p.dispose();
    return src;
  });

  let count = 0;
  for (const p of expanded) count += p.attributes.position.count;

  const wanted = LAYOUT.filter((a) => expanded.some((p) => p.getAttribute(a.name)));
  const buffers = wanted.map((a) => new Float32Array(count * a.size));
  let o = 0;

  for (const src of expanded) {
    const n = src.attributes.position.count;
    wanted.forEach((a, ai) => {
      const attr = src.getAttribute(a.name) as THREE.BufferAttribute | undefined;
      const buf = buffers[ai]!;
      for (let i = 0; i < n; i++) {
        for (let c = 0; c < a.size; c++) {
          buf[(o + i) * a.size + c] = attr ? attr.array[i * attr.itemSize + c]! : a.blank[c]!;
        }
      }
    });
    o += n;
    src.dispose();
  }

  const out = new THREE.BufferGeometry();
  wanted.forEach((a, ai) => out.setAttribute(a.name, new THREE.BufferAttribute(buffers[ai]!, a.size)));
  out.computeBoundingSphere();
  return out;
}

/**
 * A stable number in [0, 1) for a position on the map.
 *
 * Not `Math.random()`: the editor rebuilds every prop on every change, and a
 * flame that jumps to a new phase when an unrelated barrel moves is visible.
 */
function phaseAt(x: number, z: number): number {
  const h = Math.imul(Math.round(x * 16) | 0, 0x9e3779b1) ^ Math.imul(Math.round(z * 16) | 0, 0x85ebca6b);
  return ((h >>> 8) & 0xffff) / 0x10000;
}

/**
 * Tags a flame geometry with `aFlame` = (phase, height fraction).
 *
 * The height fraction is what keeps the shader's sway anchored: a vertex at
 * the base of the flame does not move at all, and the tip moves most, so the
 * flame leans instead of sliding off its torch.
 */
function addFlameAttribute(geo: THREE.BufferGeometry, phase: number): void {
  const pos = geo.getAttribute('position');
  geo.computeBoundingBox();
  const box = geo.boundingBox!;
  const base = box.min.y;
  const span = Math.max(box.max.y - base, 1e-6);
  const data = new Float32Array(pos.count * 2);
  for (let i = 0; i < pos.count; i++) {
    data[i * 2] = phase;
    data[i * 2 + 1] = (pos.getY(i) - base) / span;
  }
  geo.setAttribute('aFlame', new THREE.BufferAttribute(data, 2));
}

/**
 * Makes a material sway and flicker per flame, off one shared clock.
 *
 * `onBeforeCompile` rather than a `ShaderMaterial`: everything else about these
 * materials — the map, the additive blending, the colour that carries the core
 * over the bloom threshold — is stock `MeshBasicMaterial` behaviour, and
 * reimplementing it to add two sines would be a much larger surface to get
 * wrong.
 */
function animateFlame(
  material: THREE.MeshBasicMaterial,
  clock: { value: number },
  opts: { sway: number; flicker: number; alpha: boolean },
): void {
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uTime = clock;
    shader.uniforms.uSway = { value: opts.sway };
    shader.uniforms.uFlicker = { value: opts.flicker };

    shader.vertexShader = `
      attribute vec2 aFlame;
      varying vec2 vFlame;
      uniform float uTime;
      uniform float uSway;
      ${shader.vertexShader}
    `.replace(
      '#include <begin_vertex>',
      `#include <begin_vertex>
       vFlame = aFlame;
       // Squared, so the sway is nothing at the wick and everything at the tip.
       float lean_ = aFlame.y * aFlame.y;
       float ph_ = aFlame.x * 6.2831853;
       transformed.x += sin(uTime * 6.1 + ph_ * 7.0) * uSway * lean_;
       transformed.z += cos(uTime * 5.3 + ph_ * 5.0) * uSway * lean_;
       // Breathing, not bobbing: the base stays on the torch.
       transformed.y += sin(uTime * 7.7 + ph_ * 3.0) * uSway * 0.55 * aFlame.y;`,
    );

    shader.fragmentShader = `
      varying vec2 vFlame;
      uniform float uTime;
      uniform float uFlicker;
      ${shader.fragmentShader}
    `.replace(
      '#include <map_fragment>',
      `#include <map_fragment>
       {
         float ph_ = vFlame.x * 6.2831853;
         // Two incommensurate rates, so the pattern does not repeat on any
         // period an eye can lock onto.
         float f_ = 1.0
           + uFlicker * sin(uTime * 11.3 + ph_ * 9.0)
           + uFlicker * 0.55 * sin(uTime * 17.9 + ph_ * 4.0);
         diffuseColor.rgb *= f_;
         ${opts.alpha ? 'diffuseColor.a *= clamp(f_, 0.0, 1.0);' : ''}
       }`,
    );
  };
  // Two flame materials with different injections share one program cache
  // otherwise, and the second one silently gets the first one's shader.
  material.customProgramCacheKey = () => `flame-${opts.sway}-${opts.flicker}-${opts.alpha}`;
}

/**
 * A teardrop flame with a hot core, drawn once and shared.
 *
 * Canvas rather than the material pipeline: this is a single sprite with an
 * alpha falloff, not a tiling surface, so toroidal noise and Sobel normals
 * would be paying for properties it has none of.
 */
let flameTex: THREE.CanvasTexture | null = null;

function flameTexture(): THREE.CanvasTexture {
  if (flameTex) return flameTex;
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const g = canvas.getContext('2d')!;
  g.clearRect(0, 0, size, size);

  g.beginPath();
  g.moveTo(size / 2, 6);
  g.bezierCurveTo(size * 0.86, size * 0.42, size * 0.8, size * 0.92, size / 2, size * 0.96);
  g.bezierCurveTo(size * 0.2, size * 0.92, size * 0.14, size * 0.42, size / 2, 6);
  const body = g.createLinearGradient(0, size, 0, 0);
  body.addColorStop(0, 'rgba(255, 96, 16, 0.05)');
  body.addColorStop(0.25, 'rgba(255, 128, 26, 0.85)');
  body.addColorStop(0.7, 'rgba(255, 190, 80, 0.95)');
  body.addColorStop(1, 'rgba(255, 244, 210, 0.6)');
  g.fillStyle = body;
  g.fill();

  const core = g.createRadialGradient(size / 2, size * 0.66, 2, size / 2, size * 0.66, size * 0.26);
  core.addColorStop(0, 'rgba(255, 250, 226, 0.95)');
  core.addColorStop(1, 'rgba(255, 200, 90, 0)');
  g.fillStyle = core;
  g.beginPath();
  g.ellipse(size / 2, size * 0.66, size * 0.2, size * 0.3, 0, 0, Math.PI * 2);
  g.fill();

  flameTex = new THREE.CanvasTexture(canvas);
  flameTex.colorSpace = THREE.SRGBColorSpace;
  return flameTex;
}
