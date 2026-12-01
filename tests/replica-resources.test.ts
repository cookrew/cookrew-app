// THE RESOURCE TUNNEL: no URL reaches the phone, and the bytes come from the Mac (shared/replica-resources.ts).
import { describe, expect, it } from 'vitest'
import {
  cssUrls,
  isReplicaResourcePath,
  isTunneledUrl,
  readResourceAsk,
  refFor,
  refsIn,
  replicaResourcePath,
  REPLICA_INERT_LINK,
  REPLICA_REF_PREFIX,
  rewriteCss,
  servableType,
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
    expect(found.map((one) => one.url).sort()).toEqual(['/static/bg.webp', 'https://cdn.example/a.png', 'https://cdn.example/b.png', 'https://cdn.example/hero.png'])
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
    expect(refs.size).toBe(4)
    for (const ref of refs) expect(ref).toMatch(/^[0-9a-f]{8}$/)
  })

  it('finds the URLs inside CSS text, and rewrites only those', () => {
    const css = '@font-face{src:url(//fonts.example/a.woff2) format("woff2")} .x{background:url(data:image/png;base64,AA)}'
    expect(cssUrls(css)).toEqual(['//fonts.example/a.woff2'])
    expect(rewriteCss(css, () => 'deadbeef')).toContain(`url(${REPLICA_REF_PREFIX}deadbeef)`)
    expect(rewriteCss(css, () => 'deadbeef')).toContain('url(data:image/png;base64,AA)')
  })
})

describe('what is a resource and what is only a place to go', () => {
  const node = (tagName: string, attributes: Record<string, string>): Record<string, unknown> => ({ type: 2, tagName, attributes, childNodes: [], id: 9 })
  const tunnel = (value: unknown): { text: string; into: Map<string, string> } => {
    const into = new Map<string, string>()
    return { text: JSON.stringify(tunnelEvent(value, 'card-1', into).event), into }
  }

  it('a link or an area is never fetched: its href becomes inert, not a ref, and no URL leaves', () => {
    for (const tag of ['a', 'area', 'base']) {
      const { text, into } = tunnel({ type: 2, data: { node: node(tag, { href: 'https://example.com/logout' }) } })
      expect(text, tag).not.toContain('example.com')
      expect(text, tag).toContain(REPLICA_INERT_LINK)
      expect(into.size, tag).toBe(0)
      expect(refsIn(JSON.parse(text)).size, tag).toBe(0)
    }
  })

  it('a link element carries a stylesheet or an icon, but a canonical or next page is only a place', () => {
    expect(tunnel(node('link', { rel: 'stylesheet', href: 'https://cdn.example/a.css' })).into.size).toBe(1)
    expect(tunnel(node('link', { rel: 'shortcut icon', href: '/favicon.png' })).into.size).toBe(1)
    expect(tunnel(node('link', { rel: 'preload', as: 'font', href: '/f.woff2' })).into.size).toBe(1)
    for (const rel of ['canonical', 'next', 'alternate', 'preload']) {
      const { text, into } = tunnel(node('link', { rel, ...(rel === 'preload' ? { as: 'fetch' } : {}), href: 'https://example.com/page/2' }))
      expect(into.size, rel).toBe(0)
      expect(text, rel).not.toContain('example.com')
    }
  })

  it("an svg image or use is a resource; a frame's document is not fetched", () => {
    expect(tunnel(node('image', { href: '/a.svg' })).into.size).toBe(1)
    expect(tunnel(node('use', { 'xlink:href': '/sprite.svg#x' })).into.size).toBe(1)
    const frame = tunnel(node('iframe', { src: 'https://ads.example/frame' }))
    expect(frame.into.size).toBe(0)
    expect(frame.text).not.toContain('ads.example')
  })

  it("a cross-origin frame's address, which rrweb keeps as rr_src, never leaves: inert, not a ref, in a snapshot or a change", () => {
    const snapshot = tunnel(node('iframe', { rr_src: 'https://passport.example/login?token=s3cret' }))
    expect(snapshot.into.size).toBe(0)
    expect(snapshot.text).not.toContain('passport.example')
    expect(snapshot.text).toContain(REPLICA_INERT_LINK)
    const changed = tunnel({
      type: 3,
      data: { source: 0, adds: [], removes: [], texts: [], attributes: [{ id: 4, attributes: { rr_src: 'https://passport.example/login?token=s3cret' } }] }
    })
    expect(changed.into.size).toBe(0)
    expect(changed.text).not.toContain('passport.example')
  })

  it('an attribute change, whose element is not named, carries a picture but never a link', () => {
    const changed = tunnel({
      type: 3,
      data: { source: 0, adds: [], removes: [], texts: [], attributes: [{ id: 4, attributes: { src: 'https://cdn.example/b.png', href: 'https://example.com/account/delete' } }] }
    })
    expect([...changed.into.values()]).toEqual(['https://cdn.example/b.png'])
    expect(changed.text).not.toContain('example.com/account')
  })

  it("a stylesheet rrweb inlined (_cssText), a rule added later and a style's new text are rewritten too", () => {
    const sheet = tunnel(node('link', { rel: 'stylesheet', href: 'https://cdn.example/a.css', _cssText: '@font-face{src:url("https://fonts.example/a.woff2")}' }))
    expect(sheet.text).not.toContain('fonts.example')
    expect([...sheet.into.values()]).toContain('https://fonts.example/a.woff2')
    const rule = tunnel({ type: 3, data: { source: 8, id: 5, adds: [{ rule: '.x{background:url(https://cdn.example/bg.png)}', index: 0 }] } })
    expect(rule.text).not.toContain('cdn.example')
    const declared = tunnel({ type: 3, data: { source: 13, id: 5, index: [0], set: { property: 'background-image', value: 'url(https://cdn.example/c.png)' } } })
    expect(declared.text).not.toContain('cdn.example')
    const texts = tunnel({ type: 3, data: { source: 0, adds: [], removes: [], attributes: [], texts: [{ id: 7, value: '.y{background:url(/d.png)}' }] } })
    expect(texts.text).not.toContain('/d.png')
  })
})

