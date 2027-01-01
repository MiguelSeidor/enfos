/**
 * Authored characters. Owner: CHARACTERS.
 *
 * A character that arrives from an artist already has the three things this
 * project generates badly: a skeleton placed by hand, skin weights painted by
 * hand, and animation authored rather than derived. The sensible thing is to
 * use all three and contribute nothing.
 *
 * So this path does not touch `rig/rig.ts`, `anim/clips.ts` or the proximity
 * weighting. It loads the file, normalises it to the roster's height, and hands
 * the mesh and its own clips to `bakeImportedVat`, which produces exactly the
 * textures the instanced creep renderer already consumes. Everything downstream
 * is unchanged.
 *
 * ## What a file has to arrive as
 *
 * - **One GLB**, mesh and texture together.
 * - **Under 16,384 vertices**, and realistically far under: the vertex
 *   animation texture is one texel per vertex per frame, so a creature's whole
 *   animation set costs `vertices x frames x 16` bytes. Around 2,000 vertices
 *   is 6 MB, which is the same order as a procedural creep.
 * - **Clips named with our ids** (`idle`, `walk`, `run`, `attack`, `cast`,
 *   `hit`, `death`). A missing id falls back to `idle`.
 *
 * Downloads rarely arrive that way. `tools/` holds the conversion: merge the
 * submeshes, weld (a split FBX commonly carries six times the vertices it
 * needs), decimate carrying the skin attributes, trim each clip to the window
 * that actually holds motion, and write one GLB.
 *
 * Licences for everything under `public/models/` are recorded in
 * `public/models/LICENSES.md`. An asset without a recorded licence must not be
 * used -- see the asset policy in ARCHITECTURE.md.
 */

import * as THREE from 'three';
import { lightBodies } from './lightBodies';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { CLIP_IDS, type ClipId } from '../anim/clips';
import { shadeBody } from '@/art/bodyShading';
import { PACK_ROUGHNESS, packTint } from '@/art/kaykit';
import { CHARACTER_SHADING } from '@/render/lighting';
import type { ImportedSource } from '../anim/vatImported';

/**
 * A rigid object that rides on one of the character's bones.
 *
 * Bound to a single bone at full weight, which is the whole reason this works:
 * nothing is interpolated, so nothing deforms, and the piece follows every clip
 * for free because the clips move the bone. It is how the orc's axe behaves,
 * except the orc's came rigged inside its own pack and these are separate files
 * -- a hero generated from a portrait has to be generated with empty hands or
 * the auto-rigger reads the weapon as a limb.
 *
 * `scale`, `rot` and `pos` are in the BONE's own space, which is the
 * character's unscaled authoring space, not metres. See the note where they
 * are set in the manifest.
 */
export interface AuthoredAttachment {
  /** Path under `public/`, e.g. `/models/parts/bulwark-hammer.glb`. */
  url: string;
  /** Exact bone name to ride on, e.g. `CC_Base_R_Hand`. */
  bone: string;
  /** Uniform scale in the bone's space. */
  scale: number;
  /** XYZ Euler in radians. */
  rot?: [number, number, number];
  /** Offset in the bone's space, applied after the rotation. */
  pos?: [number, number, number];
}

