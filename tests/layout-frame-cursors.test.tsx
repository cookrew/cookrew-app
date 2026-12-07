// Owner 12-07: 「我需要在console页面也看到agent cursors」. The console draws a
// web page as the layout stream by default, and only the picture had the
// agents' cursors: over the layout stage there were none.
import { renderToStaticMarkup } from 'react-dom/server'
import { createElement } from 'react'
import { describe, expect, it, vi } from 'vitest'

const layout = vi.hoisted(() => ({ view: { kind: 'native' } as { kind: string; reason?: string } }))
vi.mock('../src/renderer/src/api', () => ({ cookrew: () => ({}) }))
vi.mock('../src/renderer/src/layout/use-layout-stream', () => ({ useLayoutStream: () => ({ view: layout.view, bytes: 0, hint: null }) }))
vi.mock('../src/renderer/src/MobileBrowserFrame', () => ({ MobileBrowserFrame: () => createElement('div', { className: 'picture-stub' }) }))
vi.mock('../src/renderer/src/agent-registry', () => ({ useRoster: () => [{ id: 'quinn', name: 'Quinn' }] }))
vi.mock('../src/renderer/src/use-cursors', () => ({
  useCardCursors: (card: string) =>
    card === 'c1' ? [{ agent: 'quinn', at: { x: 0.25, y: 0.5 }, verb: 'hold', actedAt: 0, returningSince: null, parked: true, label: 'L5 · Fix the login', box: { x: 0, y: 0.5, w: 1, h: 0.05 } }] : []
}))
const { LayoutFrame } = await import('../src/renderer/src/layout/LayoutFrame')

const render = () => renderToStaticMarkup(createElement(LayoutFrame, { browserId: 'c1', open: true } as never))

describe('the layout stream carries the agents cursors', () => {
  it('draws them over the stage while the layout stream draws the page', () => {
    layout.view = { kind: 'native' }
    const html = render()
    expect(html).toContain('use-cursor parked')
    expect(html).toContain('Quinn · L5 · Fix the login')
    expect(html).toContain('use-held')
    expect(html).not.toContain('picture-stub')
  })

  it('leaves them to the picture once the layout stream falls back', () => {
    layout.view = { kind: 'picture', reason: 'unsealed' }
    const html = render()
    expect(html).toContain('picture-stub')
    expect(html).not.toContain('use-cursor')
  })
})
