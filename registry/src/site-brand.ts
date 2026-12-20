/**
 * THE BRAND: Cookrew, in the interface's own style (owner, 2026-12-20: the name stays Cookrew, the
 * rename to gulpill waits; the letterforms are the wordmark's own).
 *
 * The drawings are scripts/brand-ink/cookrew-mark.mjs's (registry/assets/brand/*.svg): the
 * blue-violet smiling agent under a coral cook's cap with the interface's star, and "cookrew" in
 * outlines. The geometry below is those files' own, path for path; only the `id`s are dropped (two
 * marks on one page must not repeat an id) and the wordmark wears a class, so a dark page can turn
 * its ink to paper without touching the colours of the symbol. tests/registry-brand.test.ts holds
 * every path here to the files in registry/assets/brand/.
 *
 * Which drawing goes where: the full stacked logo on the welcome screen, the horizontal one in a
 * wide header, the symbol alone in a narrow one, the square icon as the favicon and the app's icon.
 */

export const BRAND_NAME = 'Cookrew'
export const BRAND_SHORT_NAME = 'Cookrew'

/** The brand's colours (tokens.css in the rebrand package). The drawings carry the first four. */
export const BRAND_COLORS = {
  paper: '#FFF9F1',
  ink: '#322E5B',
  agent: '#786EF5',
  artifact: '#FF8564',
  surface: '#FFFFFF',
  secondary: '#655F7D',
  agentBg: '#EFEDFF',
  agentText: '#493DA8',
  artifactBg: '#FFE9E0',
  artifactText: '#923B24',
  action: '#5045BF',
  onAction: '#FFFFFF',
  focus: '#493DA8',
  divider: '#E5DEDA'
} as const

/** The symbol: the agent's face, then the cook's cap with its star. Drawn in a 493 × 423 box (symbol.svg). */
const SYMBOL_ART =
  '<g fill="#FFF9F1">' +
  '<rect x="72" y="160" width="350" height="242" rx="116" fill="#786EF5"/><rect x="185.5" y="236" width="33" height="63" rx="16.5"/><rect x="275.5" y="236" width="33" height="63" rx="16.5"/><path d="M216 332C227 358 267 358 278 332" fill="none" stroke="#FFF9F1" stroke-width="17" stroke-linecap="round"/>' +
  '</g>' +
  '<g transform="translate(247 170) rotate(10)">' +
  '<g fill="#FF8564"><circle cx="0" cy="-98" r="74"/><circle cx="-79" cy="-70" r="58"/><circle cx="79" cy="-70" r="58"/><path d="M-107 -70H107V-4Q107 22 81 22H-81Q-107 22 -107 -4Z"/></g><g fill="#FFF9F1" transform="translate(0 -82) rotate(14) scale(.54)"><path d="M-7 -90Q0 -111 7 -90C18 -38 38 -18 90 -7Q111 0 90 7C38 18 18 38 7 90Q0 111 -7 90C-18 38 -38 18 -90 7Q-111 0 -90 -7C-38 -18 -18 -38 -7 -90Z"/></g></g>'

/** The wordmark: "cookrew" in the brand ink (the second o holds the coral). */
const WORDMARK_ART =
  '<g class="gp-ink" fill="#322E5B" fill-rule="evenodd">' +
  '<path d="M107.09 160.36A70 70 0 1 1 107.09 41.64A23.5 23.5 0 0 1 82.19 81.49A23 23 0 1 0 82.19 120.51A23.5 23.5 0 0 1 107.09 160.36Z"/>' +
  '<path d="M126 101A70 70 0 1 0 266 101A70 70 0 1 0 126 101ZM173 101A23 23 0 1 0 219 101A23 23 0 1 0 173 101Z"/>' +
  '<path d="M278 101A70 70 0 1 0 418 101A70 70 0 1 0 278 101ZM325 101A23 23 0 1 0 371 101A23 23 0 1 0 325 101Z"/><circle cx="348" cy="101" r="23" fill="#FF8564"/>' +
  '<rect x="430" width="47" height="168" rx="23.5"/><path d="M488.82 123.59L545.82 75.59A23 23 0 0 0 516.18 40.41L459.18 88.41A23 23 0 0 0 488.82 123.59Z"/><path d="M465.09 117.51L519.09 163.51A23 23 0 0 0 548.91 128.49L494.91 82.49A23 23 0 0 0 465.09 117.51Z"/>' +
  '<rect x="563" y="36" width="47" height="132" rx="23.5"/><path d="M563 101A70 70 0 0 1 668 40.38A23.5 23.5 0 0 1 644.5 81.08A23 23 0 0 0 610 101A23.5 23.5 0 0 1 563 101Z"/>' +
  '<path d="M820.96 113A70 70 0 1 0 816.16 129L754 129A8 8 0 0 1 754 113ZM729 93A23 23 0 0 1 775 93Z"/>' +
  '<path d="M834 59A23 23 0 0 1 880 59V102C880 132 917 132 917 102V59A23 23 0 0 1 963 59V102C963 132 1000 132 1000 102V59A23 23 0 0 1 1046 59V104C1046 190 940 190 940 138C940 190 834 190 834 104Z"/>' +
  '</g>'