export interface AuthoredEntry {
  url: string;
  /** Height in metres the character is scaled to, measured on its own box. */
  height: number;
  /** Yaw in radians for a character not authored facing +Z, the way the engine faces. */
  yawOffset?: number;
  /** Rigid pieces carried on named bones: weapons, shields, a halo. */
  attachments?: AuthoredAttachment[];
  /**
   * Closes the hands, because the motions do not.
   *
   * Body mocap clips leave the fingers dead straight: the
   * middle finger measures a tip-to-knuckle ratio of 0.96 out of a possible
   * 1.0. A hand like that cannot hold anything -- a weapon placed perfectly
   * inside it still reads as resting against an open palm, which is what four
   * rounds of moving the weapon failed to fix because the weapon was never the
   * problem.
   *
   * `match` picks the finger bones, `angle` is radians per joint. The axis is
   * Z and its sign mirrors per side; both were found by sweeping every axis
   * and measuring which one shortened that ratio, not by assuming a
   * convention.
   */
  fists?: { match: string; angle: number };
  /**
   * Turns on a bone every frame, after the clip has written it.
   *
   * Not the same thing as `fists`, and the difference is why this exists. A
   * static pose set at load survives only where the clips do not animate that
   * bone -- fingers, once their tracks are stripped. An arm IS animated, and
   * stripping its tracks would throw the animation away, so the only place a
   * nudge can live is after the mixer has run.
   *
   * It is what "move the arm" means: the shield stays where it belongs on the
   * arm and the arm opens, instead of the shield being shoved off the body.
   */
  boneNudges?: { bone: string; axis: [number, number, number]; angle: number }[];
}

/**
 * Character id -> file. A character absent from here uses the procedural
 * builder, which is what lets authored creatures arrive one at a time.
 */
export const AUTHORED_MANIFEST: Record<string, AuthoredEntry> = {
  // ── KayKit cast ───────────────────────────────────────────────────────
  //
  // This build swaps the whole cast for KayKit's stylised low-poly characters
  // (kaylousberg.com). The gameplay ids are untouched on purpose: balance, the
  // wave composer and every ability still address `cleaver` and `spinebolt`,
  // so only the art behind the name changed.
  //
  // What this buys, measured: the orc carried 130 bones in a 4.7 MB file; each
  // of these carries 23 in about 1.1 MB. Every character in both packs is
  // bound to the same `Rig_Medium`, which is also why one animation library
  // serves all of them.
  //
  // Every creep is humanoid now, where the old cast had a quadruped toad among
  // them, so HEIGHT is what carries the silhouette difference at 79 px. They
  // are spread deliberately rather than left at the pack's own: four skeletons
  // of identical height read as one creature repeated.
  //
  // The number here is the FINISHED height in metres before `EnemyDef.scale`
  // multiplies it, so the figure on the field is `height * scale`. The two
  // have to be read together or a creep with scale 1.15 quietly becomes the
  // tallest thing in the match.
  //
  // The four free skeletons, unchanged:
  'creep.cleaver': { url: '/models/skeleton-warrior.glb', height: 2.0 },
  'creep.duskrunner': { url: '/models/skeleton-minion.glb', height: 1.55 },
  'creep.spinebolt': { url: '/models/skeleton-mage.glb', height: 1.8 },
  // The rogue moves off the Rompehuesos and onto the Acechador, which is the
  // reading it always had: light, two blades, nothing like a 480-health
  // bruiser. The Rompehuesos is the orc below.
  'creep.prowler': { url: '/models/skeleton-rogue.glb', height: 1.9 },

  // The paid packs. Three bands, and they are the whole point of buying them:
  // a wave of 1.6 m skirmishers with one 2.9 m thing walking through it reads
  // instantly, and six waves of identical-height skeletons never did.
  //
  // Small, 1.6-1.8:
  'creep.bramble': { url: '/models/plant-warrior.glb', height: 1.75 },
  'creep.corvus': { url: '/models/avian-swordsman.glb', height: 1.7 },
  // Man-sized to a little over, 2.1-2.4:
  'creep.necromancer': { url: '/models/skeleton-necromancer.glb', height: 2.1 },
  'creep.automaton': { url: '/models/automaton-4gtn.glb', height: 2.3 },
  // Giants, 2.4-2.6 before scale, so 2.75-2.9 on the field -- taller than
  // Bulwark, who is the tallest hero at 2.62. That is deliberate: these three
  // are the ones the player is supposed to see coming.
  'creep.ossuary': { url: '/models/skeleton-golem.glb', height: 2.4 },
  'creep.breaker': { url: '/models/orc-brute.glb', height: 2.6 },
  'creep.bastion': { url: '/models/monstrosity.glb', height: 2.5 },
  // -- Heroes ------------------------------------------------------------
  //
  // The long block that used to live here solved a hammer and a shield onto
  // hands that were never posed to grip: a quarter of a metre of
  // offset from wrist to fist, one axis for the haft and another for the
  // head, and a measured 12-35 degrees of wrist travel that made "hangs along
  // the arm at rest" and "swings clear mid-attack" impossible to satisfy at
  // the same time.
  //
  // None of it is needed here. KayKit characters carry their weapons in the
  // mesh and, where they do not, they carry handslot.r and handslot.l bones
  // the artist put there for exactly this. It is the single biggest saving in
  // the whole swap, and it is worth stating plainly: the problem was never
  // 3D, it was buying rigs that were not built to hold anything.
  'hero.bulwark': { url: '/models/hero-bulwark.glb', height: 2.62 },
  'hero.oracle': { url: '/models/hero-oracle.glb', height: 2.5 },
  'hero.talon': { url: '/models/hero-talon.glb', height: 2.5 },
  'hero.vesper': { url: '/models/hero-vesper.glb', height: 2.5 },
};

