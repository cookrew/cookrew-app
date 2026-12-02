// Prints a layout-dump spec's elements in a box, one line each, with the styles a port needs.
// node spec-dump.mjs <spec.json> [x0 y0 x1 y1] [class regex to skip]
import { readFileSync } from 'node:fs'
const [file, x0 = 0, y0 = 0, x1 = 1e9, y1 = 1e9, skip] = process.argv.slice(2)
const d = JSON.parse(readFileSync(file, 'utf8'))
const SVG = /^(path|g|circle|ellipse|defs|stop|linearGradient|radialGradient|rect|mask|line|polyline|polygon|use|clipPath|feGaussianBlur|filter|image)$/
const skipRe = skip ? new RegExp(skip) : null
const seen = new Set()
const r1 = (v) => Math.round(v * 10) / 10
for (const e of d.elements) {
  const [x, y, w, h] = e.box
  if (w < 2 || h < 2 || SVG.test(e.tag)) continue
  if (x + w < +x0 || y + h < +y0 || x > +x1 || y > +y1) continue
  if (skipRe && skipRe.test(e.cls || '')) continue
  const key = e.tag + e.cls + e.box.join()
  if (seen.has(key)) continue
  seen.add(key)
  const s = e.style
  const bits = [e.tag, (e.cls || '').slice(0, 44), e.label ? `[${e.label.slice(0, 34)}]` : '', e.text ? JSON.stringify(e.text.slice(0, 34)) : '', e.box.map(r1).join(','), s['font-size'], s['font-weight'], s['font-family'].split(',')[0], `c=${s.color}`]
  if (s['background-color'] !== 'rgba(0, 0, 0, 0)') bits.push(`bg=${s['background-color']}`)
  if (s['border-radius'] !== '0px') bits.push(`r=${s['border-radius']}`)
  if (s['box-shadow'] !== 'none') bits.push(`sh=${s['box-shadow'].slice(0, 80)}`)
  for (const side of ['top', 'bottom', 'left', 'right']) if (s[`border-${side}`] && !s[`border-${side}`].startsWith('0px')) bits.push(`b${side[0]}=${s[`border-${side}`]}`)
  if (s['letter-spacing'] !== 'normal') bits.push(`ls=${s['letter-spacing']}`)
  if (s['text-transform'] !== 'none') bits.push(s['text-transform'])
  if (s.opacity !== '1') bits.push(`op=${s.opacity}`)
  console.log(bits.filter(Boolean).join(' '))
}
