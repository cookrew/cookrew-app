import type { ITheme } from '@xterm/xterm'
import {
  PORCELAIN_ACCENT,
  PORCELAIN_COLORS,
  PORCELAIN_FONT,
  PORCELAIN_RADIUS,
  PORCELAIN_SHADOW,
  PORCELAIN_SPACE,
  PORCELAIN_TYPE,
  porcelainDeckEdges,
  type PorcelainScheme
} from '../../../shared/porcelain-deck'

/*
 * HOW PORCELAIN DECK IS DRAWN (every value is shared/porcelain-deck.ts's).
 *
 * skin-look.ts lays the palette on the app: porcelain paper, white cards, ink
 * words. The rules below give the shapes their Porcelain Deck form and nothing
 * else: white cards at 26 with a half-point hairline and a lift you barely see,
 * the grey bubble the agent speaks in, serif for every name and title, SF Pro
 * for every label (sentence case, never mono caps), black and outlined pills,
 * the white tab capsule whose lit stop sits in a porcelain well, and — when the
 * crew is more than one card — the deck's ghost edges under the agent's sheet.
 */

/** What is named and asked, set in the serif: agents, machines, workspaces, sheet titles, the crumb. */
const HEADLINES = [
  '.cr-pet-card-name', '.zv-nm', '.zv-machine-label b', '.zv-device-label b', '.zv-tile-name', '.zv-workspace-name',
  '.cr-route-here', '.cr-route-label', '.cr-route-who b', '.gs-sheet-head h2', '.zv-fv-who b', '.dm-tile h3', '.zv-mark h3', '.da-ws-name'
].join(', ')

/** Labels and states: SF Pro, sentence case, in the secondary grey's weight. */
const LABELS = [
  '.cr-route-who small', '.zv-machine-label small', '.zv-fv-who small', '.zv-fv-used', '.zv-cnt', '.zv-st', '.zv-meta',
  '.cr-chip', '.cr-dock-family', '.cr-more-group', '.cr-kicker', '.zv-group-stop', '.zv-look-toggle', '.cr-look-toggle',
  '.zv-fv-arts-btn', '.gs-sub', '.skin-note'
].join(', ')

/** The white cards: an agent's sheet, sheets, menus and the prompt. */
const CARDS = ['.gs-sheet', '.cr-more-menu', '.cr-tune-rail', '.cr-tune-menu-panel'].join(', ')

/** The one solid action. */
const SOLID = [
  '.cr-btn.primary', '.gs-primary', '.cr-routing-btn.primary', '.cr-wsw-actions button.primary', '.fr-go', '.cr-ws-create', '.door-moved-b.primary'
].join(', ')

/** Keys that stand alone on the canvas or a card: white circles with a hairline. */
const KEYS = [
  '.cr-header .cr-btn', '.cr-header .cr-more-btn', '.cr-route-btn', '.cr-route-back', '.zv-back', '.cr-board-search:not(.open) .cr-board-box'
].join(', ')

/** Counts that something is unread: a mist tag. */
const COUNTS = ['.cr-board-badge', '.event-toast-count', '.zv-badge', '.zv-unread'].join(', ')

/** Code, the terminal and a tool's own output keep a true mono. */
const CODE = [
  'code', 'pre', 'kbd', 'samp', '.xterm', '.xterm *', '.ctx-block-tool', '.ctx-block-tool *', '.md-code', '.md-code *', '.popout-terminal', '.popout-terminal *'
].join(', ')

const px = (v: number): string => `${v}px`

type SvgUrl = (width: number, height: number, body: string, aspect?: string) => string

/** The ground: porcelain from edge to edge, one flat sheet and nothing on it (no grain, no glow). */
export const porcelainCanvas = (p: { readonly dark: boolean }, svgUrl: SvgUrl): { image: string; size: string; position: string; repeat: string } => {
  const c = PORCELAIN_COLORS[p.dark ? 'dark' : 'light']
  return { image: svgUrl(1, 1, `<rect width='1' height='1' fill='${c.canvas}'/>`, 'none'), size: '100% 100%', position: 'top left', repeat: 'no-repeat' }
}

