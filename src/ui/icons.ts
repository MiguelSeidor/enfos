/**
 * Ability and interface iconography. Owner: UI agent.
 *
 * Inline SVG, not emoji. Emoji depend on a system emoji font, which headless
 * Chromium does not have and which differs between Windows, macOS and Linux —
 * an ability bar that renders three different glyph sets on three machines is
 * not shippable, and it fails the review capture outright.
 *
 * Each icon is a single path on a 24×24 grid using `currentColor`, so tint,
 * disabled state and cooldown desaturation are pure CSS.
 */

export type IconId =
  | 'shield-bash'
  | 'anchor-shout'
  | 'bulwark-wall'
  | 'unbroken'
  | 'flame'
  | 'frost'
  | 'arrow'
  | 'net'
  | 'venom'
  | 'arrow-rain'
  | 'wind-step'
  | 'heal'
  | 'crest'
  // Stat-panel glyphs. Kept simple: they render at 13 px, where anything with
  // interior detail turns to mush.
  | 'sword'
  | 'bolt'
  | 'shield'
  | 'spark'
  | 'boot'
  | 'fist'
  | 'heart'
  | 'eye'
  // Las cartas del 24-12-2026: una silueta por carta, para no repetir la gota
  // y la llama en cuatro cartas distintas de la misma mesa.
  | 'meteor'
  | 'lance'
  | 'orbs'
  | 'flask'
  | 'skull'
  | 'disc'
  | 'star'
  | 'coin'
  | 'twin'
  | 'claws'
  // The money changer in T2. Two silhouettes rather than one shared glyph:
  // the pair sits side by side on the card, and a row that differs from its
  // neighbour only in its label is read as a duplicate.
  | 'to-influence'
  | 'to-gold'
  // Command-card orders.
  | 'plus'
  | 'stop'
  | 'close';

