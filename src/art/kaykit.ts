/**
 * Fitting KayKit's art to this scene's light rig.
 *
 * Every pack asset — the heroes, the creeps, the map props, and the palette the
 * terrain is painted from — carries colour authored for a neutral viewer: an
 * ambient light and a soft directional, which is how the pack's own sample
 * renders are lit. This game's key light is a `DirectionalLight` at **8.2**
 * (`render/lighting.ts`), and the composer thresholds bloom at 1.05.
 *
 * Dropped in unscaled, the consequence is not subtle and it is not a matter of
 * taste. A Lambert surface under that key returns roughly
 *
 *     8.2 × cos(theta) / PI  ≈  2.1  ×  albedo
 *
 * so anything the pack painted above about 0.5 linear — bone, white cloth,
 * plate armour, the lit end of the floor atlas, the body of a torch — leaves
 * the shader over 1.0 and lands on the far side of the bloom threshold. It
 * renders as a white silhouette with no detail at all, and no amount of tuning
 * the albedo of one asset fixes the other seven.
 *
 * Measured, before this existed: the restyled terrain came out 50% brighter in
 * mean than the terrain it replaced and clipped a channel on 20–59% of ground
 * pixels against 2–9%; Bulwark and the skeletons rendered as featureless white
 * figures; the torches rendered as white blocks with a flame on top.
 *
 * So: one scalar, applied once per pack-sourced material, kept here rather than
 * copied into four files so that re-grading the whole art style is one number.
 * It is deliberately NOT baked into the GLBs — the assets are correct, this
 * scene is bright, and a future mood with a gentler key should be able to turn
 * this up without re-converting anything.
 */

import * as THREE from 'three';

/**
 * How much of a pack colour this scene's lighting should actually see.
 *
 * Fitted, not guessed: the value that puts the restyled ground's mean and its
 * clipped-pixel count back on top of the terrain it replaced, across the five
 * frames `tools/terrain-shots.mjs` takes.
 */
export const PACK_EXPOSURE = 0.45;

/**
 * The same, for the characters.
 *
 * Lower than the terrain's, and measured rather than chosen. `tools/brillo.mjs`
 * masks each body on screen and reports what fraction of it has lost its
 * shading: at 0.45 a skeleton standing in the sun was 34% flat white with its
 * eye sockets gone, while the same skeleton two metres away in shade was at 0%
 * and fine. Sweeping the character materials in place and looking at
 * the result put it here: the sockets come back, the bloom haloes around the
 * skulls and the white sparks on their weapons go, bone keeps a gradient over
 * the back of the skull where there is no geometry to shade it, and the
 * heroes' cloth has not gone grey -- which it starts to do by 0.20.
 *
 * It has to be its own number because the terrain reads the one above. The
 * lane and the basin were fitted at 0.45 and are what the camera looks at for
 * the whole match; dragging them down to fix a skull is not a trade worth
 * making, and was not necessary.
 */
export const PACK_EXPOSURE_CHARACTER = 0.28;

/**
 * The same, for the map props.
 *
 * Lower than the characters', because the dungeon atlas is a paler painting
 * than the character atlases are. Measured on the torch: its sconce is
 * #97a4a9, a light blue-grey, and at 0.45 it rendered at about #f0efec -- a
 * white lump with a flame beside it, which is what it still looked like after
 * the characters had been fixed. 0.33 brings that to roughly #b9bfc2, which is
 * pale metal with its shading still in it.
 *
 * Two numbers rather than one because the two atlases genuinely differ. The
 * alternative -- one number low enough for the torch -- took the barrels and
 * the chest down with it, and those were already right.
 */
export const PACK_EXPOSURE_PROP = 0.33;

/**
 * Matte, because the pack is.
 *
 * KayKit's atlases are flat hand-painted colour with no gloss anywhere; all of
 * their form is in the geometry. The character converter baked 0.6, and at that
 * roughness the GGX lobe is wide enough that an 8.2 key puts a sheen over the
 * whole model, which is half of why light armour read as white.
 */
export const PACK_ROUGHNESS = 0.92;

/**
 * The multiplier to hang on a textured pack CHARACTER material's `color`.
 *
 * `MeshStandardMaterial.color` multiplies the map in the working colour space,
 * which is exactly the knob wanted: it scales the atlas without touching it, so
 * the hue relationships the pack's artist chose survive intact.
 */
export function packTint(): THREE.Color {
  return new THREE.Color().setScalar(PACK_EXPOSURE_CHARACTER);
}

/** The same, for a map prop. See `PACK_EXPOSURE_PROP`. */
export function propTint(): THREE.Color {
  return new THREE.Color().setScalar(PACK_EXPOSURE_PROP);
}

/** A flat pack colour (no map), as this scene should light it. */
export function packColour(hex: number): THREE.Color {
  return new THREE.Color(hex).multiplyScalar(PACK_EXPOSURE);
}
