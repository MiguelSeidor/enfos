/**
 * Geometry for the editor's placeable props. Owner: TERRAIN.
 *
 * One builder per `PropKind`, each returning geometry in local space with its
 * base at y=0, so the placer only has to translate to the terrain height.
 *
 * Kept apart from `props.ts` because that module's job is placement and
 * batching; this one's is shape.
 *
 * ## Three sources, in order
 *
 * 1. The KayKit bake (`public/models/dungeon-props.glb`), which is what the
 *    game actually ships and the only source that looks like the rest of the
 *    art.
 * 2. The procedural shapes below, for the five kinds that existed before the
 *    packs did. They are the fallback when the GLB is missing — a 404 should
 *    cost the map its polish, not its props — and the source of the additive
 *    flame, which no pack provides.
 * 3. A plain box, for a dressing kind whose bake is missing. Ugly on purpose:
 *    it keeps the editor placeable and it is obvious something is wrong.
 */

import * as THREE from 'three';
import { PROP_KINDS } from './overlay';

/** Parts and the material slot each belongs to. */
export interface PropParts {
  /** Lit stone/wood geometry. */
  solid: THREE.BufferGeometry[];
  /**
   * The pack's own flame, painted in the atlas: drawn unlit and animated.
   *
   * This is real geometry, not a sprite, so it occludes and is occluded like
   * the rest of the model and matches the pack's style exactly. Empty for
   * every prop the pack paints unlit.
   */
  fire: THREE.BufferGeometry[];
  /**
   * Additive sprite quads — the game's own flame, for a lit prop the pack
   * paints no fire on, and for the procedural fallbacks. Empty for most props.
   */
  emissive: THREE.BufferGeometry[];
}

/**
 * Two crossed additive quads at a point.
 *
 * Crossed because a single billboard vanishes when seen edge-on, and the RTS
 * camera does rotate.
 */
function flameQuads(w: number, h: number, at: THREE.Vector3Like): THREE.BufferGeometry[] {
  const out: THREE.BufferGeometry[] = [];
  for (const rot of [0, Math.PI / 2]) {
    const q = new THREE.PlaneGeometry(w, h);
    q.rotateY(rot);
    q.translate(at.x, at.y, at.z);
    out.push(q);
  }
  return out;
}

function torch(): PropParts {
  const post = new THREE.CylinderGeometry(0.1, 0.16, 2.4, 6);
  post.translate(0, 1.2, 0);
  const head = new THREE.CylinderGeometry(0.26, 0.14, 0.42, 8);
  head.translate(0, 2.5, 0);
  return { solid: [post, head], fire: [], emissive: flameQuads(0.85, 1.15, { x: 0, y: 3.15, z: 0 }) };
}

function brazier(): PropParts {
  const foot = new THREE.CylinderGeometry(0.5, 0.62, 0.28, 8);
  foot.translate(0, 0.14, 0);
  const shaft = new THREE.CylinderGeometry(0.24, 0.36, 1.1, 6);
  shaft.translate(0, 0.83, 0);
  const bowl = new THREE.CylinderGeometry(0.62, 0.3, 0.44, 10);
  bowl.translate(0, 1.6, 0);
  const rim = new THREE.TorusGeometry(0.62, 0.08, 5, 12);
  rim.rotateX(Math.PI / 2);
  rim.translate(0, 1.82, 0);
  return {
    solid: [foot, shaft, bowl, rim],
    fire: [],
    emissive: flameQuads(1.35, 1.8, { x: 0, y: 2.65, z: 0 }),
  };
}

function rock(): PropParts {
  // Three overlapping low-poly boulders at different sizes, so a placed rock
  // reads as an outcrop rather than as one repeated ball.
  const parts: THREE.BufferGeometry[] = [];
  const sizes: [number, number, number, number][] = [
    [0.85, 0, 0, 0],
    [0.55, 0.7, -0.15, 0.35],
    [0.42, -0.6, -0.2, -0.3],
  ];
  for (const [r, dx, dy, dz] of sizes) {
    const g = new THREE.DodecahedronGeometry(r, 0);
    g.scale(1, 0.75, 1);
    g.translate(dx, r * 0.6 + dy, dz);
    parts.push(g);
  }
  return { solid: parts, fire: [], emissive: [] };
}

function pillar(): PropParts {
  const plinth = new THREE.BoxGeometry(1.1, 0.35, 1.1);
  plinth.translate(0, 0.175, 0);
  const shaft = new THREE.CylinderGeometry(0.32, 0.4, 3.2, 8);
  shaft.translate(0, 1.95, 0);
  const capital = new THREE.BoxGeometry(0.9, 0.3, 0.9);
  capital.translate(0, 3.7, 0);
  // Broken top: the pillar is a ruin, not scaffolding.
  const broken = new THREE.CylinderGeometry(0.22, 0.3, 0.5, 8);
  broken.rotateZ(0.22);
  broken.translate(0.1, 4.05, 0);
  return { solid: [plinth, shaft, capital, broken], fire: [], emissive: [] };
}