const PATHS: Record<IconId, string> = {
  // Shield with an impact crack — a defensive strike.
  'shield-bash':
    'M12 2 4 5v6.5c0 4.9 3.4 9 8 10.5 4.6-1.5 8-5.6 8-10.5V5l-8-3Zm0 3.4 5 1.9v4.2c0 3.3-2.1 6.3-5 7.6-2.9-1.3-5-4.3-5-7.6V7.3l5-1.9Zm.9 2.6-3.3 4.4h2.2l-1 3.6 3.4-4.6h-2.3l1-3.4Z',
  // Downward war-cry chevrons radiating from a mouth-like arc.
  'anchor-shout':
    'M12 2a5 5 0 0 0-5 5v3a5 5 0 0 0 10 0V7a5 5 0 0 0-5-5Zm0 2.2A2.8 2.8 0 0 1 14.8 7v3a2.8 2.8 0 0 1-5.6 0V7A2.8 2.8 0 0 1 12 4.2ZM4 11.5h2a6 6 0 0 0 12 0h2a8 8 0 0 1-7 7.9V22h-2v-2.6a8 8 0 0 1-7-7.9Z',
  // Interlocked stone blocks forming a barrier.
  'bulwark-wall':
    'M2 5h9v5H2V5Zm11 0h9v5h-9V5ZM2 12h5v5H2v-5Zm7 0h6v5H9v-5Zm8 0h5v5h-5v-5ZM2 19h9v2H2v-2Zm11 0h9v2h-9v-2Z',
  // Sunburst over a shield boss — the ultimate.
  unbroken:
    'M12 1.6 13.4 5l3.5-1.3-1.3 3.5L19 8.6l-3.4 1.4 1.3 3.5-3.5-1.3L12 15.6 10.6 12.2l-3.5 1.3 1.3-3.5L5 8.6l3.4-1.4L7.1 3.7 10.6 5 12 1.6Zm0 4.9a2.1 2.1 0 1 0 0 4.2 2.1 2.1 0 0 0 0-4.2ZM5 16h14v2.2c0 2-1.6 3.8-3.6 3.8H8.6C6.6 22 5 20.2 5 18.2V16Z',
  flame:
    'M12 2c1.6 3.2.7 5-.6 6.6-1.4 1.7-3 3.2-3 5.9A5.6 5.6 0 0 0 14 22a5.9 5.9 0 0 0 4-5.6c0-3.4-2.2-5-3.3-7.7-.4 1-.9 1.6-1.6 2.1.4-3-.5-6.2-1.1-8.8Z',
  frost:
    'M11 2h2v5.3l2.2-2.2 1.4 1.4L13 10.1v3.8l3.6-3.5-1.9-.5.5-1.9 4.3 1.2-1.2 4.3-1.9-.5.5-1.9L13 14.6V22h-2v-7.4l-3.9 3.8.5 1.9-1.9.5L4.5 16.5l4.3-1.2.5 1.9-1.9.5L11 13.9v-3.8L7.4 6.5l1.4-1.4L11 7.3V2Z',
  arrow:
    'M21 3 10.5 13.5 8 11l-5 8 8-5-2.5-2.5L21 3Zm-6.8 3.5L21 3l-.6 4.8-3.2-1.5-3 3.2Z',
  heal: 'M10 2h4v6h6v4h-6v10h-4V12H4V8h6V2Z',
  // Net: a mesh of crossed cords with weighted corners, for the snare trap.
  net: 'M3 3h2.5L12 9.5 18.5 3H21v2.5L14.5 12 21 18.5V21h-2.5L12 14.5 5.5 21H3v-2.5L9.5 12 3 5.5V3Zm9 5.1L8.6 4.7 12 8.1l3.4-3.4L12 8.1Zm0 7.8 3.4 3.4L12 15.9l-3.4 3.4L12 15.9ZM4.2 4.2a1.2 1.2 0 1 0 0 .01ZM19.8 4.2a1.2 1.2 0 1 0 0 .01ZM4.2 19.8a1.2 1.2 0 1 0 0 .01ZM19.8 19.8a1.2 1.2 0 1 0 0 .01Z',
  // Una gota con dos burbujas dentro. El veneno llevaba la red de Talon.
  venom:
    'M12 1.8C9.4 6.3 5.2 10 5.2 14.9a6.8 6.8 0 0 0 13.6 0C18.8 10 14.6 6.3 12 1.8Zm-2 13.1a2 2 0 1 1 0 4 2 2 0 0 1 0-4Zm4.4-3.4a1.5 1.5 0 1 1 0 3 1.5 1.5 0 0 1 0-3Z',
  // Una bola con su cola: cae hacia abajo a la izquierda.
  meteor:
    'M8.5 10a5.8 5.8 0 1 0 5.8 5.8A5.8 5.8 0 0 0 8.5 10ZM13 9.2 21.5 1.5 15.6 11.3a8 8 0 0 0-2.6-2.1Z' +
    'M9.6 7.6 14.5 2 11.9 8.2a8.6 8.6 0 0 0-2.3-.6ZM16.2 13.2 22 9.6 16.7 15.6a8.4 8.4 0 0 0-.5-2.4Z',
  // Una lanza de punta ancha y dos esquirlas.
  lance:
    'M22 2 19.2 11.4 12.6 4.8ZM14.4 7.8 16.2 9.6 5.6 20.2 3.8 18.4ZM2 22 4.6 15.6 6.6 17.4ZM10.4 22 9.8 17.8 12 15.6ZM2 13.6 6.2 14.2 8.4 12Z',
  // Tres esferas en su órbita.
  orbs:
    'M12 5a7 7 0 1 0 0 14 7 7 0 0 0 0-14Zm0 1.4a5.6 5.6 0 1 1 0 11.2 5.6 5.6 0 0 1 0-11.2Z' +
    'M12 1.8a3.2 3.2 0 1 0 0 6.4 3.2 3.2 0 0 0 0-6.4ZM5.9 12.3a3.2 3.2 0 1 0 0 6.4 3.2 3.2 0 0 0 0-6.4Z' +
    'M18.1 12.3a3.2 3.2 0 1 0 0 6.4 3.2 3.2 0 0 0 0-6.4Z',
  // Frasco de alquimista con dos burbujas.
  flask:
    'M8.5 2h7v2h-1.2v5.2l5.1 8.8a2.7 2.7 0 0 1-2.3 4H6.9a2.7 2.7 0 0 1-2.3-4l5.1-8.8V4H8.5V2Z' +
    'M10 14.8a1.6 1.6 0 1 0 0 3.2 1.6 1.6 0 0 0 0-3.2ZM14 12.2a1.1 1.1 0 1 0 0 2.2 1.1 1.1 0 0 0 0-2.2Z',
  skull:
    'M12 2a8.5 8.5 0 0 1 8.5 8.5c0 3-1.5 5.2-3.5 6.4V20a2 2 0 0 1-2 2H9a2 2 0 0 1-2-2v-3.1c-2-1.2-3.5-3.4-3.5-6.4A8.5 8.5 0 0 1 12 2Z' +
    'M8.6 9a2.2 2.2 0 1 0 0 4.4 2.2 2.2 0 0 0 0-4.4ZM15.4 9a2.2 2.2 0 1 0 0 4.4 2.2 2.2 0 0 0 0-4.4ZM12 13.8 10.8 16.2h2.4Z',
  // Disco dentado, con ocho puntas de sol.
  disc:
    'M12 5a7 7 0 1 0 0 14 7 7 0 0 0 0-14Zm0 3.6a3.4 3.4 0 1 1 0 6.8 3.4 3.4 0 0 1 0-6.8Z' +
    'M12 .8 13.7 4.3h-3.4ZM12 23.2 10.3 19.7h3.4ZM.8 12 4.3 10.3v3.4ZM23.2 12 19.7 13.7v-3.4Z' +
    'M4 4 7.8 5.4 5.4 7.8ZM20 4 18.6 7.8 16.2 5.4ZM4 20 5.4 16.2 7.8 18.6ZM20 20 16.2 18.6 18.6 16.2Z',
  // Estrella que cae, con su cola.
  star:
    'M9.5 7 11.3 12 16.6 12.2 12.4 15.5 13.9 20.6 9.5 17.6 5.1 20.6 6.6 15.5 2.4 12.2 7.7 12ZM12.6 8.4 20.5 1.2 14.8 10.2ZM17.2 11.2 22.6 6.4 18.2 13.2Z',
  coin:
    'M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20Zm0 2.2a7.8 7.8 0 1 1 0 15.6 7.8 7.8 0 0 1 0-15.6Z' +
    'M12 6c.6 3.6 2 5.4 5.4 6-3.4.6-4.8 2.4-5.4 6-.6-3.6-2-5.4-5.4-6 3.4-.6 4.8-2.4 5.4-6Z',
  // Dos tajos iguales, uno detrás del otro.
  twin: 'M17.5 1.5C16 8 11.5 13.5 3 17.5c5.5-5 10-10 14.5-16ZM21.5 6.5C20 13 15.5 18.5 7 22.5c5.5-5 10-10 14.5-16Z',
  claws:
    'M9.6 2C10 9.6 7.6 16.8 2 22 4.8 15.6 5.6 8.6 9.6 2ZM15.8 2c.4 7.6-2 14.8-7.6 20 2.8-6.4 3.6-13.4 7.6-20ZM22 2c.4 7.6-2 14.8-7.6 20C17.2 15.6 18 8.6 22 2Z',
  // Three arrows falling: the ultimate's rain.
  'arrow-rain': 'M5 2h2v12.2l2.3-2.3 1.4 1.4L6 18 1.3 13.3l1.4-1.4L5 14.2V2Zm6 4h2v8.2l2.3-2.3 1.4 1.4L12 18l-4.7-4.7 1.4-1.4L11 14.2V6Zm6-4h2v12.2l2.3-2.3 1.4 1.4L18 18l-4.7-4.7 1.4-1.4L17 14.2V2Z',
  // A boot trailing speed lines: the sidestep.
  'wind-step': 'M9 2h3l.6 6.4 5.1 3.1c1.2.7 1.9 2 1.9 3.4V19H8.5c-1.9 0-3.5-1.6-3.5-3.5V12h3l-2-4h3L9 2Zm-7 5h4v2H2V7Zm-1 4h4v2H1v-2Zm1 4h4v2H2v-2Z',
  // Coins feeding an arrow that turns up into a spark: gold becomes influence.
  'to-influence':
    'M4 5.5c0-1.4 2.2-2.5 5-2.5s5 1.1 5 2.5S11.8 8 9 8 4 6.9 4 5.5Zm0 3.1C5.1 9.5 6.9 10 9 10' +
    's3.9-.5 5-1.4v2C14 12 11.8 13 9 13s-5-1-5-2.4v-2Zm0 4.5C5.1 14 6.9 14.5 9 14.5s3.9-.5 5-1.4v2' +
    'c0 1.4-2.2 2.4-5 2.4s-5-1-5-2.4v-2ZM17 3l1.3 3.2L21.5 7.5 18.3 8.8 17 12l-1.3-3.2L12.5 7.5' +
    'l3.2-1.3L17 3Zm0 10.5 1 2.4 2.5 1-2.5 1-1 2.6-1-2.6-2.5-1 2.5-1 1-2.4Z',
  // The spark spending itself back into a stack of coins: influence becomes gold.
  'to-gold':
    'M7 2 8.3 5.2 11.5 6.5 8.3 7.8 7 11 5.7 7.8 2.5 6.5l3.2-1.3L7 2Zm8 4.5c2.8 0 5 1.1 5 2.5' +
    'S17.8 11.5 15 11.5 10 10.4 10 9s2.2-2.5 5-2.5Zm-5 5.6c1.1.9 2.9 1.4 5 1.4s3.9-.5 5-1.4v2' +
    'c0 1.4-2.2 2.4-5 2.4s-5-1-5-2.4v-2Zm0 4.5c1.1.9 2.9 1.4 5 1.4s3.9-.5 5-1.4v2' +
    'c0 1.4-2.2 2.4-5 2.4s-5-1-5-2.4v-2Z',
  // Interface crest used as the hero portrait backdrop.
  crest:
    'M12 2 3 6v7c0 5 3.8 8.7 9 9.9 5.2-1.2 9-4.9 9-9.9V6l-9-4Zm0 2.4 6.8 3v5.6c0 3.7-2.7 6.6-6.8 7.7-4.1-1.1-6.8-4-6.8-7.7V7.4L12 4.4Z',

  // ── Stat panel
  // Blade with a crossguard and pommel.
  sword: 'M19.5 2 21 3.5 11.6 13l-1.4-1.4L19.5 2ZM8.8 12.9l2.3 2.3-1.4 1.4-.7-.7-4.6 4.6-1.4-1.4L7.6 14l-.7-.7 1.9-1.9v1.5Z',
  // Lightning bolt — attacks per second.
  bolt: 'M13 2 4 13h6l-1 9 9-11h-6l1-9Z',
  // Plain heater shield.
  shield: 'M12 2 4 5v6.5c0 4.9 3.4 9 8 10.5 4.6-1.5 8-5.6 8-10.5V5l-8-3Zm0 2.2 6 2.2v5.1c0 3.8-2.4 7-6 8.3-3.6-1.3-6-4.5-6-8.3V6.4l6-2.2Z',
  // Four-point star — spell power.
  spark: 'M12 2c.8 4.4 1.8 7.2 4.4 8-2.6.8-3.6 3.6-4.4 8-.8-4.4-1.8-7.2-4.4-8 2.6-.8 3.6-3.6 4.4-8Zm7 10c.4 2 .9 3.3 2 3.7-1.1.4-1.6 1.7-2 3.7-.4-2-.9-3.3-2-3.7 1.1-.4 1.6-1.7 2-3.7Z',
  // Winged boot — movement.
  boot: 'M6 3h4v9.5l5.4 2.8A4 4 0 0 1 17.6 19v2H6V3Zm2 2v14h7.4a2 2 0 0 0-1.1-1.9L8 13.7V5Zm-6 5h3v2H2v-2Zm-1 4h4v2H1v-2Z',
  // Clenched fist — the power attribute.
  fist: 'M7 6a2 2 0 0 1 4 0V5a2 2 0 0 1 4 0v.6A2 2 0 0 1 18 7v1.2c.6.4 1 1 1 1.8v4a6 6 0 0 1-6 6h-2a6 6 0 0 1-6-6V9a2 2 0 0 1 2-2V6Zm2 3V6a.5.5 0 0 0-1 0v3H9Z',
  heart: 'M12 21C6.5 17 3 13.7 3 9.8A4.8 4.8 0 0 1 12 7a4.8 4.8 0 0 1 9 2.8C21 13.7 17.5 17 12 21Z',
  // Thick cross — the level-up button.
  plus: 'M9.5 2h5v7.5H22v5h-7.5V22h-5v-7.5H2v-5h7.5V2Z',
  // Filled square — stop.
  stop: 'M5 5h14v14H5V5Z',
  // Thick X — close the shop.
  close:
    'M6.2 3.4 12 9.2l5.8-5.8 2.8 2.8L14.8 12l5.8 5.8-2.8 2.8L12 14.8l-5.8 5.8-2.8-2.8L9.2 12 3.4 6.2Z',
  // Eye — focus.
  eye: 'M12 5c5 0 9 4.4 10 7-1 2.6-5 7-10 7S3 14.6 2 12c1-2.6 5-7 10-7Zm0 2c-3.4 0-6.4 2.8-7.7 5 1.3 2.2 4.3 5 7.7 5s6.4-2.8 7.7-5C18.4 9.8 15.4 7 12 7Zm0 1.8a3.2 3.2 0 1 1 0 6.4 3.2 3.2 0 0 1 0-6.4Z',
};

