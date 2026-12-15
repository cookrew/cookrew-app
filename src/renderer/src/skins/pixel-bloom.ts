import type { ITheme } from '@xterm/xterm'
import {
  BLOOM_CARD,
  BLOOM_COLORS,
  BLOOM_DITHER,
  BLOOM_FONT,
  BLOOM_PINK,
  BLOOM_PRIMARY,
  BLOOM_RADIUS,
  BLOOM_SHADOW,
  BLOOM_TYPE,
  bloomDitherSvg,
  type BloomPal,
  type BloomScheme
} from '../../../shared/pixel-bloom'

/*
 * HOW PIXEL BLOOM IS DRAWN (every value is shared/pixel-bloom.ts's).
 *
 * The palette skin-look.ts lays on the app is the WALLPAPER's: black words on
 * the dither, white tiles for the small round keys. The FRONT layer — the one
 * slate card per screen — is a scope: inside an agent's sheet, a sheet, a menu
 * and the prompt, every token the app reads (--sumi-*, and the --cream / --fv-* /
 * --zv-* names built on them) is declared again from the card's palette, so all
 * that is drawn inside turns light-on-slate by itself and nothing is recoloured
 * by hand. The rules below then give the shapes their Pixel Bloom form: the 36
 * card, 22 bubbles, the black capsule, the pink send, lowercase heavy names.
 */

type Layer = { readonly image: string; readonly size?: string; readonly position?: string; readonly repeat?: string }
type SvgUrl = (width: number, height: number, body: string, aspect?: string) => string

/** The wallpaper: hard square cells over the whole ground, square at any size (slice). */
export const bloomTexture = (p: { readonly dark: boolean }, svgUrl: SvgUrl): Layer[] => {
  const c = BLOOM_COLORS[p.dark ? 'dark' : 'light']
  const { cols, rows } = BLOOM_DITHER
  return [{ image: svgUrl(cols, rows, bloomDitherSvg(c.wallpaperTop, c.wallpaperBottom), 'xMidYMid slice'), size: '100% 100%', position: 'top left', repeat: 'no-repeat' }]
}

/** What is named, set as a headline: lowercase, heavy, rounded and tight (with what is inside it). */
const HEADLINES = [
  '.cr-pet-card-name', '.zv-nm', '.zv-machine-label b', '.zv-device-label b', '.zv-tile-name', '.zv-workspace-name',
  '.cr-route-here', '.cr-route-label', '.cr-route-who b', '.gs-sheet-head h2', '.zv-fv-who b', '.dm-tile h3', '.zv-mark h3', '.da-ws-name'
].join(', ')

/** Where the slate card is: what holds conversation, lists and fields. */
export const BLOOM_FRONT = [
  '.zv-fullview:is(.agent, .item) .zv-fv-card',
  '.gs-sheet',
  '.cr-more-menu',
  '.cr-tune-rail',
  '.cr-tune-menu-panel',
  '.cr-prompt',
  '.dcp-prompt',
  '.zv-stage-term'
] as const

/** The names the app builds on --sumi-*: declared again inside the card so they follow its palette. */
const DERIVED: readonly (readonly [string, string])[] = [
  ['--cream', 'paper'], ['--cream-hi', 'card'], ['--cream-md', 'paper-2'], ['--cream-lo', 'paper-3'],
  ['--ink', 'ink'], ['--ink-soft', 'ink-soft'], ['--muted', 'muted'], ['--dim', 'dim'],
  ['--line', 'rule'], ['--line-soft', 'hair-2'], ['--amber', 'gold'], ['--amber-soft', 'gold-soft'],
  ['--amber-deep', 'seal-text'], ['--rose', 'wait'], ['--hp', 'moss'], ['--violet', 'violet'],
  ['--violet-hi', 'violet-soft'], ['--note-bg', 'note'], ['--note-text', 'note-text'], ['--on-accent', 'on-gold'],
  ['--fv-paper', 'paper'], ['--fv-card', 'card'], ['--fv-ink', 'ink'], ['--fv-soft', 'ink-soft'],
  ['--fv-muted', 'muted'], ['--fv-hair', 'hair'], ['--fv-hair-2', 'hair-2'], ['--fv-seal', 'seal'], ['--fv-wait', 'wait'],
  ['--zv-paper', 'paper'], ['--zv-paper-2', 'paper-2'], ['--zv-card', 'card'], ['--zv-ink', 'ink'],
  ['--zv-ink-soft', 'ink-soft'], ['--zv-muted', 'muted'], ['--zv-dim', 'dim'], ['--zv-hair', 'hair'],
  ['--zv-hair-2', 'hair-2'], ['--zv-rule', 'rule'], ['--zv-seal', 'seal'], ['--zv-seal-fill', 'seal-fill'],
  ['--zv-seal-text', 'seal-text'], ['--zv-on-seal', 'on-seal'], ['--zv-wait', 'wait'], ['--zv-wash', 'wash'],
  ['--zv-shadow', 'shadow'], ['--zv-shadow-sm', 'shadow-sm']
]

