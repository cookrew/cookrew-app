// The poster DOM is drawn into a picture from an SVG that can read nothing
// outside itself (share/poster-raster.ts). So it must carry its own styles,
// and every picture in it must be a data URL: a blob: or http: one draws blank.
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { SharePoster } from '../src/renderer/src/share/SharePoster'
import { posterSvg } from '../src/renderer/src/share/poster-raster'
import { POSTER_CSS } from '../src/renderer/src/share/poster-styles'
import type { PosterTurn } from '../src/renderer/src/share/poster-model'

const turns: PosterTurn[] = [
  { index: 3, pieces: [{ kind: 'you', text: 'Why is CI red?' }, { kind: 'agent', text: 'A **flaky** test.\n\n```\nnpm test\n```', steps: 4 }], pictures: 1 },
  { index: 4, pieces: [{ kind: 'notice', text: 'A teammate woke it' }, { kind: 'agent', text: 'Done.', steps: 0 }], pictures: 0 }
]

const html = renderToStaticMarkup(
  <SharePoster agentName="Alma" harness="Claude" turns={turns} theme="night" date="2 Dec 2026" />
)

describe('the share poster', () => {
  it('carries its own stylesheet, scoped to itself', () => {
    expect(html).toMatch(/^<div class="sp-poster sp-theme-night" data-poster="">/)
    expect(html).toContain('<style>')
    expect(html).toContain('.sp-poster {')
  })

  it('every picture in it is a data URL', () => {
    const sources = [...html.matchAll(/\ssrc="([^"]*)"/g)].map((m) => m[1])
    expect(sources.length).toBeGreaterThan(0)
    for (const src of sources) expect(src.startsWith('data:image/')).toBe(true)
    expect(html).not.toMatch(/url\((?!["']?data:)/)
  })

  it('prints who, which turns and when, then the conversation with its markdown', () => {
    expect(html).toContain('<b>Alma</b><span>Claude · T3–T4</span>')
    expect(html).toContain('<time>2 Dec 2026</time>')
    expect(html).toContain('<div class="sp-you"><p>Why is CI red?</p></div>')
    expect(html).toContain('<strong>flaky</strong>')
    expect(html).toContain('<span class="sp-steps">4 steps</span>')
    expect(html).toContain('A teammate woke it')
    expect(html).toContain('+ 1 picture<')
  })

  it('ends on the brand, the headline and a QR to the site', () => {
    expect(html).toContain('Let your tokens flow freely.')
    expect(html).toContain('cookrew.dev')
    expect(html).toMatch(/<div class="sp-qr"><svg[^>]*><g[^>]*><path d="M/)
  })

  it('nothing in its stylesheet scrolls or reaches outside the poster', () => {
    const css = POSTER_CSS
    expect(css).not.toMatch(/overflow(-x|-y)?:\s*(auto|scroll)/)
    expect(css).not.toMatch(/@import|@font-face/)
    const selectors = css.replace(/\/\*[\s\S]*?\*\//g, '').match(/[^{}]+(?=\{)/g) ?? []
    for (const group of selectors) {
      for (const selector of group.split(',')) expect(selector.trim()).toMatch(/^\.sp-/)
    }
  })
})

describe('posterSvg', () => {
  it('wraps the DOM in a foreignObject of exactly its size', () => {
    expect(posterSvg('<div/>', 600, 900)).toBe(
      '<svg xmlns="http://www.w3.org/2000/svg" width="600" height="900" viewBox="0 0 600 900">' +
        '<foreignObject x="0" y="0" width="600" height="900"><div/></foreignObject></svg>'
    )
  })
})