/** The tokens the palette's arithmetic cannot reach: the black pill, the well for selection, the hairlines. */
const tokenRules = (scope: string, scheme: PorcelainScheme): string => {
  const c = PORCELAIN_COLORS[scheme]
  return `${scope} {\n${[
    `  --sumi-gold: ${c.solid};`,
    `  --sumi-on-gold: ${c.onSolid};`,
    `  --sumi-gold-soft: ${c.well};`,
    `  --sumi-wash: ${c.wash};`,
    `  --zv-wash: ${c.wash};`,
    `  --sumi-hair: ${c.hairlineSoft};`,
    `  --sumi-hair-2: ${c.hairline};`,
    `  --pd-hairline: ${c.hairline};`,
    `  --pd-bubble: ${c.bubble};`,
    `  --pd-well: ${c.well};`,
    `  --pd-dot: ${c.dot};`,
    // The canvas is flat porcelain, edge to edge: no grain on the overview.
    `  --sumi-grain: transparent;`,
    `  --zv-grain: transparent;`
  ].join('\n')}\n}`
}

/** Fonts and case: serif asks, sans answers; never all caps, never mono for words. */
const typeRules = (scope: string): string[] => [
  `${scope} {\n  --font-serif: ${PORCELAIN_FONT.serif};\n  --sumi-serif: var(--font-serif);\n  --font-body: ${PORCELAIN_FONT.text};\n  --font-mono: ${PORCELAIN_FONT.text};\n  --font-pixel: ${PORCELAIN_FONT.text};\n}`,
  `${scope} body *:not(code, pre, kbd, samp) {\n  text-transform: none !important;\n}`,
  `${scope} :is(${CODE}) {\n  font-family: ${PORCELAIN_FONT.code} !important;\n}`,
  `${scope} :is(${HEADLINES}),\n${scope} :is(${HEADLINES}) * {\n  font-family: ${PORCELAIN_FONT.serif} !important;\n  font-weight: ${PORCELAIN_TYPE.display.weight} !important;\n  letter-spacing: -0.01em;\n}`,
  // Serif asks, sans answers: a reply's prose (--fv-serif elsewhere) is SF Pro inside the bubble.
  `${scope} .look-chat .ctx-chat-bubble {\n  --fv-serif: ${PORCELAIN_FONT.text};\n  font-family: ${PORCELAIN_FONT.text};\n}`,
  `${scope} :is(${LABELS}) {\n  font-family: ${PORCELAIN_FONT.text} !important;\n  font-weight: ${PORCELAIN_TYPE.tag.weight};\n  letter-spacing: 0 !important;\n}`,
  `${scope} :is(.cr-more-group, .cr-kicker, .gs-sub) {\n  font-size: ${px(PORCELAIN_TYPE.section.size)};\n  font-weight: ${PORCELAIN_TYPE.section.weight} !important;\n  color: var(--sumi-muted);\n}`
]

