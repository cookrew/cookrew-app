// URLS THE TUNNEL MISSED (audit 2026-12-02): raw URL attributes and CSS forms the url() regex did not read.
// shared/replica-resources.ts and shared/replica-css-urls.ts. Best effort, fail closed: whatever is not
// understood as a resource becomes inert; nothing here claims a page's text is free of addresses.
import { describe, expect, it } from 'vitest'
import { cssUrls, refsIn, REPLICA_INERT_LINK, REPLICA_REF_PREFIX, rewriteCss, tunnelEvent } from '../src/shared/replica-resources'

const node = (tagName: string, attributes: Record<string, string>): Record<string, unknown> => ({ type: 2, tagName, attributes, childNodes: [], id: 9 })
const tunnel = (value: unknown): { text: string; out: Record<string, unknown>; into: Map<string, string> } => {
  const into = new Map<string, string>()
  const out = tunnelEvent(value, 'card-1', into).event as Record<string, unknown>
  return { text: JSON.stringify(out), out, into }
}
const attrsOf = (out: Record<string, unknown>): Record<string, string> => out.attributes as Record<string, string>
const ref = (): string => 'deadbeef'

describe('a link is inert whatever form its address takes', () => {
  it('a relative path, a query, a parent path, another scheme: none of them travel', () => {
    for (const href of ['page2.html', '?token=abc123', './me/settings', '../account?id=7', 'mailto:owner@site.example', 'tel:+15551234', 'javascript:steal()', 'intent://scan#Intent', 'ftp://files.example/x', 'blob:https://site.example/1-2', 'data:text/html,<b>x</b>', ' HTTPS://site.example/a ']) {
      const { text, out, into } = tunnel(node('a', { href }))
      expect(attrsOf(out).href, href).toBe(REPLICA_INERT_LINK)
      expect(into.size, href).toBe(0)
      expect(text, href).not.toContain(href.trim())
    }
  })

  it('an in-page anchor and an empty href stay what they are', () => {
    expect(attrsOf(tunnel(node('a', { href: '#comments' })).out).href).toBe('#comments')
    expect(attrsOf(tunnel(node('a', { href: '' })).out).href).toBe('')
  })

  it('an attribute change’s href is inert in every form too', () => {
    const { text } = tunnel({ type: 3, data: { source: 0, adds: [], removes: [], texts: [], attributes: [{ id: 4, attributes: { href: 'next?page=2&sig=s3cret' } }] } })
    expect(text).not.toContain('s3cret')
  })
})

describe('attributes that name an address but are not drawn', () => {
  it('a form’s action, a button’s formaction, a ping, a cite, a longdesc and their kin become inert, never refs', () => {
    const cases: [string, Record<string, string>][] = [
      ['form', { action: '/account/delete?confirm=1' }],
      ['button', { formaction: 'https://site.example/pay?amount=900' }],
      ['a', { ping: 'https://track.example/p?u=42 https://t2.example/x' }],
      ['blockquote', { cite: 'https://site.example/private/quote' }],
      ['img', { longdesc: '/describe?id=9', src: 'data:image/gif;base64,AA' }],
      ['html', { manifest: '/app.manifest?u=1' }],
      ['div', { itemtype: 'https://schema.example/Person', itemid: 'urn:user:42' }],
      ['img', { lowsrc: '/low.png?sig=1' }],
      ['link', { rel: 'preload', as: 'image', imagesrcset: '/a.png?sig=1 1x, /b.png?sig=2 2x', href: '/a.png' }]
    ]
    for (const [tag, attributes] of cases) {
      const { text, into } = tunnel(node(tag, attributes))
      for (const [name, value] of Object.entries(attributes)) {
        if (name === 'rel' || name === 'as' || value.startsWith('data:') || name === 'href') continue
        expect(text, `${tag}[${name}]`).not.toContain(value)
        expect(text, `${tag}[${name}]`).toContain(`"${name}":"${REPLICA_INERT_LINK}"`)
      }
      expect([...into.values()].some((url) => url.includes('sig=') || url.includes('delete') || url.includes('track')), tag).toBe(false)
    }
  })

  it('a data-* attribute that holds an address is inert, and a data-src is no longer a ref', () => {
    const { out, into } = tunnel(
      node('img', {
        src: 'https://cdn.example/a.png',
        'data-src': 'https://cdn.example/private/full.png?token=t1',
        'data-srcset': '/x.png?t=2 2x',
        'data-href': '/account',
        'data-config': '{"api":"https://api.example/v1?key=k1"}',
        'data-state': 'open',
        'data-count': '12'
      })
    )
    const attributes = attrsOf(out)
    expect(attributes['data-src']).toBe(REPLICA_INERT_LINK)
    expect(attributes['data-srcset']).toBe(REPLICA_INERT_LINK)
    expect(attributes['data-href']).toBe(REPLICA_INERT_LINK)
    expect(attributes['data-config']).toBe(REPLICA_INERT_LINK)
    expect(attributes['data-state']).toBe('open')
    expect(attributes['data-count']).toBe('12')
    expect([...into.values()]).toEqual(['https://cdn.example/a.png'])
  })

  it('a body or table background is a picture, and a CSS url in a presentation attribute is rewritten', () => {
    const { text, into } = tunnel(node('body', { background: '/bg.png?sig=1' }))
    expect(text).not.toContain('sig=1')
    expect([...into.values()]).toEqual(['/bg.png?sig=1'])
    const svg = tunnel(node('rect', { fill: 'url(https://cdn.example/grad.svg#g)', mask: 'url(#local)' }))
    expect(svg.text).not.toContain('cdn.example')
    expect(attrsOf(svg.out).mask).toBe('url(#local)')
  })
})