const declare = (tokens: Record<string, string>): string =>
  Object.entries(tokens)
    .map(([name, value]) => `  ${name}: ${value};`)
    .join('\n')

/** The card scope for one scheme: its --sumi-* and every name built on them. */
const frontScope = (scope: string, scheme: BloomScheme, tokensOf: (p: BloomPal, accent: string) => Record<string, string>): string => {
  const sumi = Object.fromEntries(Object.entries(tokensOf(BLOOM_CARD[scheme], BLOOM_PINK)).filter(([k]) => k.startsWith('--sumi-')))
  const derived = Object.fromEntries(DERIVED.map(([name, from]) => [name, `var(--sumi-${from})`]))
  const c = BLOOM_COLORS[scheme]
  return `${scope} :is(${BLOOM_FRONT.join(', ')}) {\n${declare({
    ...sumi,
    // Pink fills carry Ink words, as on the wallpaper (the send, the active stop, a lit chip).
    '--sumi-on-gold': BLOOM_PRIMARY,
    '--sumi-hair': c.hairlineOnCard,
    ...derived,
    'color-scheme': 'dark',
    color: 'var(--sumi-ink)'
  })}\n}`
}

/** The shapes: one card, bubbles, capsules, a floating dock, lowercase heavy names. */
const shapeRules = (scope: string, scheme: BloomScheme, wallpaper: Required<Layer>): string[] => {
  const c = BLOOM_COLORS[scheme]
  const front = `${scope} :is(${BLOOM_FRONT.join(', ')})`
  return [
    // Fonts: rounded for what is named and pressed, the system's text face for prose.
    `${scope} {\n  --font-serif: ${BLOOM_FONT.rounded};\n  --sumi-serif: var(--font-serif);\n  --font-body: ${BLOOM_FONT.text};\n  --font-pixel: ${BLOOM_FONT.rounded};\n}`,
    // The header sits straight on the dither: no bar, no rule.
    // (The wallpaper's own top colour, not glass: the scene that scrolls under the bar stays hidden.)
    `${scope} :is(body.cr-ink .cr-header, .cr-header) {\n  background: ${c.wallpaperTop} !important;\n  border-bottom-color: transparent !important;\n  box-shadow: none !important;\n}`,
    // An agent in full stands on the wallpaper too, not on a flat paper.
    `${scope} .zv-fullview:is(.agent, .item) {\n  background-color: ${c.wallpaperTop};\n  background-image: ${wallpaper.image};\n  background-size: ${wallpaper.size};\n  background-position: ${wallpaper.position};\n  background-repeat: ${wallpaper.repeat};\n}`,
    // Never all caps: every label keeps the case it was written in; names go lowercase below.
    `${scope} body *:not(code, pre, kbd, samp) {\n  text-transform: none !important;\n}`,
    // No mono for words: the app's label face becomes the rounded one; code, the terminal and
    // a tool's own output keep a true mono.
    `${scope} {\n  --font-mono: ${BLOOM_FONT.rounded};\n}`,
    `${scope} :is(code, pre, kbd, samp, .xterm, .xterm *, .ctx-block-tool, .ctx-block-tool *, .md-code, .md-code *, .popout-terminal, .popout-terminal *) {\n  font-family: ${BLOOM_FONT.code} !important;\n}`,
    `${front} :is(code, .md-code) {\n  color: ${c.onCard} !important;\n  background: var(--sumi-paper-2) !important;\n}`,
    // Headlines: black, lowercase, heavy and tight (never all caps).
    `${scope} :is(${HEADLINES}),\n${scope} :is(${HEADLINES}) * {\n  font-family: ${BLOOM_FONT.rounded} !important;\n  font-weight: ${BLOOM_TYPE.display.weight} !important;\n  text-transform: lowercase !important;\n  letter-spacing: -0.02em;\n}`,
    // Labels and states: sentence-case rounded meta, never mono caps.
    `${scope} :is(.cr-route-who small, .zv-machine-label small, .zv-fv-who small, .zv-fv-used, .zv-cnt, .zv-st, .zv-meta, .cr-chip, .cr-dock-family, .cr-more-group, .cr-kicker, .zv-group-stop, .zv-look-toggle, .cr-look-toggle, .zv-fv-arts-btn, .gs-sub, .skin-note) {\n  font-family: ${BLOOM_FONT.rounded} !important;\n  font-weight: ${BLOOM_TYPE.meta.weight};\n  text-transform: lowercase !important;\n  letter-spacing: 0 !important;\n}`,
    // THE CARD: slate, 36 round, no border, one soft shadow.
    `${scope} .zv-fullview:is(.agent, .item) .zv-fv-card {\n  border: 0 !important;\n  border-radius: ${BLOOM_RADIUS.card}px !important;\n  background: var(--sumi-card) !important;\n  box-shadow: ${BLOOM_SHADOW} !important;\n}`,
    `${scope} .zv-fullview:is(.agent, .item) .zv-fv-card > .zv-fv-head {\n  padding-left: 18px;\n  padding-right: 18px;\n  border-bottom-color: ${c.hairlineOnCard};\n}`,
    `${scope} :is(.gs-sheet, .cr-more-menu, .cr-tune-rail, .cr-tune-menu-panel) {\n  border: 0 !important;\n  border-radius: ${BLOOM_RADIUS.card}px !important;\n  background: var(--sumi-card) !important;\n  box-shadow: ${BLOOM_SHADOW} !important;\n}`,
    `${scope} :is(.cr-more-menu, .cr-tune-rail, .cr-tune-menu-panel) {\n  border-radius: ${BLOOM_RADIUS.bubble}px !important;\n}`,
    // Bubbles: theirs translucent grey, yours the strong slate; 22 round, no tail, no border.
    `${scope} .look-chat .ctx-chat-bubble {\n  border: 0 !important;\n  border-radius: ${BLOOM_RADIUS.bubble}px !important;\n  background: ${c.bubble} !important;\n  padding: 11px 14px;\n}`,
    `${scope} .look-chat .ctx-block-prompt {\n  border: 0 !important;\n  border-radius: ${BLOOM_RADIUS.bubble}px !important;\n  background: ${c.bubbleStrong} !important;\n  color: ${c.onCard} !important;\n  padding: 11px 14px;\n}`,
    `${scope} .look-chat .ctx-chat-face {\n  border: 2px solid var(--sumi-card) !important;\n  background: ${c.tile};\n}`,
    // Narration: what happened, not said — italic grey with no bubble.
    `${scope} .look-chat :is(.ctx-block-event, .ctx-block-system, .ctx-block-note) {\n  border: 0 !important;\n  background: transparent !important;\n  color: ${c.onCardSecondary} !important;\n  font-style: italic;\n}`,
    // Fields: the raised slate, a capsule for one line.
    `${front} :is(input:not([type='checkbox']):not([type='radio']):not([type='range']), textarea, .gs-input) {\n  border: 0 !important;\n  background: var(--sumi-paper-2) !important;\n  color: var(--sumi-ink) !important;\n  box-shadow: none !important;\n}`,
    `${front} :is(input:not([type='checkbox']):not([type='radio']):not([type='range']), .gs-input) {\n  border-radius: ${BLOOM_RADIUS.full}px !important;\n}`,
    `${front} :is(input, textarea)::placeholder {\n  color: ${c.onCardTertiary};\n}`,
    // The prompt is a slate capsule of its own; its send the one pink circle, an Ink arrow on it.
    `${scope} :is(.cr-prompt, .dcp-prompt) {\n  border: 0 !important;\n  border-radius: ${BLOOM_RADIUS.bubble + 6}px !important;\n  background: var(--sumi-card) !important;\n  box-shadow: ${BLOOM_SHADOW} !important;\n}`,
    `${scope} :is(.cr-prompt button[type='submit'], .dcp-send) {\n  border: 0 !important;\n  border-radius: ${BLOOM_RADIUS.full}px !important;\n  background: ${BLOOM_PINK} !important;\n  color: ${BLOOM_PRIMARY} !important;\n  box-shadow: none !important;\n}`,
    `${scope} :is(.cr-prompt button[type='submit'], .dcp-send) * {\n  color: ${BLOOM_PRIMARY} !important;\n}`,
    // The one primary action: a black capsule with a white rounded lowercase word. Inside the
    // slate card a white hairline keeps it from sinking into the card.
    `${scope} :is(.cr-btn.primary, .gs-primary, .cr-routing-btn.primary, .cr-wsw-actions button.primary, .fr-go, .cr-ws-create, .door-moved-b.primary):not([type='submit']) {\n  border: 0 !important;\n  border-radius: ${BLOOM_RADIUS.full}px !important;\n  background: ${BLOOM_PRIMARY} !important;\n  color: #FFFFFF !important;\n  font-family: ${BLOOM_FONT.rounded} !important;\n  font-weight: ${BLOOM_TYPE.pillLabel.weight} !important;\n  text-transform: lowercase !important;\n  letter-spacing: 0 !important;\n  box-shadow: none !important;\n}`,
    `${scope} :is(.cr-btn.primary, .gs-primary, .cr-routing-btn.primary, .cr-wsw-actions button.primary, .fr-go, .cr-ws-create, .door-moved-b.primary):not([type='submit']) * {\n  color: #FFFFFF !important;\n}`,
    `${front} :is(.cr-btn.primary, .gs-primary, .cr-routing-btn.primary, .fr-go):not([type='submit']) {\n  box-shadow: 0 0 0 1px ${c.hairlineOnCard} !important;\n}`,
    // Keys on the wallpaper: round white tiles with Ink glyphs, no outline.
    `${scope} :is(.cr-header .cr-btn, .cr-header .cr-more-btn, .cr-route-btn, .cr-route-back, .zv-back, .zv-controls button, .cr-board-search:not(.open) .cr-board-box) {\n  border-color: transparent !important;\n  border-radius: ${BLOOM_RADIUS.full}px !important;\n  box-shadow: none !important;\n}`,
    `${scope} :is(.cr-btn, .cr-more-btn, .cr-chip, .cr-tune-chip, .attach-tab, .zv-group-stop) {\n  border-radius: ${BLOOM_RADIUS.full}px !important;\n}`,
    // The bar: a floating black capsule, its words white at 55%, the lit stop a pink circle.
    `${scope} .zv-controls {\n  border: 0 !important;\n  border-radius: ${BLOOM_RADIUS.full}px !important;\n  background: ${BLOOM_PRIMARY} !important;\n  color: rgba(255, 255, 255, 0.55) !important;\n  box-shadow: ${BLOOM_SHADOW} !important;\n}`,
    `${scope} .zv-controls :is(button, .zv-group-stop) {\n  background: transparent !important;\n  color: rgba(255, 255, 255, 0.55) !important;\n}`,
    `${scope} .zv-controls :is(button, .zv-group-stop) svg {\n  color: rgba(255, 255, 255, 0.55);\n}`,
    `${scope} .zv-controls :is(button[aria-current], button[aria-pressed='true'], .zv-group.lit .zv-group-stop) {\n  background: ${BLOOM_PINK} !important;\n  color: ${BLOOM_PRIMARY} !important;\n}`,
    `${scope} .zv-controls :is(button[aria-current], button[aria-pressed='true'], .zv-group.lit .zv-group-stop) * {\n  color: ${BLOOM_PRIMARY} !important;\n}`,
    `${scope} :is(.zv-stops button[aria-current], .zv-group.lit) {\n  background: transparent !important;\n}`,
    // Unread: mint capsules with Ink digits; the deck's current page a pink capsule.
    `${scope} :is(.cr-board-badge, .event-toast-count, .zv-badge, .zv-unread) {\n  border: 0 !important;\n  border-radius: ${BLOOM_RADIUS.full}px !important;\n  background: ${scheme === 'dark' ? BLOOM_COLORS.dark.wallpaperBottom : '#9FF3E6'} !important;\n  color: ${BLOOM_PRIMARY} !important;\n  font-family: ${BLOOM_FONT.rounded};\n  font-weight: 700;\n  font-variant-numeric: tabular-nums;\n}`,
    `${scope} :is(.cr-deck-pip.on, .cr-deck-pip.agent.on, .cr-deck-pip.item.on)::before {\n  background: ${BLOOM_PINK} !important;\n  box-shadow: none !important;\n}`,
    // Selected and pressed (design/pixel-bloom.md · interactive states).
    `${front} :is(.cr-more-item.on, [aria-selected='true']) {\n  border-radius: ${BLOOM_RADIUS.row}px;\n  background: var(--sumi-paper-2) !important;\n}`,
    `${scope} :is(.cr-btn, .cr-more-btn, .cr-chip.clickable, .zv-controls button, .gs-primary):active {\n  opacity: 0.7;\n}`,
    `${scope} ::selection {\n  background: ${BLOOM_PINK};\n  color: ${BLOOM_PRIMARY};\n}`,
    // The card's head tools are glyphs, no plates; the look's toggle keeps a raised capsule.
    `${scope} .zv-fv-head .zv-fv-arts-btn {\n  background: transparent !important;\n  box-shadow: none !important;\n  border-color: transparent !important;\n}`,
    `${scope} .zv-fv-head .cr-look-toggle {\n  border: 0 !important;\n  border-radius: ${BLOOM_RADIUS.full}px !important;\n  background: var(--sumi-paper-2) !important;\n  box-shadow: none !important;\n}`,
    // A workspace on the wallpaper is a white tile, as the stats' numbers are: 26 round, no edge.
    `${scope} .dm-tile {\n  border-color: transparent !important;\n  border-radius: ${BLOOM_RADIUS.tile}px !important;\n  box-shadow: none !important;\n  overflow: hidden;\n}`,
    `${scope} .ag-seal {\n  border-radius: ${BLOOM_RADIUS.swatch}px !important;\n}`,
    // The text-dense pages keep the stops' own lit look: a pink capsule, Ink words.
    `${scope} .zv-stops button[aria-current] {\n  border-radius: ${BLOOM_RADIUS.full}px !important;\n  background: ${BLOOM_PINK} !important;\n  color: ${BLOOM_PRIMARY} !important;\n}`
  ]
}