export function icon(id: IconId, size = 24): string {
  return (
    `<svg viewBox="0 0 24 24" width="${size}" height="${size}" aria-hidden="true" focusable="false">` +
    `<path fill="currentColor" d="${PATHS[id]}"/></svg>`
  );
}

/**
 * Painted art, drawn per ability and per item.
 *
 * The SVG set above is keyed by `IconId`, and several things share one: a
 * single glyph served four abilities and five shop items, so `IconId` cannot
 * address art that exists once per thing. The painted files are named after the
 * thing itself, so the thing's own id is the key -- `bulwark.q` becomes
 * `icon_bulwark_q`, `item.hunterGloves` becomes `icon_item_hunter_gloves`.
 *
 * `PAINTED = false` puts every one of them back to the SVG in a single step.
 * Nothing above is deleted, and the stat glyphs and the order buttons keep
 * using it regardless, because no art was drawn for those.
 */
export const PAINTED = true;

/** Read off `public/icons` when this was wired, so the two cannot drift. */
const PAINTED_ART: ReadonlySet<string> = new Set([
  'icon_book_experience',
  'icon_book_focus',
  'icon_book_power',
  'icon_book_vitality',
  'icon_bulwark_e',
  'icon_bulwark_q',
  'icon_bulwark_r',
  'icon_bulwark_w',
  'icon_invoke_stop_time',
  'icon_invoke_true_sight',
  'icon_item_crown_of_hours',
  'icon_item_duelist_edge',
  'icon_item_hunter_gloves',
  'icon_item_iron_plate',
  'icon_item_lifedrinker',
  'icon_item_rune_focus',
  'icon_item_swift_boots',
  'icon_item_titans_heart',
  'icon_item_warding_sigil',
  'icon_item_whetstone',
  'icon_oracle_e',
  'icon_oracle_q',
  'icon_oracle_r',
  'icon_oracle_w',
  'icon_potion_health_greater',
  'icon_potion_health_minor',
  'icon_potion_health_supreme',
  'icon_potion_mana_greater',
  'icon_potion_mana_minor',
  'icon_potion_mana_superior',
  'icon_sab_elite',
  'icon_sab_frenzy',
  'icon_sab_hex',
  'icon_sab_reinforcements',
  'icon_talon_e',
  'icon_talon_q',
  'icon_talon_r',
  'icon_talon_w',
  'icon_vesper_e',
  'icon_vesper_q',
  'icon_vesper_r',
  'icon_vesper_w',
]);

