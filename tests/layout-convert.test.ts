// A snapshot → the layout list (main/layout/layout-convert.ts, layout-svg.ts, layout-capture.ts).
import { describe, expect, it } from 'vitest'
import { LayoutDocument } from '../src/main/layout/layout-capture'
import { LayoutImages } from '../src/main/layout/layout-images'
import type { PageFetcher } from '../src/main/layout/page-fetch'
import { readLayoutDelta, readLayoutList } from '../src/shared/layout-list-read'
import type { LayoutDown } from '../src/shared/layout-wire'
import { fakeSnapshot, input, page, text, type FakeNode } from './support/layout-snapshot-fixture'

const VIEW = { width: 390, height: 844, scale: 3 }
const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex')

function imagesWith(bodies: Record<string, Buffer>): { images: LayoutImages; ready: () => Promise<void> } {
  let pending: Promise<unknown>[] = []
  const fetcher: PageFetcher = {
    fetch: (url) => {
      const body = bodies[url]
      const answer = Promise.resolve(body ? ({ kind: 'ok', body, type: 'image/png' } as const) : ({ kind: 'none' } as const))
      pending = [...pending, answer]
      return answer
    },
    stop: async () => undefined
  }
  const images = new LayoutImages({ fetcher: () => fetcher, onReady: () => undefined })
  return { images, ready: async () => { await Promise.all(pending); await new Promise((r) => setTimeout(r, 0)) } }
}

const markupOf = (list: NonNullable<ReturnType<typeof readLayoutList>>, idOf: (op: readonly unknown[]) => unknown): string => {
  const op = list.e.flatMap((e) => e.o).find((one) => one[0] === 8)
  const id = op ? idOf(op) : undefined
  return String(list.svgs.find(([svgId]) => svgId === id)?.[1] ?? '')
}

const listOf = (messages: readonly LayoutDown[]): ReturnType<typeof readLayoutList> => {
  const parts = messages.filter((m): m is Extract<LayoutDown, { t: 'lupd' }> => m.t === 'lupd')
  return readLayoutList(JSON.parse(parts.map((m) => m.data).join('')))
}