/** Cards, the deck and the bubbles. */
const surfaceRules = (scope: string, scheme: PorcelainScheme): string[] => {
  const c = PORCELAIN_COLORS[scheme]
  const shadow = PORCELAIN_SHADOW[scheme]
  const edge = `0 0 0 ${PORCELAIN_SPACE.hairline}px ${c.hairline}`
  const sheet = `${scope} .zv-fullview:is(.agent, .item) .zv-fv-card`
  return [
    // The canvas carries no bar: the header sits straight on porcelain.
    `${scope} :is(body.cr-ink .cr-header, .cr-header) {\n  background: ${c.canvas} !important;\n  border-bottom-color: transparent !important;\n  box-shadow: none !important;\n}`,
    // THE CARD: white, 26 round, a half-point hairline, a lift you barely see.
    `${sheet} {\n  border: 0 !important;\n  border-radius: ${px(PORCELAIN_RADIUS.card)} !important;\n  background: ${c.surface} !important;\n  box-shadow: ${edge}, ${shadow.card} !important;\n}`,
    // THE DECK: with more than one card in the crew, the next card's hairline edge peeks under the sheet
    // (one edge: a second, inset 28, would lose its corners to the shadow's spread).
    `${scope} body:has(.cr-deck-group ~ .cr-deck-group, .cr-deck-pip ~ .cr-deck-pip) .zv-fullview:is(.agent, .item) .zv-fv-card {\n  box-shadow: ${edge}, ${porcelainDeckEdges(scheme, 1)}, ${shadow.card} !important;\n  margin-bottom: ${px(PORCELAIN_SPACE.deckOffset + 2)};\n}`,
    `${sheet} > .zv-fv-head {\n  padding-left: ${px(PORCELAIN_SPACE.cardPadding - 4)};\n  padding-right: ${px(PORCELAIN_SPACE.cardPadding - 4)};\n  border-bottom-color: ${c.hairlineSoft};\n}`,
    `${scope} :is(${CARDS}) {\n  border: 0 !important;\n  border-radius: ${px(PORCELAIN_RADIUS.card)} !important;\n  background: ${c.surface} !important;\n  box-shadow: ${edge}, ${shadow.card} !important;\n}`,
    `${scope} :is(.cr-more-menu, .cr-tune-rail, .cr-tune-menu-panel) {\n  border-radius: ${px(PORCELAIN_RADIUS.bubble)} !important;\n}`,
    // A workspace tile is a small white card.
    `${scope} .dm-tile {\n  border-color: transparent !important;\n  border-radius: ${px(PORCELAIN_RADIUS.card)} !important;\n  background: ${c.surface};\n  box-shadow: ${edge}, ${shadow.card} !important;\n  overflow: hidden;\n}`,
    `${scope} .ag-seal {\n  border-radius: ${px(PORCELAIN_RADIUS.chip)} !important;\n}`,
    // The agent speaks in the soft grey bubble: 22 round, no border, no tail.
    `${scope} .look-chat .ctx-chat-bubble {\n  border: 0 !important;\n  border-radius: ${px(PORCELAIN_RADIUS.bubble)} !important;\n  background: ${c.bubble} !important;\n  color: ${c.text} !important;\n  padding: 12px 16px;\n  font-size: ${px(PORCELAIN_TYPE.bubble.size)};\n  line-height: ${PORCELAIN_TYPE.bubble.line};\n}`,
    // Your words are a white card of their own, hairlined, on the right.
    `${scope} .look-chat .ctx-block-prompt {\n  border: 0 !important;\n  border-radius: ${px(PORCELAIN_RADIUS.bubble)} !important;\n  background: ${c.surface} !important;\n  color: ${c.ink} !important;\n  box-shadow: ${edge} !important;\n  padding: 12px 16px;\n}`,
    `${scope} .look-chat .ctx-chat-face {\n  border: ${PORCELAIN_SPACE.hairline}px solid ${c.hairline} !important;\n  background: ${c.surface};\n}`,
    // Narration — what happened, not said — is secondary words with no bubble.
    `${scope} .look-chat :is(.ctx-block-event, .ctx-block-system, .ctx-block-note) {\n  border: 0 !important;\n  background: transparent !important;\n  color: ${c.secondary} !important;\n}`,
    `${scope} :is(code, .md-code) {\n  background: ${c.well} !important;\n  color: ${c.text} !important;\n}`
  ]
}