/** `item.hunterGloves` -> `icon_item_hunter_gloves`. */
export function artFile(id: string): string {
  return (
    'icon_' +
    id.replace(/\./g, '_').replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase()
  );
}

/**
 * Painted art for `id` if there is any, and the SVG otherwise.
 *
 * The fallback is not defensive clutter: an ability or item added later has no
 * plate until someone draws one, and a missing file would otherwise render as a
 * broken image in the ability bar.
 */
export function glyph(id: string | undefined, fallback: IconId, size = 24): string {
  if (!PAINTED || !id) return icon(fallback, size);
  const file = artFile(id);
  if (!PAINTED_ART.has(file)) return icon(fallback, size);
  return (
    `<img class="art" src="/icons/${file}.png" width="${size}" height="${size}" ` +
    `alt="" draggable="false">`
  );
}

/** Painted hero and boss portraits, by hero id. Read off `public/portraits`. */
const PORTRAIT_ART: ReadonlySet<string> = new Set([
  'bulwark',
  'marrow_titan',
  'oracle',
  'talon',
  'vesper',
]);

/**
 * A painted portrait for `heroId`, or null when there is none.
 *
 * Null rather than a placeholder on purpose: the caller already draws
 * `drawCrest` into that slot, and a crest is a better empty state than a broken
 * image or a grey box.
 */
