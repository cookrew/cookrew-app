/**
 * SKINS: the whole app's look, picked once for the account (owner 2026-11-12,
 * after bowel.dev's thirteen). A skin is a palette (light, dark, or both), a
 * face for what is named, a texture on the ground and the live terminal's
 * colours. What the app does stays the same in every skin; only how it is
 * drawn changes, and every agent card, avatar and view follows from the one
 * palette (--sumi-*, zoom/ink-theme.css).
 *
 * The list lives here because three places read it: the registry, which keeps
 * the account's pick; the Mac, which keeps a copy and serves it to its phones;
 * and the renderer, which draws it. Only an id travels.
 *
 * `ink` is the paper Cookrew has always worn (bowel's Paper) and stays the
 * default; `root` is Cookrew's own night-terminal look (zoom/root-theme.css).
 */

export const SKIN_IDS = [
  'ink',
  'broadsheet',
  'phosphor',
  'neon',
  'blueprint',
  'sakura',
  'shanshui',
  'celadon',
  'dunhuang',
  'dusk',
  'aurora',
  'obsidian',
  'glass',
  'poi',
  'riso',
  'root'
] as const

export type SkinId = (typeof SKIN_IDS)[number]

export const DEFAULT_SKIN: SkinId = 'ink'

export const isSkinId = (value: unknown): value is SkinId =>
  typeof value === 'string' && (SKIN_IDS as readonly string[]).includes(value)

/** Only an exact id is a skin: a stray, old or misspelled value is the default. */
export const skinFrom = (value: unknown): SkinId => (isSkinId(value) ? value : DEFAULT_SKIN)

/** POI stays on a machine and its paired views until older clients can coexist with it. */
export const isAccountSkinId = (value: unknown): value is Exclude<SkinId, 'poi'> => isSkinId(value) && value !== 'poi'

/** Only an explicit null is unset. Older clients must not seed over an unknown id. */
export const accountSkinFrom = (value: unknown): SkinId | null | undefined =>
  value === null || isAccountSkinId(value) ? value : undefined

/** The phone's route to the Mac's copy: GET it, POST `{ skin }` to pick. */
export const SKIN_PATH = '/api/skin'
