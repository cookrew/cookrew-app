/**
 * PIXEL BLOOM: every value the Pixel Bloom skin draws with, in one place
 * (the style card is design/pixel-bloom.md; stringers.io · pixel-bloom).
 *
 * Two layers make the look. The BACK is a pixel-dither wallpaper, bubblegum
 * pink at the top trading places with mint toward the bottom on a checkerboard
 * lattice; whatever is set straight on it (names, the route, the dock's words)
 * is black, lowercase, heavy and rounded. The FRONT is one dark slate card per
 * screen (an agent's sheet, a sheet, a menu, the prompt) with light words,
 * translucent grey bubbles and a black capsule for the one primary action.
 *
 * Who reads this file: the renderer's skin (skins/pixel-bloom.ts, through
 * skin-look.ts · LOOKS.bloom), and — by the oracle, value for value — the
 * native port (native/app/skin_bloom.go). Change a value here and regenerate:
 *
 *   node native/parity/oracle/skins.mjs --write     tokens.json
 *   node native/parity/oracle/skin-ground.mjs       the wallpaper's reference
 *
 * Pink and mint are wallpaper and data colours only: never words, never a
 * button's fill — except the two sanctioned pink controls, the send button and
 * the active stop, which mirror each other.
 */

/** A palette in skin-look.ts · Pal's shape (kept free of the renderer so the registry can read it). */
export interface BloomPal {
  readonly dark: boolean
  readonly paper: string
  readonly paper2: string
  readonly card: string
  readonly sheet: string
  readonly ink: string
  readonly ink2: string
  readonly mute: string
  readonly faint: string
  readonly signal: string
  readonly good: string
  readonly warn: string
  readonly blue: string
  readonly ai: string
  readonly media: string
  readonly dev: string
}

export const BLOOM_PINK = '#FFA8D8'
export const BLOOM_MINT = '#9FF3E6'
/** The black of every headline on the wallpaper and of the one primary capsule. */
export const BLOOM_PRIMARY = '#0E1114'

/** The style card's colours, by scheme (design/pixel-bloom.md · colors). */
export const BLOOM_COLORS = {
  light: {
    wallpaperTop: BLOOM_PINK,
    wallpaperBottom: BLOOM_MINT,
    card: '#1E2A33',
    cardRaised: '#26343F',
    bubble: 'rgba(255, 255, 255, 0.14)',
    bubbleStrong: '#3A4752',
    tile: '#FFFFFF',
    ink: BLOOM_PRIMARY,
    inkSecondary: '#3D4650',
    onCard: '#F2F5F7',
    onCardSecondary: '#A7B3BC',
    onCardTertiary: '#6E7C87',
    hairlineOnCard: 'rgba(255, 255, 255, 0.1)'
  },
  dark: {
    // The card's night wallpaper (#B9578F → #3C9C8F) deepened in the same hues, so white
    // headlines on it reach the app's 7:1 for words on the ground (tests/skins.test.ts).
    wallpaperTop: '#7C3160',
    wallpaperBottom: '#1B554F',
    card: '#141C22',
    cardRaised: '#1C262E',
    bubble: 'rgba(255, 255, 255, 0.12)',
    bubbleStrong: '#2D3943',
    tile: '#1E2A33',
    ink: '#F6F7F8',
    inkSecondary: '#C3CBD1',
    onCard: '#F2F5F7',
    onCardSecondary: '#A7B3BC',
    onCardTertiary: '#6E7C87',
    hairlineOnCard: 'rgba(255, 255, 255, 0.08)'
  }
} as const

export type BloomScheme = keyof typeof BLOOM_COLORS

/**
 * The wallpaper's palette: what is set on the dither and the small white tiles
 * on it (the header's round keys, the stats' numbers). Its ink is black by day.
 */
export const BLOOM_GROUND: Readonly<Record<BloomScheme, BloomPal>> = {
  light: {
    dark: false,
    paper: BLOOM_PINK,
    paper2: '#FFFFFF',
    card: '#FFFFFF',
    sheet: '#1E2A33',
    ink: BLOOM_PRIMARY,
    ink2: '#3D4650',
    mute: '#3D4650',
    faint: '#6E7C87',
    // Status keeps its meaning without a third hue: attention in deep bloom pink,
    // good in deep mint, the rest from the slate and the avatars' pastels.
    signal: '#B8216E',
    good: '#137A6C',
    warn: BLOOM_PINK,
    blue: '#3D4650',
    ai: '#7A5AD6',
    media: '#D6408F',
    dev: '#137A6C'
  },
  dark: {
    dark: true,
    paper: '#7C3160',
    paper2: '#1E2A33',
    card: '#1E2A33',
    sheet: '#141C22',
    ink: '#F6F7F8',
    ink2: '#C3CBD1',
    mute: '#C3CBD1',
    faint: '#6E7C87',
    signal: '#FFD1EA',
    good: '#C8FFF6',
    warn: BLOOM_PINK,
    blue: '#C3CBD1',
    ai: '#D9CCFF',
    media: BLOOM_PINK,
    dev: BLOOM_MINT
  }
}

/**
 * The slate card's palette: everything inside the one card per screen. Its
 * paper is the standard bubble (white at 14% over the slate, flattened), its
 * second paper the raised fields, its pink and mint data only.
 */
