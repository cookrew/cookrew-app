#!/usr/bin/env node
// The Cookrew mark (2026-12-20): an agent in a cook's cap with the interface's star, and "cookrew" in the
// letterforms the wordmark already had (47 wide strokes with round ends, bowls of 70 around counters of 23).
// Writes the drawings every surface reads:
//   node scripts/brand-ink/cookrew-mark.mjs          registry/assets/brand, native/app/brand, the console's favicon
//   node scripts/brand-ink/cookrew-mark.mjs --ts     prints the art for registry/src/site-brand.ts
// The rasters come after it: resources/icon.png is icon.svg at 1024 with clear corners, then app-icon.mjs,
// `go run ./tools/brandicons` from native/, and scripts/site-og.mjs.
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../..', import.meta.url))
const NAME = 'Cookrew'
const n = (v) => String(Math.round(v * 100) / 100)

// ---- the letters: x-height 31–171 around y 101, ascender from 0 ----
const CY = 101
const OUT = 70
const IN = 23
const CAP = 23.5
const at = (cx, r, deg) => {
  const a = (deg * Math.PI) / 180
  return `${n(cx + r * Math.cos(a))} ${n(CY + r * Math.sin(a))}`
}
const circle = (cx, r) => `M${n(cx - r)} ${CY}A${r} ${r} 0 1 0 ${n(cx + r)} ${CY}A${r} ${r} 0 1 0 ${n(cx - r)} ${CY}Z`
/** A bowl: the ring around a counter. */
const bowl = (x) => `<path d="${circle(x + OUT, OUT)}${circle(x + OUT, IN)}"/>`
/** Part of a bowl, from a0 to a1 clockwise (0 is east, 90 south), with round ends. */
const arc = (x, a0, a1) => {
  const cx = x + OUT
  const big = a1 - a0 > 180 ? 1 : 0
  return `<path d="M${at(cx, OUT, a0)}A${OUT} ${OUT} 0 ${big} 1 ${at(cx, OUT, a1)}A${CAP} ${CAP} 0 0 1 ${at(cx, IN, a1)}A${IN} ${IN} 0 ${big} 0 ${at(cx, IN, a0)}A${CAP} ${CAP} 0 0 1 ${at(cx, OUT, a0)}Z"/>`
}
/** A straight stroke from a to b with round ends. */
const stroke = (ax, ay, bx, by, r = 23) => {
  const d = Math.hypot(bx - ax, by - ay)
  const nx = (-(by - ay) / d) * r
  const ny = ((bx - ax) / d) * r
  return `<path d="M${n(ax + nx)} ${n(ay + ny)}L${n(bx + nx)} ${n(by + ny)}A${r} ${r} 0 0 0 ${n(bx - nx)} ${n(by - ny)}L${n(ax - nx)} ${n(ay - ny)}A${r} ${r} 0 0 0 ${n(ax + nx)} ${n(ay + ny)}Z"/>`
}
const LETTERS = {
  c: { width: 120, draw: (x) => arc(x, 58, 302) },
  o: { width: 140, draw: (x) => bowl(x) },
  // the second o holds the coral, as the i's dot did
  O: { width: 140, draw: (x) => `${bowl(x)}<circle cx="${n(x + OUT)}" cy="${CY}" r="${IN}" fill="#FF8564"/>` },
  k: { width: 127, draw: (x) => `<rect x="${n(x)}" width="47" height="168" rx="23.5"/>${stroke(x + 44, 106, x + 101, 58)}${stroke(x + 50, 100, x + 104, 146)}` },
  r: { width: 117, draw: (x) => `<rect x="${n(x)}" y="36" width="47" height="132" rx="23.5"/>${arc(x, 180, 300)}` },
  // a bowl with its eye under the top stroke and a slit under the bar
  e: {
    width: 140,
    draw: (x) =>
      `<path d="M${n(x + 138.96)} 113A70 70 0 1 0 ${n(x + 134.16)} 129L${n(x + 72)} 129A8 8 0 0 1 ${n(x + 72)} 113ZM${n(x + 47)} 93A23 23 0 0 1 ${n(x + 93)} 93Z"/>`
  },
  // the u's stems and notches, once more
  w: {
    width: 212,
    draw: (x) => {
      const X = (v) => n(x + v)
      return `<path d="M${X(0)} 59A23 23 0 0 1 ${X(46)} 59V102C${X(46)} 132 ${X(83)} 132 ${X(83)} 102V59A23 23 0 0 1 ${X(129)} 59V102C${X(129)} 132 ${X(166)} 132 ${X(166)} 102V59A23 23 0 0 1 ${X(212)} 59V104C${X(212)} 190 ${X(106)} 190 ${X(106)} 138C${X(106)} 190 ${X(0)} 190 ${X(0)} 104Z"/>`
    }
  }
}
const WORD = ['c', 'o', 'O', 'k', 'r', 'e', 'w']
const GAPS = [6, 12, 12, 6, 2, 12]
function wordmark() {
  let x = 0
  const parts = WORD.map((letter, i) => {
    const drawn = LETTERS[letter].draw(x)
    x += LETTERS[letter].width + (GAPS[i] ?? 0)
    return drawn
  })
  return { parts, width: x }
}
const WORDMARK = wordmark()