/**
 * Pixel Bloom's own rules, after skin-look.ts's palette: the card scope (by day,
 * and by night where the device is dark) and the shapes. `tokensOf` and `svgUrl`
 * are skin-look.ts's, passed in so this file does not import its importer.
 */
export const bloomRules = (scope: string, tokensOf: (p: BloomPal, accent: string) => Record<string, string>, svgUrl: SvgUrl): string => {
  const night = `html:root[data-scheme='auto'][data-theme='bloom']`
  const wall = (dark: boolean): Required<Layer> => ({ size: 'auto', position: '0 0', repeat: 'repeat', ...bloomTexture({ dark }, svgUrl)[0] })
  return [
    frontScope(scope, 'light', tokensOf),
    ...shapeRules(scope, 'light', wall(false)),
    `@media (prefers-color-scheme: dark) {\n${[
      // Pink fills carry Ink words at night too (the palette's own pick is the dark paper).
      `${night} {\n  --sumi-on-gold: ${BLOOM_PRIMARY};\n}`,
      frontScope(night, 'dark', tokensOf),
      ...shapeRules(night, 'dark', wall(true))
    ].join('\n\n')}\n}`
  ].join('\n\n')
}

/** The live terminal lives in the card: slate ground, light words, pink and mint for colour. */
export const bloomTerminal = (night: boolean): ITheme => {
  const p = BLOOM_CARD[night ? 'dark' : 'light']
  const c = BLOOM_COLORS[night ? 'dark' : 'light']
  return {
    background: p.card,
    foreground: p.ink,
    cursor: BLOOM_PINK,
    cursorAccent: p.card,
    selectionBackground: '#4A3A47',
    black: c.cardRaised,
    red: BLOOM_PINK,
    green: '#9FF3E6',
    yellow: '#FFE3A8',
    blue: '#A8C8FF',
    magenta: '#E3B8FF',
    cyan: '#9FF3E6',
    white: p.ink2,
    brightBlack: c.onCardTertiary,
    brightRed: '#FFC6E6',
    brightGreen: '#C8FFF6',
    brightYellow: '#FFF0CC',
    brightBlue: '#CCE0FF',
    brightMagenta: '#F0D9FF',
    brightCyan: '#C8FFF6',
    brightWhite: '#FFFFFF'
  }
}