/** Fields, pills, keys, the prompt and the tab capsule. */
const controlRules = (scope: string, scheme: PorcelainScheme): string[] => {
  const c = PORCELAIN_COLORS[scheme]
  const shadow = PORCELAIN_SHADOW[scheme]
  const edge = `0 0 0 ${PORCELAIN_SPACE.hairline}px ${c.hairline}`
  const pillEdge = `0 0 0 ${PORCELAIN_SPACE.hairline}px ${c.pillEdge}`
  const field = `input:not([type='checkbox']):not([type='radio']):not([type='range'])`
  return [
    // Fields: the white surface with a hairline, a capsule for one line.
    `${scope} :is(${field}, textarea, .gs-input) {\n  border: 0 !important;\n  background: ${c.surface} !important;\n  color: ${c.ink} !important;\n  box-shadow: ${edge} !important;\n}`,
    `${scope} :is(${field}, .gs-input) {\n  border-radius: ${px(PORCELAIN_RADIUS.full)} !important;\n}`,
    `${scope} :is(input, textarea)::placeholder {\n  color: ${c.tertiary};\n}`,
    // The prompt is a white card; its send the solid circle.
    `${scope} :is(.cr-prompt, .dcp-prompt) {\n  border: 0 !important;\n  border-radius: ${px(PORCELAIN_RADIUS.card)} !important;\n  background: ${c.surface} !important;\n  box-shadow: ${edge}, ${shadow.tab} !important;\n}`,
    `${scope} :is(.cr-prompt, .dcp-prompt) :is(textarea, ${field}) {\n  box-shadow: none !important;\n  background: transparent !important;\n}`,
    `${scope} :is(.cr-prompt button[type='submit'], .dcp-send) {\n  border: 0 !important;\n  border-radius: ${px(PORCELAIN_RADIUS.full)} !important;\n  background: ${c.solid} !important;\n  color: ${c.onSolid} !important;\n  box-shadow: none !important;\n}`,
    `${scope} :is(.cr-prompt button[type='submit'], .dcp-send) * {\n  color: ${c.onSolid} !important;\n}`,
    // Every button is a capsule; a plain one the outlined pill (white, hairline, ink word).
    `${scope} :is(.cr-btn, .cr-more-btn, .cr-chip, .cr-tune-chip, .attach-tab, .zv-group-stop) {\n  border-radius: ${px(PORCELAIN_RADIUS.full)} !important;\n}`,
    `${scope} .cr-btn:not(.primary):not(.icon):not(.on) {\n  border-color: transparent !important;\n  background: ${c.surface};\n  color: ${c.ink};\n  box-shadow: ${pillEdge};\n}`,
    // The one solid action: black, a white word (turned over at night), never a colour.
    `${scope} :is(${SOLID}):not([type='submit']) {\n  border: 0 !important;\n  border-radius: ${px(PORCELAIN_RADIUS.full)} !important;\n  background: ${c.solid} !important;\n  color: ${c.onSolid} !important;\n  font-family: ${PORCELAIN_FONT.text} !important;\n  font-weight: ${PORCELAIN_TYPE.pill.weight} !important;\n  letter-spacing: 0 !important;\n  box-shadow: none !important;\n}`,
    `${scope} :is(${SOLID}):not([type='submit']) * {\n  color: ${c.onSolid} !important;\n}`,
    // Keys on the canvas: white circles with a hairline and an ink glyph.
    `${scope} :is(${KEYS}) {\n  border-color: transparent !important;\n  border-radius: ${px(PORCELAIN_RADIUS.full)} !important;\n  background: ${c.surface} !important;\n  color: ${c.ink} !important;\n  box-shadow: ${edge} !important;\n}`,
    // The tab capsule: floating white, a hairline and a soft lift; the lit stop sits in a well.
    `${scope} .zv-controls {\n  border: 0 !important;\n  border-radius: ${px(PORCELAIN_RADIUS.full)} !important;\n  background: ${c.surface} !important;\n  color: ${c.secondary} !important;\n  box-shadow: ${edge}, ${shadow.tab} !important;\n}`,
    `${scope} .zv-controls :is(button, .zv-group-stop) {\n  background: transparent !important;\n  color: ${c.secondary} !important;\n}`,
    `${scope} .zv-controls :is(button[aria-current], button[aria-pressed='true'], .zv-group.lit .zv-group-stop),\n${scope} .zv-stops button[aria-current] {\n  border-radius: ${px(PORCELAIN_RADIUS.full)} !important;\n  background: ${c.well} !important;\n  color: ${c.ink} !important;\n  box-shadow: none !important;\n}`,
    `${scope} .zv-controls :is(button[aria-current], button[aria-pressed='true'], .zv-group.lit .zv-group-stop) * {\n  color: ${c.ink} !important;\n}`,
    `${scope} .zv-group.lit {\n  background: transparent !important;\n}`
  ]
}

