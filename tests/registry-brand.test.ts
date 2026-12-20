import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  BRAND_COLORS,
  BRAND_HORIZONTAL_SVG,
  BRAND_ICON_PNG,
  BRAND_LOGO_SVG,
  BRAND_LOGO_USE,
  BRAND_MARK_HTML,
  BRAND_MARK_USE,
  BRAND_NAME,
  BRAND_SHARE_IMAGE,
  BRAND_SPRITE,
  BRAND_SYMBOL_SVG,
  FAVICON_SVG
} from '../registry/src/site-brand'
import { authPageHtml } from '../registry/src/auth-page'
import { staticHomePage } from '../registry/src/site-home'
import { mePage } from '../registry/src/site-account'
import { webManifest } from '../registry/src/site-seo'
import { SITE_FRAMES, withStaticSite } from '../registry/src/site-shell'

// The brand (owner, 2026-12-20: the name stays Cookrew, drawn in the interface's style): the same drawings on every surface a visitor sees.
const ROOT = path.join(__dirname, '..')
const BRAND_DIR = path.join(ROOT, 'registry', 'assets', 'brand')
const CONSOLE = 'https://console.cookrew.dev'
const homeBody = (): string => withStaticSite({ console: CONSOLE, auth: 'https://auth.cookrew.dev' }, () => staticHomePage({ release: null, commits: null, console: CONSOLE })).body
const accountBody = (): string => mePage(null, { site: 'https://cookrew.dev', console: CONSOLE, home: '/account' }).body
const authBody = (): string => authPageHtml({ authOrigin: 'https://auth.cookrew.dev', productOrigin: 'https://cookrew.dev', assetVersion: 'v1', path: '/' })

/** Every drawing instruction in an SVG: each path's d, each rect's and circle's geometry, each transform. */
const geometry = (svg: string): string[] =>
  [...svg.matchAll(/\s(d|transform|x|y|width|height|rx|cx|cy|r)="([^"]+)"/g)].map(([, name, value]) => `${name}=${value}`)
const original = (name: string): string => readFileSync(path.join(BRAND_DIR, `${name}.svg`), 'utf8')

