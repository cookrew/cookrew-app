/**
 * PORCELAIN DECK: every value the Porcelain Deck skin draws with, in one place
 * (the style card is DESIGN.md at the repo root; stringers.io · porcelain-deck).
 *
 * A quiet desk with a short stack of index cards on it. The canvas is warm
 * porcelain from edge to edge; on it sit only white hairline cards (an agent's
 * sheet, a sheet, a menu, the prompt) and the soft grey bubble the agent
 * speaks in. Serif asks — every name, title and big figure; SF Pro answers —
 * everything that explains. Black is ink and the one solid pill; the rest is
 * warm grey. One terracotta dot is the only warm accent: it marks what needs
 * you now (a waiting agent, the deck's current page), never a button.
 *
 * Who reads this file: the renderer's skin (skins/porcelain-deck.ts, through
 * skin-look.ts · LOOKS.porcelain), and — by the oracle, value for value — the
 * native port (native/app/skin_porcelain.go). Change a value here and regenerate:
 *
 *   node native/parity/oracle/skins.mjs --write     tokens.json
 */

/** A palette in skin-look.ts · Pal's shape (kept free of the renderer so the registry can read it). */
export interface PorcelainPal {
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

/** Ink, and the fill of the one solid pill (DESIGN.md · colors.primary). */
export const PORCELAIN_PRIMARY = '#111111'
/** The one warm accent: a dot, never a fill or a word's colour on a button. */
export const PORCELAIN_ACCENT = '#D9714E'

/** The style card's colours, by scheme (DESIGN.md · colors). */
export const PORCELAIN_COLORS = {
  light: {
    canvas: '#F7F5F0',
    surface: '#FFFFFF',
    bubble: '#ECEAE5',
    well: '#EFEDE8',
    hairline: '#DAD7D0',
    hairlineSoft: '#E6E3DD',
    pillEdge: '#CFCBC3',
    inactive: '#E3E0DA',
    // A breath of ink: the wash under a workspace's crew and an active line.
    wash: 'rgba(17, 17, 17, 0.04)',
    ink: PORCELAIN_PRIMARY,
    text: '#2B2A27',
    secondary: '#6E6C67',
    tertiary: '#A3A09A',
    // The solid pill: black with a white word by day.
    solid: PORCELAIN_PRIMARY,
    onSolid: '#FFFFFF',
    dot: PORCELAIN_ACCENT,
    chipButter: '#F6E1A8',
    chipButterInk: '#7A5A12',
    chipSage: '#DCE5D4',
    chipSageInk: '#3F5A38',
    chipMist: '#E1E2EC',
    chipMistInk: '#454A6B'
  },
  dark: {
    canvas: '#161513',
    surface: '#211F1C',
    bubble: '#2B2926',
    well: '#2E2C29',
    hairline: '#3A3733',
    hairlineSoft: '#302D2A',
    pillEdge: '#47433E',
    inactive: '#34312D',
    wash: 'rgba(244, 242, 237, 0.05)',
    ink: '#F4F2ED',
    text: '#E2DFD8',
    secondary: '#9D9992',
    tertiary: '#6C6964',
    // At night the solid pill turns over: porcelain ink with a dark word.
    solid: '#F4F2ED',
    onSolid: '#161513',
    dot: '#E0805E',
    chipButter: '#4A3E1E',
    chipButterInk: '#F1D58A',
    chipSage: '#2F3A2B',
    chipSageInk: '#BFD3B5',
    chipMist: '#2E3040',
    chipMistInk: '#C5C8E0'
  }
} as const

export type PorcelainScheme = keyof typeof PORCELAIN_COLORS

/**
 * The palettes the app wears. Paper is the canvas, the second paper the well
 * (selected rows, raised fields), card and sheet the white surface. Status
 * keeps its meaning without saturated green or red: waiting is terracotta (it
 * is what needs you now), good is the sage chip's ink, a warning the butter's,
 * the rest the mist's.
 */
export const PORCELAIN_PALETTE: Readonly<Record<PorcelainScheme, PorcelainPal>> = {
  light: {
    dark: false,
    paper: PORCELAIN_COLORS.light.canvas,
    paper2: PORCELAIN_COLORS.light.well,
    card: PORCELAIN_COLORS.light.surface,
    sheet: PORCELAIN_COLORS.light.surface,
    ink: PORCELAIN_COLORS.light.ink,
    ink2: PORCELAIN_COLORS.light.text,
    mute: PORCELAIN_COLORS.light.secondary,
    faint: PORCELAIN_COLORS.light.tertiary,
    signal: PORCELAIN_ACCENT,
    good: PORCELAIN_COLORS.light.chipSageInk,
    warn: PORCELAIN_COLORS.light.chipButterInk,
    blue: PORCELAIN_COLORS.light.chipMistInk,
    ai: PORCELAIN_COLORS.light.chipMistInk,
    media: PORCELAIN_COLORS.light.chipButterInk,
    dev: PORCELAIN_COLORS.light.chipSageInk
  },
  dark: {
    dark: true,
    paper: PORCELAIN_COLORS.dark.canvas,
    paper2: PORCELAIN_COLORS.dark.well,
    card: PORCELAIN_COLORS.dark.surface,
    sheet: PORCELAIN_COLORS.dark.surface,
    ink: PORCELAIN_COLORS.dark.ink,
    ink2: PORCELAIN_COLORS.dark.text,
    mute: PORCELAIN_COLORS.dark.secondary,
    faint: PORCELAIN_COLORS.dark.tertiary,
    signal: PORCELAIN_COLORS.dark.dot,
    good: PORCELAIN_COLORS.dark.chipSageInk,
    warn: PORCELAIN_COLORS.dark.chipButterInk,
    blue: PORCELAIN_COLORS.dark.chipMistInk,
    ai: PORCELAIN_COLORS.dark.chipMistInk,
    media: PORCELAIN_COLORS.dark.chipButterInk,
    dev: PORCELAIN_COLORS.dark.chipSageInk
  }
}

/**
 * New York for what is asked and named (Safari's ui-serif is New York; Iowan,
 * then the shipped Literata, stand in elsewhere); SF Pro for what explains.
 * Mono only where code is.
 */
export const PORCELAIN_FONT = {
  serif: "ui-serif, 'New York', 'Iowan Old Style', Literata, 'Songti SC', serif",
  text: "-apple-system, 'SF Pro Text', Inter, 'PingFang SC', system-ui, sans-serif",
  code: "'JetBrains Mono', 'SF Mono', Menlo, monospace"
} as const

/** The type scale (DESIGN.md · typography): size, weight, line height and tracking in px. */
export const PORCELAIN_TYPE = {
  display: { size: 36, weight: 500, line: 1.08, tracking: -0.9 },
  figure: { size: 52, weight: 400, line: 1, tracking: -1.2 },
  question: { size: 25, weight: 500, line: 1.15, tracking: -0.4 },
  rowTitle: { size: 17.5, weight: 500, line: 1.25, tracking: -0.1 },
  section: { size: 13, weight: 600, line: 1.2, tracking: 0.2 },
  bubble: { size: 16.5, weight: 400, line: 1.4, tracking: 0 },
  rationale: { size: 17, weight: 400, line: 1.35, tracking: 0 },
  pill: { size: 17, weight: 500, line: 1, tracking: 0 },
  body: { size: 15, weight: 400, line: 1.4, tracking: 0 },
  meta: { size: 14, weight: 400, line: 1.3, tracking: 0 },
  tag: { size: 12, weight: 500, line: 1, tracking: 0 },
  tab: { size: 11.5, weight: 500, line: 1, tracking: 0 }
} as const

export const PORCELAIN_RADIUS = { chip: 5, bubble: 22, card: 26, full: 9999 } as const

export const PORCELAIN_SPACE = {
  margin: 20,
  cardPadding: 22,
  cardGap: 14,
  deckOffset: 9,
  deckInset: 14,
  sectionGap: 30,
  pill: 52,
  tab: 64,
  bubblePadX: 18,
  bubblePadY: 16,
  hairline: 0.5
} as const

/** Lift, not depth: the card's and the floating tab capsule's shadows, by scheme. */
export const PORCELAIN_SHADOW = {
  light: { card: '0 6px 18px rgba(0, 0, 0, 0.04)', tab: '0 8px 24px rgba(0, 0, 0, 0.06)' },
  dark: { card: '0 6px 18px rgba(0, 0, 0, 0.32)', tab: '0 8px 24px rgba(0, 0, 0, 0.4)' }
} as const

/**
 * The deck's ghost edges under a card, as box-shadow layers (no extra element):
 * each lower card inset `deckInset` per side and `deckOffset` lower than the
 * one above, only its hairline bottom edge showing. A shadow's spread shrinks
 * it on every side, so its offset is the visible drop plus the inset.
 */
export const porcelainDeckEdges = (scheme: PorcelainScheme, depth: 1 | 2): string => {
  const c = PORCELAIN_COLORS[scheme]
  const { deckInset, deckOffset, hairline } = PORCELAIN_SPACE
  const layers: string[] = []
  for (let i = 1; i <= depth; i += 1) {
    const inset = deckInset * i
    const drop = deckOffset * i + inset
    layers.push(`0 ${drop}px 0 -${inset}px ${c.surface}`, `0 ${drop + hairline}px 0 -${inset - hairline}px ${c.hairline}`)
  }
  return layers.join(', ')
}