// ---- the symbol, in the 493 × 423 box the marks have always had ----
const STAR = 'M-7 -90Q0 -111 7 -90C18 -38 38 -18 90 -7Q111 0 90 7C38 18 18 38 7 90Q0 111 -7 90C-18 38 -38 18 -90 7Q-111 0 -90 -7C-38 -18 -18 -38 -7 -90Z'
const AGENT =
  '<rect x="72" y="160" width="350" height="242" rx="116" fill="#786EF5"/>' +
  '<rect x="185.5" y="236" width="33" height="63" rx="16.5"/><rect x="275.5" y="236" width="33" height="63" rx="16.5"/>' +
  '<path d="M216 332C227 358 267 358 278 332" fill="none" stroke="#FFF9F1" stroke-width="17" stroke-linecap="round"/>'
// the cap is drawn around the point it tilts on
const CAP_AT = 'translate(247 170) rotate(10)'
const CAP_ART =
  '<g fill="#FF8564"><circle cx="0" cy="-98" r="74"/><circle cx="-79" cy="-70" r="58"/><circle cx="79" cy="-70" r="58"/>' +
  '<path d="M-107 -70H107V-4Q107 22 81 22H-81Q-107 22 -107 -4Z"/></g>' +
  `<g fill="#FFF9F1" transform="translate(0 -82) rotate(14) scale(.54)"><path d="${STAR}"/></g>`

/** ids for the files (a film or an icon tool picks a half by it); none for a page that draws a mark twice. */
const symbol = (ids) => `<g${ids ? ' id="agent"' : ''} fill="#FFF9F1">\n${AGENT}\n</g>\n<g${ids ? ' id="cap"' : ''} transform="${CAP_AT}">\n${CAP_ART}</g>`
const word = (ids) => `<g${ids ? ' id="cookrew"' : ' class="gp-ink"'} fill="#322E5B" fill-rule="evenodd">\n${WORDMARK.parts.join('\n')}\n</g>`

export const BOXES = {
  symbol: [493, 423, '0 -20 493 423'],
  horizontal: [291 + WORDMARK.width + 20, 330, `0 0 ${291 + WORDMARK.width + 20} 330`],
  logo: [880, 655, '0 0 880 655'],
  icon: [512, 512, '0 0 512 512']
}
export const PLACES = {
  horizontal: { symbol: 'translate(-29.5 31) scale(0.66)', word: 'translate(291 67) scale(1)' },
  logo: { symbol: 'translate(193.5 24) scale(1)', word: `translate(${n((880 - WORDMARK.width * 0.66) / 2)} 482) scale(0.66)` },
  icon: { symbol: 'translate(9 58) scale(1)' }
}
const file = (name, body) => {
  const [w, h, box] = BOXES[name]
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="${box}" role="img" aria-label="${NAME}">\n${body}\n</svg>\n`
}
const FILES = {
  symbol: file('symbol', symbol(true)),
  horizontal: file('horizontal', `<g transform="${PLACES.horizontal.symbol}">${symbol(true)}</g><g transform="${PLACES.horizontal.word}">${word(true)}</g>`),
  logo: file('logo', `<g transform="${PLACES.logo.symbol}">${symbol(true)}</g><g transform="${PLACES.logo.word}">${word(true)}</g>`),
  icon: file('icon', `<rect width="512" height="512" rx="114" fill="#FFF9F1"/><g transform="${PLACES.icon.symbol}">${symbol(true)}</g>`)
}

if (process.argv.includes('--ts')) {
  const lines = (s) => s.split('\n').filter(Boolean)
  process.stdout.write(`SYMBOL_ART\n${lines(symbol(false)).join('\n')}\n\nWORDMARK_ART\n${lines(word(false)).join('\n')}\n\n${JSON.stringify({ BOXES, PLACES }, null, 2)}\n`)
} else {
  for (const name of ['symbol', 'horizontal', 'logo', 'icon']) writeFileSync(join(root, 'registry', 'assets', 'brand', `${name}.svg`), FILES[name])
  for (const name of ['symbol', 'horizontal', 'logo']) writeFileSync(join(root, 'native', 'app', 'brand', `${name}.svg`), FILES[name])
  writeFileSync(join(root, 'resources', 'console-public', 'favicon.svg'), FILES.icon)
  process.stdout.write(`wrote the marks; the horizontal one is ${BOXES.horizontal[0]} × 330\n`)
}