export function heroPortrait(heroId: string | undefined): string | null {
  const own = plates.get(heroId ?? '');
  if (own) return own.bust;
  heroId = heroId?.split('|')[0];
  if (!PAINTED || !heroId || !PORTRAIT_ART.has(heroId)) return null;
  return `/portraits/portrait_${heroId}.png`;
}

/**
 * The whole figure, for the hero card.
 *
 * A separate plate rather than a different crop of the bust: the card shows a
 * standing hero with his weapon, and there is no crop of a head-and-shoulders
 * render that contains a pair of boots. The HUD keeps the bust, because at the
 * size of that slot a full figure is a smudge.
 */
export function heroPortraitFull(heroId: string | undefined): string | null {
  const own = plates.get(heroId ?? '');
  if (own) return own.full;
  heroId = heroId?.split('|')[0];
  if (!PAINTED || !heroId || !PORTRAIT_FULL.has(heroId)) return null;
  return `/portraits/fullbody_${heroId}.png`;
}

/**
 * Retratos de héroes con otros colores, hechos en esta página por `HeroLook`.
 *
 * Se piden igual que los demás, con el héroe y sus colores en la misma clave. Si
 * todavía no hay foto de esos colores sale la de serie.
 */
const plates = new Map<string, { bust: string; full: string }>();