const NAMED = ` role="img" aria-label="${BRAND_NAME}"`
/** A mark inside a link that carries the name: no role, no label, so a reader hears the link once. */
const UNNAMED = ''
const svg = (cls: string, viewBox: string, body: string, a11y: string = NAMED): string =>
  `<svg class="${cls}" viewBox="${viewBox}"${a11y}>${body}</svg>`

const HORIZONTAL_BOX = '0 0 1357 330'
const HORIZONTAL_ART = `<g transform="translate(-29.5 31) scale(0.66)">${SYMBOL_ART}</g><g transform="translate(291 67) scale(1)">${WORDMARK_ART}</g>`
const SYMBOL_BOX = '0 -20 493 423'

/** The full stacked logo (logo.svg): the welcome screen's. */
export const BRAND_LOGO_SVG = svg(
  'gp-logo',
  '0 0 880 655',
  `<g transform="translate(193.5 24) scale(1)">${SYMBOL_ART}</g><g transform="translate(94.82 482) scale(0.66)">${WORDMARK_ART}</g>`
)

/** The horizontal logo (horizontal.svg): a wide header's. */
export const BRAND_HORIZONTAL_SVG = svg('gp-horizontal', HORIZONTAL_BOX, HORIZONTAL_ART)

/** The symbol alone (symbol.svg): a narrow header's. */
export const BRAND_SYMBOL_SVG = svg('gp-symbol', SYMBOL_BOX, SYMBOL_ART)

/**
 * The header's mark: the horizontal logo, and the symbol in its place once the header is narrow
 * (BRAND_MARK_CSS). The link around it carries the name; the drawings carry none of their own.
 */
export const BRAND_MARK_HTML = svg('gp-horizontal', HORIZONTAL_BOX, HORIZONTAL_ART, UNNAMED) + svg('gp-symbol', SYMBOL_BOX, SYMBOL_ART, UNNAMED)

/**
 * FOR A PAGE THAT SHOWS THE BRAND TWICE (the sign-in page: the header and the welcome logo),
 * under a byte budget: the symbol and the wordmark drawn once in a hidden sprite, and marks that
 * place them by reference, at the same transforms as the files. Put BRAND_SPRITE in the page once.
 */
export const BRAND_SPRITE = `<svg class="gp-sprite" aria-hidden="true"><defs><g id="gp-s">${SYMBOL_ART}</g><g id="gp-w">${WORDMARK_ART}</g></defs></svg>`
const place = (id: 's' | 'w', transform?: string): string => `<use href="#gp-${id}"${transform ? ` transform="${transform}"` : ''}/>`
/** The stacked logo, by reference to BRAND_SPRITE. */
export const BRAND_LOGO_USE = svg('gp-logo', '0 0 880 655', place('s', 'translate(193.5 24) scale(1)') + place('w', 'translate(94.82 482) scale(0.66)'))
/** The header's mark (horizontal, the symbol when narrow), by reference to BRAND_SPRITE. */
export const BRAND_MARK_USE =
  svg('gp-horizontal', HORIZONTAL_BOX, place('s', 'translate(-29.5 31) scale(0.66)') + place('w', 'translate(291 67) scale(1)'), UNNAMED) +
  svg('gp-symbol', SYMBOL_BOX, place('s'), UNNAMED)

/**
 * How the marks sit on a page. `--gp-word` is the wordmark's ink: the brand's on a light page,
 * paper on a dark one. The site's palette defines it (site-shell.ts), and the sign-in page takes
 * only the tokens it names as `var(--name)`, so it is named here with no fallback.
 */
export const BRAND_MARK_CSS =
  '.gp-horizontal{display:block;height:30px;width:auto;flex:0 0 auto}' +
  '.gp-symbol{display:none;height:32px;width:auto;flex:0 0 auto}' +
  '.gp-logo{display:block;width:min(100%,232px);height:auto}' +
  '.gp-ink{fill:var(--gp-word)}' +
  '.gp-sprite{position:absolute;width:0;height:0;overflow:hidden}' +
  '@media (max-width:380px){.mark .gp-horizontal{display:none}.mark .gp-symbol{display:block}}'

/** The favicon and the site's icon: the square icon on its paper tile (icon.svg). */
export const FAVICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="64" height="64" role="img" aria-label="${BRAND_NAME}"><rect width="512" height="512" rx="114" fill="#FFF9F1"/><g transform="translate(9 58) scale(1)">${SYMBOL_ART}</g></svg>`

/** The 512-pixel PNG of the same icon (registry/assets/site/, served beside the frames). */
export const BRAND_ICON_PNG = 'cookrew-icon-512.png'
/** The share card: the stacked logo on paper with the line it stands for, 1200 × 630. */
export const BRAND_SHARE_IMAGE = 'og-cookrew.jpg'