describe('the brand: Cookrew, from the files in registry/assets/brand', () => {
  it('draws each mark with the original files’ geometry, path for path, in their proportions', () => {
    const marks: [string, string][] = [
      ['logo', BRAND_LOGO_SVG],
      ['horizontal', BRAND_HORIZONTAL_SVG],
      ['symbol', BRAND_SYMBOL_SVG],
      ['icon', FAVICON_SVG]
    ]
    for (const [name, mark] of marks) {
      const source = original(name)
      // The outer <svg>'s own width/height are the file's pixel size; the drawing is what is inside it.
      const inner = (svg: string): string => svg.replace(/^<svg[^>]*>/, '')
      expect(geometry(inner(mark)), name).toEqual(geometry(inner(source)))
      expect(mark, name).toContain(`viewBox="${/viewBox="([^"]+)"/.exec(source)?.[1]}"`)
    }
  })

  it('keeps the brand colours, and the brand’s name, exactly', () => {
    expect(BRAND_NAME).toBe('Cookrew')
    for (const mark of [BRAND_LOGO_SVG, BRAND_HORIZONTAL_SVG, BRAND_SYMBOL_SVG, FAVICON_SVG]) {
      expect(mark).toContain('fill="#786EF5"')
      expect(mark).toContain('fill="#FF8564"')
      expect(mark).toContain(`aria-label="${BRAND_NAME}"`)
      expect(mark).not.toContain(' id="')
      expect(mark).not.toMatch(/<image|base64|font-family/)
    }
    expect(BRAND_LOGO_SVG).toContain('fill="#322E5B"')
    expect(BRAND_COLORS).toMatchObject({ paper: '#FFF9F1', ink: '#322E5B', agent: '#786EF5', artifact: '#FF8564' })
  })

  it('the favicon stands alone: the square icon on its paper tile', () => {
    expect(FAVICON_SVG.startsWith('<svg xmlns="http://www.w3.org/2000/svg"')).toBe(true)
    expect(FAVICON_SVG).toContain('<rect width="512" height="512" rx="114" fill="#FFF9F1"/>')
  })

  it('the header mark is the horizontal logo, the symbol alone when narrow, named by its link', () => {
    expect(BRAND_MARK_HTML).toContain('class="gp-horizontal"')
    expect(BRAND_MARK_HTML).toContain('class="gp-symbol"')
    expect(BRAND_MARK_HTML).not.toContain('aria-label')
    expect(BRAND_MARK_USE).not.toContain('aria-label')
    const home = homeBody()
    expect(home).toContain(`<a class="mark" href="/" aria-label="${BRAND_NAME} home">${BRAND_MARK_HTML}</a>`)
    expect(accountBody()).toContain(`<a class="mark" href="https://cookrew.dev/" aria-label="${BRAND_NAME} home">${BRAND_MARK_HTML}</a>`)
    expect(authBody()).toContain(`<a class="mark" href="https://cookrew.dev/" aria-label="${BRAND_NAME} home">${BRAND_MARK_USE}</a>`)
    // the wordmark's ink follows the page: the brand's by day, paper by night
    expect(home).toContain('--gp-word:#322E5B')
    expect(home).toContain('--gp-word:#FFF9F1')
    expect(home).not.toContain('mark-coo')
  })

  it('the home page still carries the film and no script; neither page draws the old ink lockup', () => {
    const home = homeBody()
    expect(home).toContain('class="tf-film"')
    expect(home).not.toMatch(/<script(?![^>]*application\/ld\+json)/)
    for (const body of [home, accountBody()]) expect(body).not.toContain('cr-ink-lockup')
  })

  it('the welcome screen wears the full logo, drawn once in the page’s sprite and placed as the file places it', () => {
    const auth = authBody()
    expect(auth).toContain(`<aside class="intro">${BRAND_LOGO_USE}`)
    expect(auth.split(BRAND_SPRITE).length).toBe(2)
    for (const id of auth.matchAll(/<use href="#([^"]+)"/g)) expect(BRAND_SPRITE).toContain(`id="${id[1]}"`)
    // the sprite's parts, at the logo's transforms, are logo.svg again
    const expanded = BRAND_LOGO_USE.replace(/<use href="#gp-(s|w)" transform="([^"]+)"\/>/g, (_, id: string, t: string) =>
      `<g transform="${t}">${new RegExp(`<g id="gp-${id}">(.*?)</g>(?=<g id="gp-w">|</defs>)`).exec(BRAND_SPRITE)?.[1] ?? ''}</g>`
    )
    expect(geometry(expanded.replace(/^<svg[^>]*>/, ''))).toEqual(geometry(original('logo').replace(/^<svg[^>]*>/, '')))
  })

  it('shares and installs as Cookrew, with pictures that are in the repository', () => {
    const home = homeBody()
    expect(home).toContain(`<meta property="og:site_name" content="${BRAND_NAME}">`)
    expect(home).toContain(`<meta property="og:image" content="${SITE_FRAMES}${BRAND_SHARE_IMAGE}">`)
    const manifest = JSON.parse(webManifest(SITE_FRAMES)) as { name: string; short_name: string; theme_color: string; icons: { src: string }[] }
    expect(manifest.name).toBe(BRAND_NAME)
    expect(manifest.short_name).toBe('Cookrew')
    expect(manifest.theme_color).toBe('#FFF9F1')
    expect(manifest.icons.map((i) => i.src)).toEqual(['/favicon.svg', `${SITE_FRAMES}${BRAND_ICON_PNG}`])
    for (const file of [BRAND_SHARE_IMAGE, BRAND_ICON_PNG]) expect(existsSync(path.join(ROOT, 'registry', 'assets', 'site', file)), file).toBe(true)
  })
})