/** Tags, counts, selection and the one terracotta dot. */
const stateRules = (scope: string, scheme: PorcelainScheme): string[] => {
  const c = PORCELAIN_COLORS[scheme]
  const front = `${scope} :is(.zv-fv-card, ${CARDS}, .cr-prompt, .dcp-prompt)`
  return [
    // Unread: a mist tag, its digits monospaced.
    `${scope} :is(${COUNTS}) {\n  border: 0 !important;\n  border-radius: ${px(PORCELAIN_RADIUS.full)} !important;\n  background: ${c.chipMist} !important;\n  color: ${c.chipMistInk} !important;\n  font-family: ${PORCELAIN_FONT.text};\n  font-weight: ${PORCELAIN_TYPE.tag.weight};\n  font-variant-numeric: tabular-nums;\n}`,
    // Status tags in the pastel chips, never saturated: done sage, waiting butter.
    `${scope} .cr-chip.done {\n  background: ${c.chipSage} !important;\n  color: ${c.chipSageInk} !important;\n  border-color: transparent !important;\n}`,
    `${scope} :is(.cr-chip.amber, .cr-chip.role.amber) {\n  background: ${c.chipButter} !important;\n  color: ${c.chipButterInk} !important;\n  border-color: transparent !important;\n}`,
    `${scope} :is(.cr-chip.done, .cr-chip.amber, .cr-chip.role.amber) * {\n  color: inherit !important;\n}`,
    // The deck's current page is ink; terracotta stays the one dot that needs you (a waiting agent).
    `${scope} :is(.cr-deck-pip.on, .cr-deck-pip.agent.on, .cr-deck-pip.item.on)::before {\n  background: ${c.ink} !important;\n  box-shadow: none !important;\n}`,
    // A segmented pick (agents per row) is selected by a well, never a black slab.
    `${scope} :is(.zv-view-cols .zv-fv-arts-btn[aria-pressed='true'], .cr-viewseg button[aria-pressed='true']) {\n  border-radius: ${px(PORCELAIN_RADIUS.full)} !important;\n  background: ${c.well} !important;\n  color: ${c.ink} !important;\n  box-shadow: none !important;\n}`,
    `${scope} :is(.zv-view-cols .zv-fv-arts-btn[aria-pressed='true'], .cr-viewseg button[aria-pressed='true']) * {\n  color: ${c.ink} !important;\n}`,
    // Selected is a well, never a tint; pressed a 0.98 press.
    `${front} :is(.cr-more-item.on, [aria-selected='true']) {\n  border-radius: ${px(PORCELAIN_RADIUS.bubble - 8)};\n  background: ${c.well} !important;\n  color: ${c.ink} !important;\n}`,
    `${front} :is(.cr-more-item.on, [aria-selected='true']) * {\n  color: ${c.ink} !important;\n}`,
    `${scope} :is(.cr-btn, .cr-more-btn, .cr-chip.clickable, .zv-controls button, .gs-primary):active {\n  transform: scale(0.98);\n}`,
    `${scope} ::selection {\n  background: ${c.inactive};\n  color: ${c.ink};\n}`,
    // The card's head tools are glyphs, no plates; the look's toggle sits in a well.
    `${scope} .zv-fv-head .zv-fv-arts-btn {\n  background: transparent !important;\n  box-shadow: none !important;\n  border-color: transparent !important;\n}`,
    `${scope} .zv-fv-head .cr-look-toggle {\n  border: 0 !important;\n  border-radius: ${px(PORCELAIN_RADIUS.full)} !important;\n  background: ${c.well} !important;\n  box-shadow: none !important;\n}`
  ]
}

const schemeRules = (scope: string, scheme: PorcelainScheme): string[] => [
  tokenRules(scope, scheme),
  ...typeRules(scope),
  ...surfaceRules(scope, scheme),
  ...controlRules(scope, scheme),
  ...stateRules(scope, scheme)
]

/** Porcelain Deck's own rules, after skin-look.ts's palette: by day, and by night where the device is dark. */
export const porcelainRules = (scope: string): string => {
  const night = `html:root[data-scheme='auto'][data-theme='porcelain']`
  return [...schemeRules(scope, 'light'), `@media (prefers-color-scheme: dark) {\n${schemeRules(night, 'dark').join('\n\n')}\n}`].join('\n\n')
}

/** The live terminal lives in the white card: ink words, warm greys, the chips' inks for colour. */
export const porcelainTerminal = (night: boolean): ITheme => {
  const c = PORCELAIN_COLORS[night ? 'dark' : 'light']
  return {
    background: c.surface,
    foreground: c.ink,
    cursor: c.ink,
    cursorAccent: c.surface,
    selectionBackground: c.inactive,
    black: night ? c.tertiary : c.ink,
    red: night ? c.dot : '#A9502F',
    green: c.chipSageInk,
    yellow: c.chipButterInk,
    blue: c.chipMistInk,
    magenta: night ? '#D9B8C9' : '#7A4A63',
    cyan: night ? '#A9CFCB' : '#2F5F5B',
    white: c.secondary,
    brightBlack: c.secondary,
    brightRed: night ? '#F0A487' : PORCELAIN_ACCENT,
    brightGreen: night ? '#D7E6CF' : '#56774D',
    brightYellow: night ? '#F7E3AE' : '#97721C',
    brightBlue: night ? '#DCDEF0' : '#5D6390',
    brightMagenta: night ? '#E8D0DC' : '#94607B',
    brightCyan: night ? '#C6E2DF' : '#3D7A75',
    brightWhite: c.text
  }
}