export const BLOOM_CARD: Readonly<Record<BloomScheme, BloomPal>> = {
  light: {
    dark: true,
    paper: '#3E484F',
    paper2: '#26343F',
    card: '#1E2A33',
    sheet: '#26343F',
    ink: '#F2F5F7',
    ink2: '#A7B3BC',
    mute: '#A7B3BC',
    faint: '#6E7C87',
    signal: BLOOM_PINK,
    good: BLOOM_MINT,
    warn: BLOOM_PINK,
    blue: BLOOM_MINT,
    ai: '#C9B8FF',
    media: BLOOM_PINK,
    dev: BLOOM_MINT
  },
  dark: {
    dark: true,
    paper: '#30373D',
    paper2: '#1C262E',
    card: '#141C22',
    sheet: '#1C262E',
    ink: '#F2F5F7',
    ink2: '#A7B3BC',
    mute: '#A7B3BC',
    faint: '#6E7C87',
    signal: BLOOM_PINK,
    good: BLOOM_MINT,
    warn: BLOOM_PINK,
    blue: BLOOM_MINT,
    ai: '#C9B8FF',
    media: BLOOM_PINK,
    dev: BLOOM_MINT
  }
}

/** SF Pro Rounded for what is named and pressed; SF Pro for prose. No serif; mono only where code is. */
export const BLOOM_FONT = {
  rounded: "ui-rounded, 'SF Pro Rounded', 'Arial Rounded MT Bold', Nunito, Inter, 'PingFang SC', sans-serif",
  text: "-apple-system, 'SF Pro Text', Inter, 'PingFang SC', system-ui, sans-serif",
  code: "'JetBrains Mono', 'SF Mono', Menlo, monospace"
} as const

/** The type scale (design/pixel-bloom.md · typography): size, weight, line height and tracking in px. */
export const BLOOM_TYPE = {
  display: { size: 64, weight: 900, line: 0.92, tracking: -2.4 },
  screenTitle: { size: 40, weight: 900, line: 0.95, tracking: -1.4 },
  statNumeral: { size: 52, weight: 900, line: 1, tracking: -2 },
  cardTitle: { size: 19, weight: 700, line: 1.2, tracking: 0 },
  rowTitle: { size: 17, weight: 700, line: 1.2, tracking: 0 },
  bubble: { size: 16, weight: 400, line: 1.35, tracking: 0 },
  narration: { size: 15, weight: 400, line: 1.35, tracking: 0 },
  preview: { size: 14.5, weight: 400, line: 1.3, tracking: 0 },
  pillLabel: { size: 17, weight: 700, line: 1, tracking: 0 },
  meta: { size: 13, weight: 600, line: 1.2, tracking: 0 },
  micro: { size: 11, weight: 400, line: 1.2, tracking: 0 }
} as const

export const BLOOM_RADIUS = { pixel: 0, swatch: 9, row: 18, bubble: 22, tile: 26, card: 36, full: 9999 } as const

export const BLOOM_SPACE = {
  pixelCell: 22,
  screenMargin: 16,
  cardPadding: 18,
  bubbleGap: 10,
  rowHeight: 68,
  sectionGap: 22,
  capsule: 56,
  input: 48,
  tabBar: 64,
  tabActive: 44
} as const

/** The slate card's one shadow: black at 18%, 24 blur, 12 down. */
export const BLOOM_SHADOW = '0 12px 24px rgba(0, 0, 0, 0.18)'

/**
 * The wallpaper's grid: square cells, `cols` × `rows`, drawn once and laid over
 * the whole ground with `slice`, so a cell stays square and a phone's height
 * holds about forty of them (≈ the card's 22pt). The seed fixes which cells
 * drop out early or late, the same on every boot and in the native port.
 */
export const BLOOM_DITHER = { cols: 64, rows: 40, seed: 0x5eed } as const

/** bowel's fixed scatter, seeded: 0 ≤ n < 1, the same in skin_bloom.go. */
const scatter = (i: number): number => {
  let x = Math.imul((i + BLOOM_DITHER.seed) >>> 0, 2654435761) ^ 0x9e3779b9
  x ^= x >>> 15
  x = Math.imul(x, 2246822519)
  x ^= x >>> 13
  return ((x >>> 0) % 10000) / 10000
}

/**
 * Whether the cell at (x, y) wears mint. The top half is pink and the bottom
 * mint; only every other cell (the checkerboard) may trade, with a chance that
 * rises toward the middle, nudged by the scatter so a few squares go early.
 */
export const bloomCellIsMint = (x: number, y: number): boolean => {
  const { cols, rows } = BLOOM_DITHER
  const t = rows > 1 ? y / (rows - 1) : 0
  const base = t >= 0.5
  if ((x + y) % 2 !== 0) return base
  const reach = Math.min(1, Math.max(0, 1 - Math.abs(t - 0.5) / 0.42))
  const chance = Math.min(1, Math.max(0, reach ** 1.3 + (scatter(y * cols + x) - 0.5) * 0.35))
  return scatter(y * cols + x + 7919) < chance ? !base : base
}

/** The wallpaper as an SVG body in cell units: the two halves, then each colour's traded cells. */
export const bloomDitherSvg = (top: string, bottom: string): string => {
  const { cols, rows } = BLOOM_DITHER
  const half = rows / 2
  let toMint = ''
  let toPink = ''
  for (let y = 0; y < rows; y += 1) {
    for (let x = 0; x < cols; x += 1) {
      const mint = bloomCellIsMint(x, y)
      if (y < half && mint) toMint += `M${x} ${y}h1v1h-1z`
      if (y >= half && !mint) toPink += `M${x} ${y}h1v1h-1z`
    }
  }
  return (
    `<g shape-rendering='crispEdges'>` +
    `<rect width='${cols}' height='${half}' fill='${top}'/>` +
    `<rect y='${half}' width='${cols}' height='${rows - half}' fill='${bottom}'/>` +
    `<path d='${toMint}' fill='${bottom}'/>` +
    `<path d='${toPink}' fill='${top}'/>` +
    `</g>`
  )
}