export interface AuthoredCharacter extends ImportedSource {
  materials: THREE.Material[];
  /** Cada malla con su versión de menos triángulos. Ver `lightBodies.ts`. */
  light?: ReadonlyMap<THREE.BufferGeometry, THREE.BufferGeometry>;
  /** Carried through to the view, which applies them after each mixer tick. */
  boneNudges?: { bone: string; axis: [number, number, number]; angle: number }[];
}

/**
 * Collapses the empty wrapper chains a merged FBX leaves in front of every
 * bone.
 *
 * The conversion in tools/ merges one FBX per animation, and each merge left
 * an empty Object3D in front of every bone. They nest, so the real ork_Hips
 * sits at the end of a chain of forty ork_Hips_N wrappers, and the same holds
 * for all 136 bones: 5,684 nodes to express a skeleton of 136.
 *
 * That cost lands twice. Every clone of the character allocates and walks all
 * 5,684 nodes each frame, which is what made five orcs stutter. And three
 * binds animation tracks to nodes BY NAME, so the wrappers put eleven bone
 * names in play twice and a track could bind to a node that drives no
 * vertices, which is the likeliest reason a weapon stops following the hand.
 *
 * Splicing out every wrapper takes the orc to 371 nodes with no duplicated
 * bone name left, no animation track unresolved, and the walk stride
 * unchanged at 0.328 m. A node is only spliced when it is not a bone, not a
 * mesh, has exactly one child, and is named by no animation track, so this is
 * safe on a file that does not have the problem: nothing matches and nothing
 * moves.
 *
 * The asset should really be exported without them. This runs at load because
 * it is cheap, it is general, and it does not need the file rebuilt.
 */
function pruneToSkeleton(
  root: THREE.Object3D,
  mesh: THREE.SkinnedMesh,
  clips: readonly THREE.AnimationClip[],
): number {
  const bones = new Set<THREE.Object3D>(mesh.skeleton.bones);
  // A node an animation track names has to survive, whatever else it looks
  // like, or the track silently stops driving anything.
  const animated = new Set<string>();
  for (const clip of clips) {
    for (const track of clip.tracks) animated.add(track.name.split('.')[0]!);
  }

  const splice = (node: THREE.Object3D): boolean => {
    const parent = node.parent;
    if (!parent || node === root) return false;
    if (bones.has(node) || (node as THREE.Mesh).isMesh) return false;
    if (node.children.length !== 1) return false;
    if (animated.has(node.name)) return false;
    const child = node.children[0]!;

    // Only an identity wrapper may go, and that restriction is not caution, it
    // is correctness. Folding a wrapper's transform into its child lasts
    // exactly until an animation track writes that child's position and
    // quaternion, which it does every frame, throwing the folded-in value away.
    // The body survived it because these wrappers are identity; anything that
    // was not would have been silently dropped, which is how the props ended up
    // detached from the orc.
    node.updateMatrix();
    const e = node.matrix.elements;
    const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
    for (let i = 0; i < 16; i++) if (Math.abs(e[i]! - IDENTITY[i]!) > 1e-6) return false;

    parent.add(child);
    node.removeFromParent();
    return true;
  };

  let removed = 0;
  // Repeat until the tree stops shrinking: the chains are nested, so collapsing
  // one link exposes the next.
  for (;;) {
    const candidates: THREE.Object3D[] = [];
    root.traverse((o) => candidates.push(o));
    let cut = 0;
    for (const node of candidates) if (splice(node)) cut++;
    removed += cut;
    if (cut === 0) break;
  }
  return removed;
}

