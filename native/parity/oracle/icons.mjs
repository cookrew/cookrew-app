// node native/parity/oracle/icons.mjs → native/app/icons.json
// The header's and the stage's icons as the current renderer draws them (its
// own SVGs, in currentColor), keyed by where they stand.
import { writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { tab, sleep } from '../../../scripts/site-demo/cdp.mjs'

const target = fileURLToPath(new URL('../../app/icons.json', import.meta.url))
const t = await tab()
await t.size(1180, 760, { mobile: false, dsf: 1, scheme: 'light' })
await t.go('http://127.0.0.1:5397/')
await sleep(8000)
await t.value(`document.querySelector('button[aria-label="workspaces"]').click()`)
await sleep(2000)
const icons = await t.value(`(() => {
  const at = {
    device: '.cr-route-device svg', search: '.cr-board-box svg', more: '.cr-more-btn svg',
    popout: '.zv-view-tools button:last-child svg, .zv-view-tools svg:last-of-type',
    browsers: '.zv-tile-counts svg, .dm-count.items svg', notes: '.dm-count.items svg:last-of-type'
  }
  const out = {}
  for (const [name, sel] of Object.entries(at)) {
    const el = document.querySelector(sel)
    if (!el) continue
    const svg = el.cloneNode(true)
    svg.removeAttribute('class')
    svg.setAttribute('xmlns', 'http://www.w3.org/2000/svg')
    out[name] = svg.outerHTML
  }
  return out
})()`)
// The crew's: a note's glyph on a shoulder, the head's browser and note counts, the columns' grid.
for (const [sel, text] of [['.zv-door.agents', 'Release Room'], ['.zv-group.agents .zv-group-stop']]) {
  await t.value(`(() => { const el = [...document.querySelectorAll(${JSON.stringify(sel)})].find((e) => ${text ? `(e.textContent || '').includes(${JSON.stringify(text)})` : 'true'}); el && el.click() })()`)
  await sleep(2500)
}
Object.assign(icons, await t.value(`(() => {
  const out = {}
  const take = (name, el) => {
    if (!el) return
    // The glyphs are painted by the stylesheet (fill: none; stroke: currentColor): resolve it onto the copy.
    const svg = el.cloneNode(true)
    const live = [el, ...el.querySelectorAll('*')]
    ;[svg, ...svg.querySelectorAll('*')].forEach((node, i) => {
      const cs = getComputedStyle(live[i])
      for (const p of ['fill', 'stroke', 'stroke-width', 'stroke-linecap', 'stroke-linejoin']) {
        let v = cs.getPropertyValue(p)
        if (!v) continue
        if (v === cs.color) v = 'currentColor'
        node.setAttribute(p, v.replace(/px$/, ''))
      }
      node.removeAttribute('class')
    })
    svg.setAttribute('xmlns', 'http://www.w3.org/2000/svg')
    out[name] = svg.outerHTML
  }
  take('note', document.querySelector('.zv-face-item svg.zv-glyph'))
  const head = [...document.querySelectorAll('svg.zv-glyph')].filter((g) => !g.closest('.zv-face-item'))
  // The head's counts: the browsers' glyph is the frame (a rect), the notes' the page.
  const page = head.find((g) => g.querySelector('path') && !g.querySelector('rect'))
  const frame = head.find((g) => g.querySelector('rect'))
  take('browsers', frame)
  take('notes', page)
  take('grid', document.querySelector('svg.zv-cols-glyph'))
  return out
})()`))
// The full view's: an agent's own tools, the deck's, the prompt's keys and trays (keyed by their button's label).
for (const sel of ['.zv-av[aria-label^="Reviewer"]', 'button[aria-label="Open Reviewer in full"]']) {
  await t.value(`document.querySelector(${JSON.stringify(sel)})?.click()`)
  await sleep(2500)
}
Object.assign(icons, await t.value(`(() => {
  const out = {}
  const take = (name, el) => {
    if (!el || out[name]) return
    const svg = el.cloneNode(true)
    const live = [el, ...el.querySelectorAll('*')]
    ;[svg, ...svg.querySelectorAll('*')].forEach((node, i) => {
      const cs = getComputedStyle(live[i])
      for (const p of ['fill', 'stroke', 'stroke-width', 'stroke-linecap', 'stroke-linejoin']) {
        let v = cs.getPropertyValue(p)
        if (!v) continue
        if (v === cs.color) v = 'currentColor'
        node.setAttribute(p, v.replace(/px$/, ''))
      }
      node.removeAttribute('class')
    })
    svg.setAttribute('xmlns', 'http://www.w3.org/2000/svg')
    out[name] = svg.outerHTML
  }
  const named = { 'New note for Reviewer': 'fv-note', 'New browser for Reviewer': 'fv-browser', 'New secret for Reviewer': 'fv-secret', 'Remote desktop': 'fv-desk',
    'Attach files': 'attach', 'Speak replies aloud': 'speak', 'Arrow left': 'key-left', 'Arrow down': 'key-down', 'Arrow up': 'key-up', 'Arrow right': 'key-right',
    'Paste from the clipboard': 'paste', 'More tools': 'more-tools', 'Dictate': 'mic', 'Send': 'send' }
  for (const b of document.querySelectorAll('button[aria-label]')) {
    const name = named[b.getAttribute('aria-label')]
    if (name) take(name, b.querySelector('svg'))
  }
  take('agent', document.querySelector('.cr-route-agent svg'))
  return out
})()`))
writeFileSync(target, JSON.stringify(icons, null, 1) + '\n')
console.log(Object.keys(icons).join(' '), '→', target)
await t.close()
process.exit(0)
