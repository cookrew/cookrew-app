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
  'bloom',
  'porcelain',
  'root'
] as const

export type SkinId = (typeof SKIN_IDS)[number]

export const DEFAULT_SKIN: SkinId = 'ink'

/** The focus role shared by every POI Machine surface (poi-theme 0.1.0, MIT). */
export const POI_ACCENT = '#e6bb3b'

/** Which schemes a skin draws: both follows the device, light or dark keeps one. */
export type SkinMode = 'both' | 'light' | 'dark'

export interface SkinInfo {
  readonly id: SkinId
  readonly name: string
  readonly zh: string
  readonly note: string
  readonly mode: SkinMode
  /** Its theme colour, for the picker's swatch. */
  readonly accent: string
}

export const SKINS: readonly SkinInfo[] = [
  { id: 'ink', name: 'Paper', zh: '纸墨', note: 'Warm paper and ink, set quietly', mode: 'both', accent: '#E2B866' },
  { id: 'broadsheet', name: 'Broadsheet', zh: '报刊', note: 'Newsprint, serif headlines and vermilion', mode: 'both', accent: '#B3261E' },
  { id: 'phosphor', name: 'Phosphor', zh: '荧光屏', note: 'An old green terminal: monospace and scan lines', mode: 'dark', accent: '#46F08A' },
  { id: 'neon', name: 'Neon', zh: '霓虹', note: 'Glowing magenta and cyan on midnight violet', mode: 'dark', accent: '#FF3FA4' },
  { id: 'blueprint', name: 'Blueprint', zh: '蓝图', note: 'Engineer’s blue, a grid and drafting type', mode: 'dark', accent: '#FFD166' },
  { id: 'sakura', name: 'Sakura', zh: '樱', note: 'Blossom pink, soft type and falling petals', mode: 'both', accent: '#E45A8A' },
  { id: 'shanshui', name: 'Shanshui', zh: '山水', note: 'Rice paper, serif type and a red seal, hills in the mist', mode: 'both', accent: '#C8372D' },
  { id: 'celadon', name: 'Celadon', zh: '青瓷', note: 'Pale green glaze, serif headlines and a fine crackle', mode: 'both', accent: '#3E9C82' },
  { id: 'dunhuang', name: 'Dunhuang', zh: '敦煌', note: 'A mural’s ochre, azurite, malachite and cinnabar', mode: 'both', accent: '#1E8573' },
  { id: 'dusk', name: 'Dusk', zh: '暮色', note: 'An indigo sky sinking to a line of warm light', mode: 'dark', accent: '#FF9E7A' },
  { id: 'aurora', name: 'Aurora', zh: '极光', note: 'Curtains of green and violet over a polar night', mode: 'dark', accent: '#5FF0B0' },
  { id: 'obsidian', name: 'Obsidian', zh: '黑曜', note: 'True black, hairlines and one ember of orange', mode: 'dark', accent: '#FF7A1A' },
  { id: 'glass', name: 'Glass', zh: '玻璃', note: 'Liquid Glass: a colourless pane over what is behind it, in the system’s own accent', mode: 'both', accent: '#0A84FF' },
  { id: 'poi', name: 'POI Machine', zh: 'POI 机器', note: 'Local preview: beige windows, black monitors, and a navy terminal', mode: 'both', accent: POI_ACCENT },
  { id: 'riso', name: 'Riso', zh: '孔版', note: 'Risograph: blue ink, fluorescent pink and halftone dots', mode: 'light', accent: '#FF48A0' },
  { id: 'bloom', name: 'Pixel Bloom', zh: '像素花', note: 'A pink-to-mint pixel wallpaper, one slate card and black capsules', mode: 'both', accent: '#FFA8D8' },
  { id: 'porcelain', name: 'Porcelain Deck', zh: '瓷卡', note: 'Warm porcelain, white hairline cards, serif questions and one black pill', mode: 'both', accent: '#111111' },
  { id: 'root', name: 'Root', zh: '根', note: 'Black, pale ink and one red, as a terminal draws', mode: 'dark', accent: '#FF3B3B' }
]