describe('the route a ref is fetched on', () => {
  it('is the replica socket’s path with /res, and reads back only a whole, well-formed ask', () => {
    const path = replicaResourcePath('card 1', 3, 'deadbeef')
    expect(path).toBe('/api/browser/card%201/replica/res?gen=3&ref=deadbeef')
    const url = new URL(path, 'http://x')
    expect(readResourceAsk(url.pathname, url.searchParams)).toEqual({ browserId: 'card 1', gen: 3, ref: 'deadbeef' })
    for (const bad of ['/api/browser/c/replica/res?gen=1&ref=DEADBEEF', '/api/browser/c/replica/res?gen=-1&ref=deadbeef', '/api/browser/c/replica/res?gen=1', '/api/browser/c/replica/res?gen=x&ref=deadbeef', '/api/browser/c/replica?gen=1&ref=deadbeef', '/api/browser/c/replica/res?gen=1&ref=deadbeef0']) {
      const one = new URL(bad, 'http://x')
      expect(readResourceAsk(one.pathname, one.searchParams), bad).toBeNull()
    }
    expect(isReplicaResourcePath('/api/browser/c/replica/res')).toBe(true)
    expect(isReplicaResourcePath('/api/browser/c/replica')).toBe(false)
  })

  it('passes pictures, fonts and stylesheets, and nothing a frame could run as a page', () => {
    expect(servableType('image/png; charset=binary')).toBe('image/png')
    expect(servableType('IMAGE/SVG+XML')).toBe('image/svg+xml')
    expect(servableType('font/woff2')).toBe('font/woff2')
    expect(servableType('text/css; charset=utf-8')).toBe('text/css')
    expect(servableType('application/font-woff')).toBe('application/font-woff')
    expect(servableType('')).toBe('application/octet-stream')
    expect(servableType(undefined)).toBe('application/octet-stream')
    for (const type of ['text/html', 'application/xhtml+xml', 'text/javascript', 'application/json', 'text/xml', 'multipart/x-mixed-replace']) {
      expect(servableType(type), type).toBeNull()
    }
  })
})