describe('the list', () => {
  it('draws text at the Mac box, fills, borders and an ROI per frame; no frame document is converted', () => {
    const frame: FakeNode = { tag: 'IFRAME', box: [0, 100, 300, 150], contentDocument: 1 }
    const styled: FakeNode = {
      tag: 'DIV',
      box: [10, 300, 100, 50],
      style: { 'background-color': 'rgb(255, 0, 0)', 'border-top-style': 'solid', 'border-top-width': '2px', 'border-top-color': 'rgb(0, 0, 255)', 'border-top-left-radius': '8px', 'border-top-right-radius': '8px', 'border-bottom-right-radius': '8px', 'border-bottom-left-radius': '8px' }
    }
    const snap = fakeSnapshot([page(text('Hello'), frame, styled), page(text('INSIDE THE FRAME'))])
    const out = new LayoutDocument(1, imagesWith({}).images).take(snap, 0, VIEW)
    expect(out.kind).toBe('messages')
    const list = out.kind === 'messages' ? listOf(out.messages) : null
    expect(list).not.toBeNull()
    const ops = list!.e.flatMap((e) => e.o)
    expect(ops).toContainEqual([6, 8, 0, 300, 20, 'Hello', 0, '#000000', 0, 0])
    expect(ops).toContainEqual([9, 0, 100, 300, 150, 'iframe'])
    expect(ops).toContainEqual([1, 10, 300, 100, 50, '#ff0000', 8])
    expect(JSON.stringify(list)).not.toContain('INSIDE THE FRAME')
  })

  it('an image goes by id only once its bytes are here, its bytes once per gen, and no address anywhere', async () => {
    const url = 'https://cdn.example.com/secret-path/photo.png?token=abc'
    const { images, ready } = imagesWith({ [url]: PNG })
    const img: FakeNode = { tag: 'IMG', attrs: { src: url }, box: [0, 0, 100, 100] }
    const doc = new LayoutDocument(1, images)
    const first = doc.take(fakeSnapshot([page(img)]), 0, VIEW)
    expect(first.kind === 'messages' && first.messages.some((m) => m.t === 'limg')).toBe(false)
    // While its bytes are on their way: a neutral placeholder, never an ROI.
    expect(first.kind === 'messages' ? listOf(first.messages)?.e.flatMap((e) => e.o).find((o) => o[0] === 9) : null).toEqual([9, 0, 0, 100, 100, 'imgwait'])
    await ready()
    const second = doc.take(fakeSnapshot([page(img)]), 0, VIEW)
    expect(second.kind).toBe('messages')
    const said = second.kind === 'messages' ? second.messages : []
    expect(said.filter((m) => m.t === 'limg')).toHaveLength(1)
    const delta = said.find((m) => m.t === 'lupd')
    expect(readLayoutDelta(JSON.parse(delta && delta.t === 'lupd' ? delta.data : 'null'))?.imgs).toEqual([[1, PNG.length, 'image/png']])
    const third = doc.take(fakeSnapshot([page(img, text('more', 200))]), 0, VIEW)
    expect(third.kind === 'messages' && third.messages.some((m) => m.t === 'limg')).toBe(false)
    for (const one of [first, second, third]) if (one.kind === 'messages') expect(JSON.stringify(one.messages)).not.toMatch(/example\.com|secret-path|token=abc/)
  })

  it('an image with no bytes to have (gone from Chrome, failed, too big) is an img ROI; a missing background is left out', async () => {
    const { images, ready } = imagesWith({})
    const img: FakeNode = { tag: 'IMG', attrs: { src: 'https://cdn.example.com/gone.png' }, box: [10, 20, 100, 80] }
    const bg: FakeNode = { tag: 'DIV', box: [0, 200, 100, 100], style: { 'background-image': 'url("https://cdn.example.com/bg.png")' } }
    const doc = new LayoutDocument(1, images)
    doc.take(fakeSnapshot([page(img, bg)]), 0, VIEW)
    await ready()
    const out = doc.take(fakeSnapshot([page(img, bg)]), 0, VIEW)
    const said = JSON.stringify(out)
    expect(said).toContain('[9,10,20,100,80,\"img\"]')
    expect(said).not.toContain('bg.png')
    expect(said).not.toContain('gone.png')
  })

  it('a subtree with filter, clip-path, mask or backdrop-filter is an effect ROI: its text is never sent', () => {
    for (const style of [{ filter: 'blur(4px)' }, { 'clip-path': 'inset(0 0 0 0)' }, { 'mask-image': 'linear-gradient(#000,#0000)' }, { 'backdrop-filter': 'blur(8px)' }]) {
      const cover: FakeNode = { tag: 'DIV', box: [0, 50, 300, 120], style, children: [text('SECRETISH TEXT', 60)] }
      const out = new LayoutDocument(1, imagesWith({}).images).take(fakeSnapshot([page(cover)]), 0, VIEW)
      const list = out.kind === 'messages' ? listOf(out.messages) : null
      const ops = list!.e.flatMap((e) => e.o)
      expect(ops, JSON.stringify(style)).toContainEqual([9, 0, 50, 300, 120, 'effect'])
      expect(JSON.stringify(list)).not.toContain('SECRETISH TEXT')
    }
  })

  it('an inline svg is rebuilt without any address, script or foreign object', () => {
    const svg: FakeNode = {
      tag: 'svg',
      attrs: { viewBox: '0 0 10 10', onload: 'steal()' },
      box: [0, 0, 20, 20],
      children: [
        { tag: 'path', attrs: { d: 'M0 0L10 10', fill: 'url(https://evil.example/x)' }, box: [0, 0, 10, 10] },
        { tag: 'use', attrs: { href: '#icon' }, box: [0, 0, 10, 10] },
        { tag: 'image', attrs: { href: 'https://evil.example/pixel.png' }, box: [0, 0, 10, 10] },
        { tag: 'foreignObject', box: [0, 0, 10, 10], children: [text('hidden html')] },
        { tag: 'a', attrs: { href: 'https://evil.example/' }, box: [0, 0, 10, 10] }
      ]
    }
    const out = new LayoutDocument(1, imagesWith({}).images).take(fakeSnapshot([page(svg)]), 0, VIEW)
    const list = out.kind === 'messages' ? listOf(out.messages) : null
    const markup = markupOf(list!, (op) => op[5])
    expect(markup).toContain('<path')
    expect(markup).toContain('href="#icon"')
    expect(markup).not.toMatch(/evil\.example|onload|foreignObject|hidden html|<image|<a /)
  })

  it('an svg copies only allowlisted attributes: no relative URL, token or handler rides in', () => {
    const svg: FakeNode = {
      tag: 'svg',
      box: [0, 0, 20, 20],
      children: [
        {
          tag: 'path',
          attrs: { d: 'M0 0L10 10', 'data-src': 'https://evil.example/a.png', 'data-token': 'SENTINEL-TOKEN', formaction: '/steal', style: 'fill:url(#x)', class: 'c', onclick: 'x()' },
          box: [0, 0, 10, 10]
        },
        { tag: 'use', attrs: { href: '/relative/icon.svg#a' }, box: [0, 0, 10, 10] }
      ]
    }
    const out = new LayoutDocument(1, imagesWith({}).images).take(fakeSnapshot([page(svg)]), 0, VIEW)
    const list = out.kind === 'messages' ? listOf(out.messages) : null
    const markup = markupOf(list!, (op) => op[5])
    expect(markup).toContain('d="M0 0L10 10"')
    expect(markup).not.toContain('evil.example')
    expect(markup).not.toContain('SENTINEL-TOKEN')
    expect(markup).not.toContain('formaction')
    expect(markup).not.toContain('relative/icon.svg')
    expect(markup).not.toContain('onclick')
    expect(markup).not.toContain('style=')
  })

  it('identical svg markup is one table entry (however many nodes draw it)', () => {
    const icon: FakeNode = { tag: 'svg', attrs: { viewBox: '0 0 10 10' }, box: [0, 0, 20, 20], children: [{ tag: 'path', attrs: { d: 'M0 0L10 10' }, box: [0, 0, 10, 10] }] }
    const out = new LayoutDocument(1, imagesWith({}).images).take(fakeSnapshot([page(icon, icon, icon)]), 0, VIEW)
    const list = out.kind === 'messages' ? listOf(out.messages) : null
    expect(list!.svgs).toHaveLength(1)
    const ids = list!.e.flatMap((e) => e.o).filter((op) => op[0] === 8).map((op) => op[5])
    expect(new Set(ids)).toEqual(new Set([list!.svgs[0][0]]))
  })

  it('a page past the svg byte budget is the picture, and stops early (no 1 GB of copies)', () => {
    // 200 distinct icons of ~16 KB each (the audit's shape: thousands sharing a large attribute).
    const d = 'M0 0' + 'L1 1'.repeat(4000)
    const icons = Array.from({ length: 200 }, (_, i) => ({ tag: 'svg', attrs: { viewBox: '0 0 10 10' }, box: [0, i, 10, 10], children: [{ tag: 'path', attrs: { d: d + i }, box: [0, i, 10, 10] }] }) as FakeNode)
    const started = performance.now()
    const out = new LayoutDocument(1, imagesWith({}).images).take(fakeSnapshot([page(...icons)]), 0, VIEW)
    const ms = performance.now() - started
    expect(out).toEqual({ kind: 'sealed', reason: 'overflow' })
    expect(ms).toBeLessThan(3000)
  })

  it('first a list, then a delta, then only an echo when nothing changed; none of it compressed', () => {
    const many = Array.from({ length: 80 }, (_, i) => text(`line number ${i}`, i * 20))
    const doc = new LayoutDocument(7, imagesWith({}).images)
    const a = doc.take(fakeSnapshot([page(...many)]), 0, VIEW)
    if (a.kind !== 'messages') throw new Error('no list')
    expect(a.messages[0]).toMatchObject({ t: 'lupd', kind: 'list', gen: 7, seq: 1 })
    expect(a.messages[0]).not.toHaveProperty('enc')
    expect(JSON.stringify(a.messages)).toContain('line number 79')
    const b = doc.take(fakeSnapshot([page(...many.slice(0, 79), text('changed', 79 * 20))]), 3, VIEW)
    expect(b.kind === 'messages' && b.messages[0]).toMatchObject({ t: 'lupd', kind: 'delta', seq: 2, echo: 3 })
    const c = doc.take(fakeSnapshot([page(...many.slice(0, 79), text('changed', 79 * 20))]), 5, VIEW)
    expect(c.kind === 'messages' && c.messages).toEqual([{ t: 'lecho', gen: 7, echo: 5 }])
    const d = doc.take(fakeSnapshot([page(...many.slice(0, 79), text('changed', 79 * 20))]), 5, VIEW)
    expect(d.kind).toBe('none')
    doc.resync()
    const e = doc.take(fakeSnapshot([page(...many.slice(0, 79), text('changed', 79 * 20))]), 5, VIEW)
    expect(e.kind === 'messages' && e.messages[0]).toMatchObject({ kind: 'list', seq: 3 })
  })

  it('a text field draws its value and placeholder; masked text (-webkit-text-security) draws bullets', () => {
    const masked: FakeNode = { text: 'abcd1234', box: [0, 400, 100, 20], style: { '-webkit-text-security': 'disc' } }
    const out = new LayoutDocument(1, imagesWith({}).images).take(fakeSnapshot([page(input({ type: 'text' }, 'plain'), input({ placeholder: 'Search' }, '', 140), masked)]), 0, VIEW)
    const said = JSON.stringify(out)
    expect(said).toContain('plain')
    expect(said).toContain('Search')
    expect(said).not.toContain('abcd1234')
  })
})
