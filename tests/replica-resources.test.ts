// THE RESOURCE TUNNEL: no URL reaches the phone, and the bytes come from the Mac (shared/replica-resources.ts).
import { describe, expect, it } from 'vitest'
import {
  cssUrls,
  isTunneledUrl,
  refFor,
  refsIn,
  REPLICA_REF_PREFIX,
  rewriteCss,
  tunnelEvent
} from '../src/shared/replica-resources'

describe('which URLs the tunnel carries', () => {
  it('carries http(s), protocol-relative and root-relative URLs', () => {
    expect(isTunneledUrl('https://cdn.example/a.png')).toBe(true)
    expect(isTunneledUrl('//cdn.example/a.png')).toBe(true)
    expect(isTunneledUrl('/static/logo.svg')).toBe(true)
  })

  it('leaves data:, blob:, javascript:, anchors, mailto: and an existing ref alone', () => {
    for (const value of ['data:image/png;base64,AA', 'blob:https://x/1', 'javascript:void 0', '#top', 'mailto:a@b', 'tel:1', `${REPLICA_REF_PREFIX}deadbeef`, '']) {
      expect(isTunneledUrl(value), value).toBe(false)
    }
  })
})

describe('a ref', () => {
  it('is stable for one URL, differs for another, and differs between cards', () => {
    expect(refFor('https://a/x.png', 'card-1')).toBe(refFor('https://a/x.png', 'card-1'))
    expect(refFor('https://a/x.png', 'card-1')).not.toBe(refFor('https://a/y.png', 'card-1'))
    expect(refFor('https://a/x.png', 'card-1')).not.toBe(refFor('https://a/x.png', 'card-2'))
  })
})

describe('rewriting a recorded snapshot', () => {
  const snapshot = {
    type: 2,
    data: {
      node: {
        tagName: 'div',
        attributes: { id: 'root' },
        childNodes: [
          { tagName: 'img', attributes: { src: 'https://cdn.example/hero.png', alt: 'hero' } },
          { tagName: 'img', attributes: { src: 'data:image/gif;base64,AA' } },
          { tagName: 'source', attributes: { srcset: 'https://cdn.example/a.png 1x, https://cdn.example/b.png 2x' } },
          { tagName: 'a', attributes: { href: 'https://example.com/page' } },
          { tagName: 'div', attributes: { style: "background:url('/static/bg.webp')" } }
        ]
      }
    }
  }

  it('replaces every site URL with a ref and keeps a map of what they were', () => {
    const into = new Map<string, string>()
    const { event, found } = tunnelEvent(snapshot, 'card-1', into)
    const text = JSON.stringify(event)
    expect(text).not.toContain('cdn.example')
    expect(text).not.toContain('/static/bg.webp')
    expect(text).not.toContain('example.com/page')
    expect(found.length).toBeGreaterThanOrEqual(5)
    for (const one of found) expect(into.get(one.ref)).toBe(one.url)
    expect(text).toContain('data:image/gif;base64,AA')
  })

  it('rewrites a style attribute and a srcset, keeping their shape', () => {
    const { event } = tunnelEvent(snapshot, 'card-1', new Map())
    const nodes = (event as { data: { node: { childNodes: { attributes: Record<string, string> }[] } } }).data.node.childNodes
    expect(nodes[2].attributes.srcset).toMatch(/^cookrewref:[0-9a-f]{8} 1x, cookrewref:[0-9a-f]{8} 2x$/)
    expect(nodes[4].attributes.style).toMatch(/^background:url\('cookrewref:[0-9a-f]{8}'\)$/)
  })

  it('finds the refs a document names, for the phone to fetch first', () => {
    const { event } = tunnelEvent(snapshot, 'card-1', new Map())
    const refs = refsIn(event)
    expect(refs.size).toBeGreaterThanOrEqual(5)
    for (const ref of refs) expect(ref).toMatch(/^[0-9a-f]{8}$/)
  })

  it('finds the URLs inside CSS text, and rewrites only those', () => {
    const css = '@font-face{src:url(//fonts.example/a.woff2) format("woff2")} .x{background:url(data:image/png;base64,AA)}'
    expect(cssUrls(css)).toEqual(['//fonts.example/a.woff2'])
    expect(rewriteCss(css, () => 'deadbeef')).toContain(`url(${REPLICA_REF_PREFIX}deadbeef)`)
    expect(rewriteCss(css, () => 'deadbeef')).toContain('url(data:image/png;base64,AA)')
  })
})