export const isSkinId = (value: unknown): value is SkinId =>
  typeof value === 'string' && (SKIN_IDS as readonly string[]).includes(value)

/** Only an exact id is a skin: a stray, old or misspelled value is the default. */
export const skinFrom = (value: unknown): SkinId => (isSkinId(value) ? value : DEFAULT_SKIN)

export const skinInfo = (id: SkinId): SkinInfo => SKINS.find((skin) => skin.id === id) ?? SKINS[0]

/**
 * A theme's whole-app visual identity, not only its palette: the shape language,
 * the type treatment, what the chrome is made of, and how the terminal sits in it.
 * A skin without one keeps the app's ordinary drawing.
 */
export interface SkinVI {
  readonly shape: {
    readonly square: boolean
    readonly radius: number
    readonly edge: number
    readonly shadow: 'none' | 'soft'
    readonly mark: { readonly arm: number; readonly thickness: number; readonly ink: 'accent' | 'edge' } | null
  }
  readonly type: { readonly label: 'mono-upper' | 'sans'; readonly tracking?: number }
  readonly chrome: {
    readonly focus: 'marks' | 'ring'
    readonly strip: 'dark' | 'paper' | 'none'
    readonly status: boolean
    readonly terminal: 'frame' | 'glass'
  }
  /** Glass layers by surface role: tint, blur and saturation. Null for an opaque theme. */
  readonly surfaces: Partial<Record<'card' | 'sheet' | 'prompt' | 'menu', { readonly tint: number; readonly blur: number; readonly saturate: number }>> | null
  readonly motion: { readonly material: number; readonly focus: number }
}

export const SKIN_VI: Partial<Record<SkinId, SkinVI>> = {
  // POI Machine (poi-theme): square 1px chrome, yellow focus marks, a navy terminal.
  poi: {
    shape: { square: true, radius: 0, edge: 1, shadow: 'none', mark: { arm: 10, thickness: 2, ink: 'accent' } },
    type: { label: 'mono-upper', tracking: 0.08 },
    chrome: { focus: 'marks', strip: 'dark', status: true, terminal: 'frame' },
    surfaces: null,
    motion: { material: 0, focus: 120 }
  },
  // Glass: a see-through foreground over a solid frame, with the terminal as the glass.
  glass: {
    shape: { square: false, radius: 4, edge: 1, shadow: 'none', mark: { arm: 18, thickness: 2, ink: 'accent' } },
    type: { label: 'mono-upper', tracking: 0.08 },
    chrome: { focus: 'marks', strip: 'dark', status: true, terminal: 'glass' },
    // A nearly colourless pane: the colour is what shows through it.
    // 30%: a pane shows three tenths of its own colour over what is behind it — the app
    // beneath reads through every view (owner 12-07).
    surfaces: {
      card: { tint: 0.3, blur: 24, saturate: 1.1 },
      sheet: { tint: 0.3, blur: 20, saturate: 1.1 },
      prompt: { tint: 0.3, blur: 14, saturate: 1.1 },
      menu: { tint: 0.3, blur: 16, saturate: 1.1 }
    },
    motion: { material: 180, focus: 120 }
  }
}

export const skinVI = (id: SkinId): SkinVI | null => SKIN_VI[id] ?? null

/** POI stays on a machine and its paired views until older clients can coexist with it. */
export const isAccountSkinId = (value: unknown): value is Exclude<SkinId, 'poi'> => isSkinId(value) && value !== 'poi'

/** Only an explicit null is unset. Older clients must not seed over an unknown id. */
export const accountSkinFrom = (value: unknown): SkinId | null | undefined =>
  value === null || isAccountSkinId(value) ? value : undefined

/** The phone's route to the Mac's copy: GET it, POST `{ skin }` to pick. */
export const SKIN_PATH = '/api/skin'
