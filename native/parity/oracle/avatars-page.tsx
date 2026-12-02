// Loaded into the reference page by avatars.mjs (vite serves it from /@fs):
// every harness × status × orch drawn by the current InkAvatar, its CSS
// resolved into attributes so the SVG draws the same with no stylesheet.
import { createElement } from 'react'
import { flushSync } from 'react-dom'
import { createRoot } from 'react-dom/client'
import { InkAvatar } from '../../../src/renderer/src/zoom/InkAvatar'
import { HARNESS_IDS } from '../../../src/shared/harness-catalog'

const STATUSES = ['idle', 'working', 'waiting', 'done', 'failed', 'offline'] as const
const PAINT = ['fill', 'stroke', 'opacity', 'fill-opacity', 'stroke-opacity', 'stroke-width', 'stroke-linecap', 'stroke-linejoin'] as const

/** A logo the SVG cannot carry (MyGo draws no <image>): a bitmap laid over it, in the avatar's 108-box. */
export interface Overlay { href: string; x: number; y: number; w: number; h: number }

async function dataUrl(href: string): Promise<string> {
  const blob = await (await fetch(href)).blob()
  return await new Promise((done) => { const r = new FileReader(); r.onload = () => done(r.result as string); r.readAsDataURL(blob) })
}

export async function drawAll(): Promise<{ svg: Record<string, string>; overlay: Record<string, Overlay> }> {
  // Rest frames: no blink, no lap turning.
  const still = document.createElement('style')
  still.textContent = '*, *::before, *::after { animation: none !important; transition: none !important }'
  document.head.append(still)
  // Inside the zoom view, where --zv-* (the ink, the red) are defined.
  let host: Element = document.querySelector('svg.ink-avatar') ?? document.body
  for (let el: Element | null = host; el; el = el.parentElement) if (getComputedStyle(el).getPropertyValue('--zv-ink').trim()) host = el
  const box = document.createElement('div')
  box.style.cssText = 'position:fixed;left:0;top:0;opacity:1;pointer-events:none'
  host.append(box)
  const out: Record<string, string> = {}
  const overlay: Record<string, Overlay> = {}
  for (const preset of [...HARNESS_IDS, 'shell'])
    for (const status of STATUSES)
      for (const orch of [false, true]) {
        const key = `${preset}/${status}/${orch ? 'orch' : 'crew'}`
        const root = createRoot(box)
        flushSync(() => root.render(createElement(InkAvatar, { id: `parity-${preset}`, preset, orch, status, size: 100, weight: 'large' })))
        const svg = box.querySelector('svg') as SVGSVGElement
        // Resolve the stylesheet: write a paint only where it differs from what the element inherits.
        const all = [...svg.querySelectorAll('*')]
        const computed = new Map(all.map((el) => [el, getComputedStyle(el)] as const))
        const rootStyle = getComputedStyle(svg)
        for (const el of all) {
          const cs = computed.get(el)!
          const up = el.parentElement === svg ? rootStyle : computed.get(el.parentElement!) ?? rootStyle
          for (const p of PAINT) {
            const v = cs.getPropertyValue(p)
            const inherited = p === 'opacity' ? '1' : up.getPropertyValue(p)
            if (v && v !== inherited) el.setAttribute(p, v.replace(/px$/, ''))
          }
          if (cs.display === 'none' || cs.visibility === 'hidden') el.setAttribute('display', 'none')
        }
        for (const p of ['fill', 'stroke']) svg.setAttribute(p, rootStyle.getPropertyValue(p))
        for (const el of [svg, ...all]) el.removeAttribute('class')
        // Logos as <image>: an SVG logo goes in as a nested <svg>, a bitmap is handed to the app.
        for (const img of [...svg.querySelectorAll('image')]) {
          const href = img.getAttribute('href') ?? img.getAttribute('xlink:href') ?? ''
          const [x, y, w, h] = ['x', 'y', 'width', 'height'].map((a) => Number(img.getAttribute(a) ?? 0))
          if (/\.svg($|\?)/.test(href) || href.startsWith('data:image/svg')) {
            const text = await (await fetch(href)).text()
            const holder = document.createElementNS('http://www.w3.org/2000/svg', 'g')
            holder.innerHTML = text.replace(/<\?xml[^>]*>/, '')
            const inner = holder.querySelector('svg')!
            for (const [a, v] of [['x', x], ['y', y], ['width', w], ['height', h]] as const) inner.setAttribute(a, String(v))
            img.replaceWith(inner)
          } else {
            // In the avatar's own box (0..1 of its width and height), wherever nested viewBoxes put it.
            const o = svg.getBoundingClientRect()
            const b = img.getBoundingClientRect()
            overlay[preset] = { href: await dataUrl(href), x: (b.left - o.left) / o.width, y: (b.top - o.top) / o.height, w: b.width / o.width, h: b.height / o.height }
            img.remove()
          }
        }
        svg.setAttribute('xmlns', 'http://www.w3.org/2000/svg')
        svg.removeAttribute('width')
        svg.removeAttribute('height')
        out[key] = svg.outerHTML
        root.unmount()
      }
  box.remove()
  still.remove()
  return { svg: out, overlay }
}
