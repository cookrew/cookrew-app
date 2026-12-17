/**
 * THE BRAND: gulpill 咕噜皮 (owner rebrand, 2026-12-18).
 *
 * Hand-written from the owner's original SVGs (registry/assets/brand/*.svg, copied unchanged
 * from the rebrand package): the blue-violet smiling agent at bottom left, the coral star cap at
 * top right, the bilingual wordmark with its letters and characters already in outlines. The
 * geometry below is those files' own, path for path; only the `id`s are dropped (two marks on
 * one page must not repeat an id) and the wordmark wears a class, so a dark page can turn its
 * ink to paper without touching the colours of the symbol. tests/registry-brand.test.ts holds
 * every path here to the files in registry/assets/brand/.
 *
 * Which drawing goes where (the brief): the full stacked logo on the welcome screen, the
 * horizontal one in a wide header, the symbol alone in a narrow one, the square icon as the
 * favicon and the app's icon. The old ink COO (scripts/brand-ink/site-brand-ink.mjs) is retired.
 */

export const BRAND_NAME = 'gulpill 咕噜皮'
export const BRAND_SHORT_NAME = 'gulpill'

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

/** The symbol: the agent's face, then the cap with its star. Drawn in a 493 × 423 box (symbol.svg). */
const SYMBOL_ART =
  '<g fill="#FFF9F1"><path fill="#786EF5" d="M137 126H293Q301 126 301 134V393Q301 401 293 401H137.5A137.5 137.5 0 0 1 137.5 126Z"/>' +
  '<rect x="108" y="198" width="33" height="63" rx="16.5"/><rect x="176" y="198" width="33" height="63" rx="16.5"/>' +
  '<path d="M132 294C141 319 176 319 185 294" fill="none" stroke="#FFF9F1" stroke-width="17" stroke-linecap="round"/></g>' +
  '<g transform="translate(175 80) rotate(-30.81015664310901)"><path fill="#FF8564" d="M6 0H155A123 123 0 0 1 155 246H0V6Q0 0 6 0Z"/>' +
  '<g fill="#FFF9F1" transform="translate(131 120) rotate(14) scale(.80)"><path d="M-7 -90Q0 -111 7 -90C18 -38 38 -18 90 -7Q111 0 90 7C38 18 18 38 7 90Q0 111 -7 90C-18 38 -38 18 -90 7Q-111 0 -90 -7C-38 -18 -18 -38 -7 -90Z"/></g></g>'

/** The wordmark: "gulpill" filled, "咕噜皮" stroked, both in the brand ink (the i's dot is coral). */
const WORDMARK_ART =
  '<g class="gp-ink" fill="#322E5B" fill-rule="evenodd">' +
  '<path d="M105 43C119 26 148 35 148 59V140C148 225 63 240 17 205C-6 187 16 154 41 168C64 183 96 181 100 154C58 178 2 145 2 99C2 50 53 17 105 43ZM50 99A23 23 0 1 0 96 99A23 23 0 1 0 50 99Z"/>' +
  '<path d="M160 59A23 23 0 0 1 206 59V102C206 132 243 132 243 102V59A23 23 0 0 1 289 59V104C289 192 160 192 160 104Z"/>' +
  '<rect x="301" width="47" height="168" rx="23.5"/>' +
  '<path d="M360 63C360 40 386 30 403 46C445 19 495 53 495 101C495 148 449 178 406 158V185A23 23 0 0 1 360 185ZM404 101A23 23 0 1 0 450 101A23 23 0 1 0 404 101Z"/>' +
  '<circle cx="527" cy="25" r="25" fill="#FF8564"/>' +
  '<rect x="503.5" y="56" width="47" height="112" rx="23.5"/><rect x="566" width="47" height="168" rx="23.5"/><rect x="628" width="47" height="168" rx="23.5"/></g>' +
  '<g class="gp-ink-line" stroke="#322E5B" stroke-width="23" stroke-linecap="round" stroke-linejoin="round" fill="none">' +
  '<rect x="736" y="51" width="34" height="85" rx="6"/><path d="M799 60H865M832 37V98"/><rect x="801" y="100" width="62" height="57" rx="6"/>' +
  '<rect x="900" y="53" width="31" stroke-width="18" height="82" rx="5"/>' +
  '<g stroke-width="10.5"><path d="M977 31L954 55M974 35H1013L996 55"/><rect x="961" y="55" width="69" height="35" rx="3"/>' +
  '<path d="M995 56V89M961 72.5H1030M954 106H1037M968 140H1021"/><rect x="962" y="122" width="67" height="36" rx="4"/></g>' +
  '<path d="M1064 156Q1079 132 1079 86V55H1181L1174 71M1128 36V95M1080 97H1168Q1148 142 1095 157M1106 98Q1124 141 1181 157"/></g>'

const NAMED = ` role="img" aria-label="${BRAND_NAME}"`
/** A mark inside a link that carries the name: no role, no label, so a reader hears the link once. */
const UNNAMED = ''
const svg = (cls: string, viewBox: string, body: string, a11y: string = NAMED): string =>
  `<svg class="${cls}" viewBox="${viewBox}"${a11y}>${body}</svg>`

const HORIZONTAL_BOX = '0 0 1580 330'
const HORIZONTAL_ART = `<g transform="translate(18 31) scale(0.66)">${SYMBOL_ART}</g><g transform="translate(358 67) scale(1)">${WORDMARK_ART}</g>`
const SYMBOL_BOX = '0 -20 493 423'

/** The full stacked logo (logo.svg): the welcome screen's. */
export const BRAND_LOGO_SVG = svg(
  'gp-logo',
  '0 0 880 655',
  `<g transform="translate(186 24) scale(1)">${SYMBOL_ART}</g><g transform="translate(18 475) scale(0.707)">${WORDMARK_ART}</g>`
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
export const BRAND_LOGO_USE = svg('gp-logo', '0 0 880 655', place('s', 'translate(186 24) scale(1)') + place('w', 'translate(18 475) scale(0.707)'))
/** The header's mark (horizontal, the symbol when narrow), by reference to BRAND_SPRITE. */
export const BRAND_MARK_USE =
  svg('gp-horizontal', HORIZONTAL_BOX, place('s', 'translate(18 31) scale(0.66)') + place('w', 'translate(358 67) scale(1)'), UNNAMED) +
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
  '.gp-ink{fill:var(--gp-word)}.gp-ink-line{stroke:var(--gp-word)}' +
  '.gp-sprite{position:absolute;width:0;height:0;overflow:hidden}' +
  '@media (max-width:380px){.mark .gp-horizontal{display:none}.mark .gp-symbol{display:block}}'

/** The favicon and the site's icon: the square icon on its paper tile (icon.svg). */
export const FAVICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="64" height="64" role="img" aria-label="${BRAND_NAME}"><rect width="512" height="512" rx="114" fill="#FFF9F1"/><g transform="translate(43 83) scale(0.86)">${SYMBOL_ART}</g></svg>`

/** The 512-pixel PNG of the same icon (registry/assets/site/, served beside the frames). */
export const BRAND_ICON_PNG = 'gulpill-icon-512.png'
/** The share card: the stacked logo on paper with the line it stands for, 1200 × 630. */
export const BRAND_SHARE_IMAGE = 'og-gulpill.jpg'