function banner(): PropParts {
  const pole = new THREE.CylinderGeometry(0.07, 0.09, 3.6, 6);
  pole.translate(0, 1.8, 0);
  const arm = new THREE.BoxGeometry(0.9, 0.08, 0.08);
  arm.translate(0.42, 3.4, 0);
  const cloth = new THREE.PlaneGeometry(0.8, 1.6);
  cloth.translate(0.42, 2.55, 0);
  return { solid: [pole, arm, cloth], fire: [], emissive: [] };
}

/** The procedural shapes, kept as the fallback and as the source of fire. */
const PROCEDURAL: Record<string, () => PropParts> = {
  torch,
  brazier,
  rock,
  pillar,
  banner,
};

/**
 * Size of the last-resort box, in metres, matching what the bake would have
 * produced. Only ever seen if `dungeon-props.glb` failed to load.
 */
const BOX_SIZE: Record<string, [number, number]> = {
  barrel: [0.9, 1.5],
  crate: [1.3, 1.9],
  chest: [1.1, 1.1],
  rubble: [0.9, 0.8],
  tree: [1.0, 7.2],
  treeDead: [1.0, 6.4],
  treeSmall: [0.8, 4.8],
  fence: [2.4, 1.8],
  grave: [1.1, 1.6],
  bones: [0.7, 0.3],
  lantern: [0.5, 3.4],
};

/**
 * Baked KayKit geometry, by kind, once `preloadProps` has run.
 *
 * Empty until then, and `PROP_GEOMETRY` falls back, so the map and the editor
 * still work if the file is missing.
 */
const BAKED_SOLID = new Map<string, THREE.BufferGeometry[]>();
/** The pack's own flame triangles, split out of the atlas by the bake. */
const BAKED_FIRE = new Map<string, THREE.BufferGeometry[]>();
/** Where to put the game's own flame, for a lit prop the pack paints unlit. */
const BAKED_GLOW = new Map<string, THREE.Vector3>();

/** The atlas every baked prop samples. Null until the pack is loaded. */
let propAtlas: THREE.Texture | null = null;

export function propAtlasTexture(): THREE.Texture | null {
  return propAtlas;
}

/**
 * Loads `dungeon-props.glb`, baked by `tools/kaykit-to-props.mjs`.
 *
 * The bake splits each model in two by what the atlas paints on it: `__solid`
 * is the body, `__emissive` is the flame. A lit prop the pack paints no flame
 * on — the Halloween lantern is the only one — carries a `glow` point in its
 * node extras instead, measured at the centre of its lantern head.
 */
export async function preloadProps(url = '/models/dungeon-props.glb'): Promise<void> {
  const { GLTFLoader } = await import('three/examples/jsm/loaders/GLTFLoader.js');
  const gltf = await new Promise<{ scene: THREE.Object3D } | null>((resolve) => {
    new GLTFLoader().load(url, (g) => resolve(g as never), undefined, () => resolve(null));
  });
  if (!gltf) return;

  gltf.scene.updateWorldMatrix(true, true);
  gltf.scene.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh) return;
    const [kind, slot] = mesh.name.split('__');
    if (!kind || (slot !== 'solid' && slot !== 'emissive')) return;
    const geo = mesh.geometry.clone();
    geo.applyMatrix4(mesh.matrixWorld);
    (slot === 'solid' ? BAKED_SOLID : BAKED_FIRE).set(kind, [geo]);
    const glow = mesh.userData?.glow as [number, number, number] | undefined;
    if (glow) BAKED_GLOW.set(kind, new THREE.Vector3(...glow));
    const mat = (Array.isArray(mesh.material) ? mesh.material[0] : mesh.material) as THREE.MeshStandardMaterial;
    if (mat?.map && !propAtlas) propAtlas = mat.map;
  });
}

/** Discards any part list, so a fallback's unused halves are not leaked. */
function dispose(parts: THREE.BufferGeometry[]): void {
  for (const g of parts) g.dispose();
}

function build(kind: string): PropParts {
  const baked = BAKED_SOLID.get(kind);
  if (baked) {
    const fire = BAKED_FIRE.get(kind) ?? [];
    const glow = BAKED_GLOW.get(kind);
    // One flame per prop, never two. The pack's painted flame when it has one;
    // the game's additive sprite at the marked point when it does not; and for
    // a kind that is neither, whatever the procedural shape carried.
    let emissive: THREE.BufferGeometry[] = [];
    if (fire.length === 0) {
      if (glow) emissive = flameQuads(0.5, 0.7, glow);
      else {
        const fallback = PROCEDURAL[kind]?.();
        if (fallback) {
          dispose(fallback.solid);
          emissive = fallback.emissive;
        }
      }
    }
    return { solid: baked.map((g) => g.clone()), fire: fire.map((g) => g.clone()), emissive };
  }

  const procedural = PROCEDURAL[kind];
  if (procedural) return procedural();

  const [w, h] = BOX_SIZE[kind] ?? [1, 1];
  const box = new THREE.BoxGeometry(w, h, w);
  box.translate(0, h / 2, 0);
  return { solid: [box], fire: [], emissive: [] };
}

/**
 * One builder per `PropKind`.
 *
 * Built from the editor's own kind list rather than from whatever the bake
 * happened to contain, so a kind the editor offers always has geometry: the
 * two cannot drift apart silently.
 */
export const PROP_GEOMETRY: Record<string, () => PropParts> = Object.fromEntries(
  PROP_KINDS.map((kind) => [kind, (): PropParts => build(kind)]),
);