const loader = new GLTFLoader();
const loaded = new Map<string, AuthoredCharacter>();
const warned = new Set<string>();

export function hasAuthored(id: string): boolean {
  return loaded.has(id);
}

export function getAuthored(id: string): AuthoredCharacter | null {
  return loaded.get(id) ?? null;
}

/**
 * Loads every manifested character.
 *
 * Runs at boot, before anything can spawn, because the bake is synchronous and
 * a character that arrives late would simply be absent from a batch already
 * built. Never rejects: a file that fails to load leaves its creature on the
 * procedural builder.
 */
export async function preloadAuthored(): Promise<void> {
  await Promise.all(
    Object.entries(AUTHORED_MANIFEST).map(async ([id, entry]) => {
      try {
        const gltf = await loader.loadAsync(entry.url);
        const root = gltf.scene;
        let mesh: THREE.SkinnedMesh | null = null;
        root.traverse((o) => {
          if (!mesh && (o as THREE.SkinnedMesh).isSkinnedMesh) mesh = o as THREE.SkinnedMesh;
        });
        if (!mesh) throw new Error('no skinned mesh in the file');
        const skinned: THREE.SkinnedMesh = mesh;

        pruneToSkeleton(root, skinned, gltf.animations);

        // Attachments go on AFTER the prune, which walks the tree removing
        // anything the skeleton does not need and would take a hammer with it,
        // and BEFORE the measurement below, which must see the character alone:
        // a maul held overhead would otherwise count towards his height and
        // shrink him to compensate.
        root.updateMatrixWorld(true);
        const box = new THREE.Box3().setFromObject(root);
        const size = box.getSize(new THREE.Vector3());
        // `bodyHeight` is written by `tools/kaykit-to-character.mjs`, which
        // measures the character before merging its weapons in. Without it a
        // sword that hangs below the boots or a bow held overhead counts
        // towards the height and the roster's number shrinks the person to
        // make room for the weapon. Models with no gear carry no such field
        // and fall back to the box, which for them is the same thing.
        const authoredHeight = (skinned.userData?.bodyHeight as number | undefined) ?? size.y;
        root.scale.setScalar(entry.height / Math.max(authoredHeight, 1e-6));
        // Same once-only pattern the loader already uses below, so a bad
        // attachment names itself once instead of every frame.
        const say = (key: string, line: string) => {
          if (warned.has(key)) return;
          warned.add(key);
          console.warn(line);
        };
        for (const att of entry.attachments ?? []) {
          let bone: THREE.Bone | null = null;
          root.traverse((o) => {
            if (!bone && (o as THREE.Bone).isBone && o.name === att.bone) bone = o as THREE.Bone;
          });
          if (!bone) {
            say(`${id}:${att.bone}`, `[authored] ${id}: no bone named ${att.bone}`);
            continue;
          }
          try {
            const part = await loader.loadAsync(att.url);
            const holder = new THREE.Group();
            holder.name = `attach:${att.bone}`;
            holder.scale.setScalar(att.scale);
            if (att.rot) holder.rotation.set(att.rot[0], att.rot[1], att.rot[2]);
            if (att.pos) holder.position.set(att.pos[0], att.pos[1], att.pos[2]);
            part.scene.traverse((o) => {
              const m = (o as THREE.Mesh).material as THREE.MeshStandardMaterial | undefined;
              if (m && m.map) m.map.colorSpace = THREE.SRGBColorSpace;
            });
            holder.add(part.scene);
            (bone as THREE.Bone).add(holder);
          } catch (err) {
            say(`${id}:${att.url}`, `[authored] ${id}: ${att.url} failed: ${String(err)}`);
          }
        }
        if (entry.yawOffset) root.rotation.y += entry.yawOffset;
        root.updateMatrixWorld(true);

        if (entry.fists) {
          const rx = new RegExp(entry.fists.match, 'i');
          const axis = new THREE.Vector3(0, 0, 1);
          let closed = 0;
          root.traverse((o) => {
            if (!(o as THREE.Bone).isBone || !rx.test(o.name)) return;
            const sign = o.name.includes('_R_') ? 1 : -1;
            o.quaternion.multiply(
              new THREE.Quaternion().setFromAxisAngle(axis, sign * entry.fists!.angle),
            );
            closed++;
          });
          // And the clips lose their finger tracks. Without this the pose above
          // survives exactly one frame: every clip carries rotation tracks for
          // all thirty finger joints and would straighten them again the moment
          // the mixer ran.
          for (const clip of gltf.animations) {
            clip.tracks = clip.tracks.filter((track) => !rx.test(track.name.split('.')[0]));
          }
          if (closed === 0 && !warned.has(`${id}:fists`)) {
            warned.add(`${id}:fists`);
            console.warn(`[authored] ${id}: fists.match matched no bones`);
          }
          root.updateMatrixWorld(true);
        }

        const clips = new Map<ClipId, THREE.AnimationClip>();
        const byName = new Map(gltf.animations.map((c) => [c.name, c]));
        for (const cid of CLIP_IDS) {
          const clip = byName.get(cid);
          if (clip) clips.set(cid, clip);
        }
        if (clips.size === 0 && gltf.animations.length > 0) {
          clips.set('idle', gltf.animations[0]!);
        }
        if (clips.size === 0) throw new Error('no clips in the file');

        // A character can carry more than one material: this orc has one for
        // the body and one for its axes, each with its own texture, drawn as
        // two groups of the same mesh. Keeping only the first would leave the
        // second group's triangles pointing at a material that is not there.
        const materials = (
          Array.isArray(skinned.material) ? skinned.material : [skinned.material]
        ) as THREE.MeshStandardMaterial[];
        // Tone mapping happens in the composer, so an imported colour map has
        // to be flagged sRGB or the character renders washed out.
        for (const material of materials) {
          if (material.map) material.map.colorSpace = THREE.SRGBColorSpace;
          // And fit the pack art to this scene's key light, which is where
          // every white-silhouette character came from: bone, plate and white
          // cloth all sit above the bloom threshold unscaled, and the 0.6
          // roughness the converter bakes puts a sheen over the rest. The one
          // place both can be applied, since the renderer takes these
          // materials straight off the GLB. See art/kaykit.ts.
          material.color.multiply(packTint());
          material.roughness = PACK_ROUGHNESS;
          material.metalness = 0;
          // Units see less of the sky IBL than the world does, for the reason
          // `CHARACTER_SHADING` gives. The procedural builder has always
          // applied this; the authored path did not, so every pack character
          // was carrying a full-strength, shading-free ambient from the sky on
          // top of the key -- which is most of why bone went flat white in the
          // sun while the same skull in shade kept its eye sockets.
          material.envMapIntensity = CHARACTER_SHADING.envMapIntensity;
          // Lo que está pintado casi blanco --- hueso, tela clara --- seguía
          // quemándose al sol, y todo lo demás parecía del mismo plástico.
          material.onBeforeCompile = shadeBody;
        }

        const light = await lightBodies(entry.url, root);
        loaded.set(id, { root, mesh: skinned, clips, materials, boneNudges: entry.boneNudges, light });
      } catch (err) {
        if (!warned.has(id)) {
          warned.add(id);
          console.warn(
            `[authored] ${id}: could not load ${entry.url}, using the procedural builder`,
            err,
          );
        }
      }
    }),
  );
}