export function heroArtKey(heroId: string, skin: string | undefined): string {
  return skin ? `${heroId}|${skin}` : heroId;
}

export function setHeroPlates(key: string, bust: string, full: string): void {
  plates.set(key, { bust, full });
}

/** Read off `public/portraits` when this was wired, like the set above. */
const PORTRAIT_FULL: ReadonlySet<string> = new Set(['bulwark', 'oracle', 'talon', 'vesper']);

/**
 * Procedural hero crest for the portrait slot.
 *
 * A real portrait wants an off-screen render of the hero's head, which needs a
 * second camera and render target. Until that exists this draws a deterministic
 * heraldic device from the hero's palette so the slot reads as authored rather
 * than as an empty black square.
 */
export function drawCrest(
  canvas: HTMLCanvasElement,
  primary: number,
  accent: number,
  seed: number,
): void {
  const size = 128;
  canvas.width = size;
  canvas.height = size;
  const g = canvas.getContext('2d');
  if (!g) return;

  const hex = (v: number): string => `#${v.toString(16).padStart(6, '0')}`;

  const bg = g.createLinearGradient(0, 0, 0, size);
  bg.addColorStop(0, hex(primary));
  bg.addColorStop(1, '#0d1117');
  g.fillStyle = bg;
  g.fillRect(0, 0, size, size);

  // Radial rays, count derived from the seed so each hero differs.
  const rays = 6 + (seed % 5);
  g.save();
  g.translate(size / 2, size / 2);
  g.globalAlpha = 0.16;
  g.fillStyle = hex(accent);
  for (let i = 0; i < rays; i++) {
    g.rotate((Math.PI * 2) / rays);
    g.beginPath();
    g.moveTo(0, 0);
    g.lineTo(size * 0.6, -size * 0.06);
    g.lineTo(size * 0.6, size * 0.06);
    g.closePath();
    g.fill();
  }
  g.restore();

  // Shield device.
  g.globalAlpha = 1;
  g.strokeStyle = hex(accent);
  g.lineWidth = 4;
  g.beginPath();
  const cx = size / 2;
  g.moveTo(cx, size * 0.16);
  g.lineTo(size * 0.78, size * 0.3);
  g.lineTo(size * 0.78, size * 0.58);
  g.quadraticCurveTo(size * 0.78, size * 0.8, cx, size * 0.88);
  g.quadraticCurveTo(size * 0.22, size * 0.8, size * 0.22, size * 0.58);
  g.lineTo(size * 0.22, size * 0.3);
  g.closePath();
  g.stroke();

  const inner = g.createLinearGradient(0, size * 0.16, 0, size * 0.88);
  inner.addColorStop(0, 'rgba(255,255,255,0.16)');
  inner.addColorStop(1, 'rgba(0,0,0,0.35)');
  g.fillStyle = inner;
  g.fill();

  // Vignette so the crest sits into the frame instead of floating on it.
  const vig = g.createRadialGradient(cx, cx, size * 0.2, cx, cx, size * 0.7);
  vig.addColorStop(0, 'rgba(0,0,0,0)');
  vig.addColorStop(1, 'rgba(0,0,0,0.55)');
  g.fillStyle = vig;
  g.fillRect(0, 0, size, size);
}