describe('a resource attribute that is not a site URL', () => {
  it('a relative picture is a ref; another scheme or a page blob is inert; data: stays inline', () => {
    const rel = tunnel(node('img', { src: 'img/a.png?sig=1' }))
    expect(attrsOf(rel.out).src).toMatch(/^cookrewref:[0-9a-f]{8}$/)
    expect([...rel.into.values()]).toEqual(['img/a.png?sig=1'])
    for (const src of ['blob:https://site.example/5b7c', 'javascript:alert(1)', 'filesystem:https://site.example/x', 'chrome-extension://abc/i.png']) {
      const { out, into, text } = tunnel(node('img', { src }))
      expect(attrsOf(out).src, src).toBe(REPLICA_INERT_LINK)
      expect(into.size, src).toBe(0)
      expect(text, src).not.toContain('site.example')
    }
    expect(attrsOf(tunnel(node('img', { src: 'data:image/gif;base64,AA' })).out).src).toBe('data:image/gif;base64,AA')
  })

  it('a srcset entry in any form is a ref or inert, never raw', () => {
    const { out } = tunnel(node('img', { srcset: 'small.png?t=1 1x, blob:https://site.example/9 2x, data:image/gif;base64,AA 3x' }))
    const srcset = attrsOf(out).srcset
    expect(srcset).toMatch(/^cookrewref:[0-9a-f]{8} 1x, cookrewlink: 2x, data:image\/gif;base64,AA 3x$/)
  })
})

describe('CSS the url() regex did not read', () => {
  const rewritten = (css: string): string => rewriteCss(css, ref)

  it('spaces inside url( ), a quoted paren, upper case, and an escaped function name', () => {
    for (const css of [
      '.a{background:url( "/s/a).png?t=1" )}',
      '.a{background:URL(/s/a.png?t=1)}',
      '.a{background:Url(\'/s/a.png?t=1\')}',
      '.a{background:u\\72l(/s/a.png?t=1)}',
      '.a{background:\\75 rl(/s/a.png?t=1)}',
      '.a{background:url(/s/a\\).png?t=1)}'
    ]) {
      const out = rewritten(css)
      expect(out, css).not.toContain('t=1')
      expect(out, css).toContain(`${REPLICA_REF_PREFIX}deadbeef`)
    }
  })

  it('an @import by string, and image-set / image() / src() strings', () => {
    for (const css of [
      '@import "https://cdn.example/a.css?t=1";',
      "@import '/a.css?t=1' screen;",
      '@import url("/a.css?t=1") layer(base);',
      '.a{background-image:image-set("/a.png?t=1" 1x, "/b.png?t=1" 2x)}',
      '.a{background-image:-webkit-image-set(url(/a.png?t=1) 1x)}',
      '.a{background-image:image("/a.png?t=1")}',
      '@font-face{src:src("/f.woff2?t=1")}'
    ]) {
      const out = rewritten(css)
      expect(out, css).not.toContain('t=1')
      expect(out, css).toContain(`${REPLICA_REF_PREFIX}deadbeef`)
    }
  })

  it('a URL inside a comment does not travel, and a quote in a comment does not hide the rule after it', () => {
    const out = rewritten("/* it's from https://cdn.example/old.png?t=1 */ .a{background:url(/s/a.png?t=2)} /* ' */")
    expect(out).not.toContain('t=1')
    expect(out).not.toContain('t=2')
    expect(out).toContain('.a{background:url(cookrewref:deadbeef)}')
  })

  it('a non-web url() is inert; a fragment and a data: url stay', () => {
    expect(rewritten('.a{background:url(javascript:alert(1))}')).toContain(`url(${REPLICA_INERT_LINK})`)
    expect(rewritten('.a{background:url("blob:https://site.example/1")}')).toBe(`.a{background:url("${REPLICA_INERT_LINK}")}`)
    expect(rewritten('.a{filter:url(#blur)}')).toBe('.a{filter:url(#blur)}')
    expect(rewritten('.a{background:url(data:image/png;base64,AA)}')).toBe('.a{background:url(data:image/png;base64,AA)}')
  })

  it('an unterminated url( or string is cut off, not passed through', () => {
    expect(rewritten('.a{background:url(/s/a.png?t=1')).not.toContain('t=1')
    expect(rewritten('@import "/a.css?t=1')).not.toContain('t=1')
  })

  it('leaves CSS without addresses exactly as it was, and finds every URL for the prefetch', () => {
    const plain = '.a{color:red;content:"it\'s (fine)"} @media (min-width:1px){.b{margin:0 auto}}'
    expect(rewritten(plain)).toBe(plain)
    expect(cssUrls('@import "/a.css"; .x{background:image-set("/b.png" 1x)} .y{background:URL( /c.png )}').sort()).toEqual(['/a.css', '/b.png', '/c.png'])
  })

  it('inside a recorded event: a style attribute, a rule and a stylesheet text', () => {
    const { text, into } = tunnel({
      type: 2,
      data: {
        node: {
          tagName: 'div',
          attributes: { style: 'background:image-set("/a.png?t=1" 1x)' },
          childNodes: [{ type: 3, textContent: '@import "/b.css?t=2";' }]
        }
      }
    })
    expect(text).not.toContain('t=1')
    expect(text).not.toContain('t=2')
    expect(into.size).toBe(2)
    expect(refsIn(JSON.parse(text)).size).toBe(2)
  })
})
