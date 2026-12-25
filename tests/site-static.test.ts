import { describe, expect, it } from 'vitest'
import { buildStaticSite, type StaticSiteInput } from '../registry/src/site-static'
import { FEATURES } from '../registry/src/site-content'
import { featurePage } from '../registry/src/site-features'
import type { Commit } from '../registry/src/github-commits'
import type { Release } from '../registry/src/releases'

/**
 * cookrew.dev IS A STATIC SITE (0.6.0). It is built into files once, from the
 * release tag, and served by a static host: no server of ours renders a page,
 * no page runs a script, nothing sets or reads a cookie. Whatever used to
 * live there and needs an account lives elsewhere now: machines in the
 * console, the account on the auth host; the web marketplace and the pages
 * for a person or a team are gone, and an old link to one is told where the
 * thing is now.
 */

const RELEASE: Release = {
  version: '0.6.0',
  tag: 'v0.6.0',
  publishedAt: '2026-11-12T10:00:00Z',
  url: 'https://github.com/cookrew/cookrew-app/releases/tag/v0.6.0',
  assets: [
    { name: 'Cookrew-0.6.0-arm64.dmg', url: 'https://github.com/cookrew/cookrew-app/releases/download/v0.6.0/Cookrew-0.6.0-arm64.dmg', bytes: 1 },
    { name: 'Cookrew-Setup-0.6.0.exe', url: 'https://github.com/cookrew/cookrew-app/releases/download/v0.6.0/Cookrew-Setup-0.6.0.exe', bytes: 1 }
  ]
}

const input = (over: Partial<StaticSiteInput> = {}): StaticSiteInput => ({
  release: RELEASE,
  commits: null,
  console: 'https://console.cookrew.dev',
  auth: 'https://auth.cookrew.dev',
  fonts: { 'nunito.woff2': new Uint8Array([1, 2, 3]), 'jetbrains-mono.woff2': new Uint8Array([4]) },
  ...over
})

const text = (files: ReadonlyMap<string, string | Uint8Array>, path: string): string => {
  const file = files.get(path)
  if (typeof file !== 'string') throw new Error(`no text file at ${path}; have ${[...files.keys()].join(', ')}`)
  return file
}
const pages = (files: ReadonlyMap<string, string | Uint8Array>): [string, string][] =>
  [...files].filter((entry): entry is [string, string] => entry[0].endsWith('.html') && typeof entry[1] === 'string')

describe('the files', () => {
  const files = buildStaticSite(input())

  it('are the home page, a page per feature, the crawl files, the fonts and the host’s two rule files', () => {
    const names = [...files.keys()]
    expect(names).toEqual(expect.arrayContaining(['index.html', '404.html', 'robots.txt', 'sitemap.xml', 'llms.txt', 'favicon.svg', 'site.webmanifest', '_redirects', '_headers', 'assets/nunito.woff2', 'assets/jetbrains-mono.woff2']))
    // A FLAT FILE PER PAGE (`features/canvas.html`, never `features/canvas/index.html`): the
    // host serves a flat file at the address without a slash, which is the address the
    // page calls canonical, and sends a directory's index to the address WITH one.
    for (const feature of FEATURES) expect(names, feature.slug).toContain(`features/${feature.slug}.html`)
    // The Chinese pages (site-lang.ts): the front page is the one directory index, /zh/, its canonical address.
    expect(names).toContain('zh/index.html')
    for (const feature of FEATURES) expect(names, `zh ${feature.slug}`).toContain(`zh/features/${feature.slug}.html`)
    expect(names.filter((name) => name.endsWith('/index.html'))).toEqual(['zh/index.html'])
  })

  it('link nowhere on this site that is neither a file of it nor a rule of it', () => {
    const rules = text(files, '_redirects')
      .split('\n')
      .filter((line) => line.startsWith('/'))
      .map((line) => line.split(' ')[0])
    const served = (path: string): boolean => path === '/' || (path.endsWith('/') && files.has(`${path.slice(1)}index.html`)) || files.has(`${path.slice(1)}.html`) || files.has(path.slice(1)) || rules.includes(path)
    for (const [path, html] of pages(files)) {
      for (const [, link] of html.matchAll(/\s(?:href|src|poster)="(\/[^"#?]*)[^"]*"/g)) expect(served(link), `${path} links ${link}`).toBe(true)
    }
  })

  it('point at no section that is not on the page, with a commit list and without one', () => {
    const commits: Commit[] = [{ sha: 'abc1234', title: 'feat: a thing', date: '2026-11-10', url: 'https://github.com/cookrew/cookrew-app/commit/abc1234' }]
    for (const built of [files, buildStaticSite(input({ commits }))]) {
      const home = text(built, 'index.html')
      for (const [, id] of home.matchAll(/\shref="#([^"]+)"/g)) expect(home, `#${id}`).toContain(`id="${id}"`)
      for (const [path, html] of pages(built)) {
        for (const [, id] of html.matchAll(/\shref="\/#([^"]+)"/g)) expect(home, `${path} links /#${id}`).toContain(`id="${id}"`)
      }
    }
    expect(text(buildStaticSite(input({ commits })), 'index.html')).not.toContain('id="built"')
  })

  it('leave no static mode behind once the build is over, also when it stops halfway', () => {
    expect(() => buildStaticSite(input({ fonts: {} }))).toThrow()
    buildStaticSite(input())
    // Outside a build there is no site to draw a page for (the registry serves none), so the shell refuses.
    expect(() => featurePage('marketplace')).toThrow(/outside both modes/)
  })

  it('carry the fonts their pages name and no other; a named font that was not handed in stops the build', () => {
    const more = buildStaticSite(input({ fonts: { ...input().fonts, 'unused.woff2': new Uint8Array([9]) } }))
    expect(more.has('assets/unused.woff2')).toBe(false)
    expect(more.get('assets/nunito.woff2')).toEqual(new Uint8Array([1, 2, 3]))
    expect(() => buildStaticSite(input({ fonts: { 'nunito.woff2': new Uint8Array([1]) } }))).toThrow(/jetbrains-mono\.woff2/)
  })

  it('hold no page that runs a script, posts a form or frames anything, but the apps under /app and the frame a table’s page runs in', () => {
    // play/table-frame.html is that frame: it runs under a policy of its own that gives it nothing to reach (below).
    for (const [path, html] of pages(files).filter(([p]) => !p.startsWith('app/') && p !== 'play/table-frame.html')) {
      expect(html, path).not.toMatch(/<script\b(?![^>]*type="application\/ld\+json")/i)
      expect(html, path).not.toMatch(/<form\b|<iframe\b|\son[a-z]+=/i)
    }
  })

  it('point at the console for your machines and nowhere at a marketplace, a sign-in or a person’s page of this site', () => {
    const home = text(files, 'index.html')
    expect(home).toContain('href="https://console.cookrew.dev/"')
    expect(home).toContain('Open console')
    for (const [path, html] of pages(files)) {
      expect(html, path).not.toMatch(/href="(?:https:\/\/cookrew\.dev)?\/market[^"]*"/)
      expect(html, path).not.toMatch(/href="(?:https:\/\/cookrew\.dev)?\/me(?:[\/#?][^"]*)?"/)
      // No page of the site signs anybody in. An app under /app may ask to (shared/app-access.ts), and what its
      // button does is send the browser to the auth host: checked with the app, below.
      if (!path.startsWith('app/')) expect(html, path).not.toMatch(/>\s*(Sign in|Create account)\s*</)
    }
  })

  it('offer the build of the release they were made from', () => {
    const home = text(files, 'index.html')
    expect(home).toContain('Cookrew-0.6.0-arm64.dmg')
    expect(home).toContain('v0.6.0')
  })

  it('are built without a release too: the button points at the list of releases', () => {
    const bare = text(buildStaticSite(input({ release: null })), 'index.html')
    expect(bare).toMatch(/<a class="btn primary lg" href="https:\/\/github\.com\/cookrew\/cookrew-app\/releases\/latest">[^<]*(<svg.*?<\/svg>)?\s*Download for Mac/s)
  })

  it('send /download to the place on the front page where both builds are offered', () => {
    // A static host cannot read which machine is asking, so the address that used to
    // pick a build picks nothing: it lands where the reader picks.
    for (const built of [files, buildStaticSite(input({ release: null }))]) {
      expect(text(built, '_redirects')).toContain('/download /#download 302')
      expect(text(built, 'index.html')).toContain('id="download"')
    }
    expect(text(files, 'features/canvas.html')).toMatch(/href="\/#download">Get Cookrew/)
  })

  it('believe no address of a release unless it is one address under this project’s releases on github.com', () => {
    const elsewhere = (url: string): Release => ({ ...RELEASE, assets: [{ name: 'Cookrew-0.6.0-arm64.dmg', url, bytes: 1 }] })
    for (const url of [
      'https://evil.example/Cookrew.dmg',
      'https://github.com/someone-else/fork/releases/download/v0.6.0/Cookrew.dmg',
      'https://github.com/cookrew/cookrew-app/releases/download/v0.6.0/Cookrew.dmg\n/* https://evil.example/ 302',
      'https://github.com/cookrew/cookrew-app/releases/download/v0.6.0/Cookrew 0.6.0.dmg https://evil.example/'
    ]) {
      const built = buildStaticSite(input({ release: elsewhere(url) }))
      for (const [path, body] of built) {
        if (typeof body !== 'string') continue
        expect(body, `${path} · ${url}`).not.toContain('evil.example')
        expect(body, `${path} · ${url}`).not.toContain('someone-else')
      }
      // The Mac build was not believed, so the button falls back to the release's own page.
      expect(text(built, 'index.html')).toContain(`href="${RELEASE.url}"`)
    }
  })

  it('list no commits on the front page: the site shows what Cookrew does, not its progress (owner 2026-11-18)', () => {
    const commits: Commit[] = [
      { sha: 'abc1234', title: 'feat: a thing', date: '2026-11-10', url: 'https://evil.example/commit/abc1234' },
      { sha: 'def5678', title: 'fix: another', date: '2026-11-09', url: 'https://github.com/cookrew/cookrew-app/commit/def5678' }
    ]
    const home = text(buildStaticSite(input({ commits })), 'index.html')
    expect(home).not.toContain('evil.example')
    expect(home).not.toContain('feat: a thing')
    expect(home).not.toContain('/commit/def5678')
  })
})

describe('what moved, and where an old link goes', () => {
  const files = buildStaticSite(input())
  const redirects = text(files, '_redirects').split('\n').filter((line) => line !== '' && !line.startsWith('#'))

  it('the account’s machines are the console; the account itself is the auth host', () => {
    expect(redirects).toContain('/me https://console.cookrew.dev/ 302')
    expect(redirects).toContain('/me/account https://auth.cookrew.dev/account 302')
    expect(redirects).toContain('/me/* https://auth.cookrew.dev/account 302')
  })

  it('the old section addresses still land on their sections, and /download on the build', () => {
    expect(redirects).toContain('/features /#flow 301')
    expect(redirects).toContain('/start /#start 301')
    expect(redirects).toContain('/download /#download 302')
  })

  it('names only this site, the console and the auth host, each as a whole origin', () => {
    for (const line of redirects) {
      const [from, to, status] = line.split(' ')
      expect(from.startsWith('/'), line).toBe(true)
      expect(['301', '302']).toContain(status)
      if (!to.startsWith('/')) expect(['https://console.cookrew.dev', 'https://auth.cookrew.dev'], line).toContain(new URL(to).origin)
    }
  })

  it('a link to the marketplace, a person or a team that is no longer a page says where the thing is now', () => {
    expect(redirects).toContain('/market /open 302')
    const open = text(files, 'open.html')
    expect(open).toContain('opens in Cookrew')
    expect(open).toContain('Download')
    expect(open).toContain('noindex')
    // A shared link to a person or a team (`/@you/team`) is no file of the site: the host
    // answers it with 404.html, which says the same thing and admits it may be a wrong address.
    const missing = text(files, '404.html')
    expect(missing).toContain('opens in Cookrew')
    expect(missing).toContain('Import a team')
    expect(missing).toContain('noindex')
  })

  it('a join link lands on a page that says the code is typed into the app', () => {
    // The page that spent a join code in the browser ran a script and made an account
    // session; this site does neither. The code works where it always worked: in the app.
    const join = text(files, 'join.html')
    expect(join).toContain('noindex')
    expect(join).toMatch(/type the code/i)
    expect(redirects.some((line) => line.startsWith('/join '))).toBe(false)
  })

  it('refuses to be built for a console or an auth host that is not an https origin', () => {
    expect(() => buildStaticSite(input({ console: 'javascript:alert(1)' }))).toThrow()
    expect(() => buildStaticSite(input({ auth: 'https://auth.cookrew.dev/path' }))).toThrow()
    expect(() => buildStaticSite(input({ console: 'http://console.cookrew.dev' }))).toThrow()
    // A host is letters, digits, dots and hyphens: nothing that could end an attribute or a rule's field.
    expect(() => buildStaticSite(input({ console: 'https://a"b.example' }))).toThrow()
    expect(() => buildStaticSite(input({ auth: 'https://auth.cookrew.dev{x}' }))).toThrow()
  })
})

describe('Note at /app/note', () => {
  const files = buildStaticSite(input())

  it('is the sheet, told where a person signs in for it, with its rules for agents and its three modules', () => {
    const html = text(files, 'app/note.html')
    expect(html).toContain('<body data-doc="note" data-rules="/app/note/agents.txt" data-auth="https://auth.cookrew.dev" data-api="https://api.cookrew.dev">')
    expect(html).toContain("import { applyOp, emptyDoc } from '/note-assets/board.mjs'")
    for (const name of ['board', 'rules', 'local']) expect(text(files, `note-assets/${name}.mjs`).length, name).toBeGreaterThan(100)
    expect(text(files, 'app/note/agents.txt')).toContain('TODO SHEET · note')
    expect(text(files, 'apps.html')).toContain('href="/app/note"')
  })

  it('signs in on the auth host and nowhere else: the page holds no password field and posts no form', () => {
    const html = text(files, 'app/note.html')
    expect(html).toContain('location.assign(`${AUTH}/apps/authorize?app=${APP}&code_challenge=${challenge}&state=${state}`)')
    expect(html).not.toMatch(/type="password"|<form\b/i)
    // The token is this tab's alone: never local storage, which outlives the tab and is shared with every other.
    expect(html).not.toMatch(/localStorage\.setItem\([^)]*(session|token)/i)
  })

  it('runs under its own policy: this site’s scripts and its one inline module by hash, and connections to the sign-in and API hosts alone', async () => {
    const { createHash } = await import('node:crypto')
    const headers = text(files, '_headers')
    const block = headers.slice(headers.indexOf('/app/*'))
    // The site-wide policy is detached first: two policies would both apply, and the site's forbids every script.
    expect(block).toMatch(/^\/app\/\*\n\s+! Content-Security-Policy\n\s+Content-Security-Policy: /)
    const inline = /<script type="module">([\s\S]*?)<\/script>/.exec(text(files, 'app/note.html'))![1]
    expect(block).toContain(`script-src 'self' 'sha256-${createHash('sha256').update(inline).digest('base64')}'`)
    // Signed in, it calls its own resource (apps-edge.ts) and spends its code (apps-auth.ts): those two hosts, and no other.
    expect(block).toContain('connect-src https://api.cookrew.dev https://auth.cookrew.dev;')
    expect(block).not.toMatch(/connect-src[^;]*\*/)
    expect(block).toContain("frame-ancestors 'none'")
    // The block for everything else still runs nothing.
    expect(headers.slice(0, headers.indexOf('/app/*'))).toContain("script-src 'none'")
  })
})

describe('a hosted table at /app/table', () => {
  const files = buildStaticSite(input())

  it('is the shell under the apps’ one policy, its inline module pinned, and frames this site alone', async () => {
    const { createHash } = await import('node:crypto')
    const html = text(files, 'app/table.html')
    expect(html).toContain('<body data-auth="https://auth.cookrew.dev" data-api="https://api.cookrew.dev" data-frame="/play/table-frame">')
    const inline = /<script type="module">([\s\S]*?)<\/script>/.exec(html)![1]
    const headers = text(files, '_headers')
    const block = headers.slice(headers.indexOf('/app/*'), headers.indexOf('/play/table-frame'))
    expect(block).toContain(`'sha256-${createHash('sha256').update(inline).digest('base64')}'`)
    expect(block).toContain("frame-src 'self';")
    expect(block.match(/Content-Security-Policy: /g)).toHaveLength(1)
    // No script of the shell is taken from anywhere but its own pinned module.
    expect(html.match(/<script/g)).toHaveLength(1)
  })

  it('runs the host agent’s page in a frame with no network, no storage and an origin of its own', () => {
    const headers = text(files, '_headers')
    const block = headers.slice(headers.indexOf('/play/table-frame'))
    expect(block).toMatch(/^\/play\/table-frame\n\s+! Content-Security-Policy\n\s+Content-Security-Policy: sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline';/)
    expect(block).not.toContain('allow-same-origin')
    expect(block).not.toContain('connect-src')
    expect(text(files, 'play/table-frame.html')).toContain("event.source !== parent")
  })
})

describe('the apps page', () => {
  const files = buildStaticSite(input())

  it('lists every app the Note host serves, in both languages, with the command an agent uses', async () => {
    const { APPS } = await import('../note-site/apps.mjs')
    for (const path of ['apps.html', 'zh/apps.html']) {
      const html = text(files, path)
      for (const app of APPS) {
        expect(html, `${path} ${app.id}`).toContain(`id="app-${app.id}"`)
        expect(html, `${path} ${app.id}`).toContain(`cookrew browser fill &quot;${app.card}&quot;`)
      }
    }
    const { PRESETS } = await import('../note-site/play/presets.mjs')
    for (const game of PRESETS) for (const path of ['apps.html', 'zh/apps.html']) {
      expect(text(files, path)).toContain(`id="play-${game.id}"`)
      expect(text(files, path)).toContain(game.prompt)
    }
    expect(text(files, 'zh/apps.html')).toContain('href="https://cookrew.dev/play/agents.txt"')
    expect(text(files, 'apps.html')).toContain('<link rel="canonical" href="https://cookrew.dev/apps">')
    expect(text(files, 'zh/apps.html')).toContain('<link rel="canonical" href="https://cookrew.dev/zh/apps">')
    expect(text(files, 'index.html')).toContain('href="/apps"')
    expect(text(files, 'zh/index.html')).toContain('href="/zh/apps"')
    expect(text(files, 'sitemap.xml')).toContain('<loc>https://cookrew.dev/apps</loc>')
  })
})

describe('what a crawler and the host are told', () => {
  const files = buildStaticSite(input())

  it('the sitemap and llms.txt list the pages that exist, and no marketplace', () => {
    const sitemap = text(files, 'sitemap.xml')
    expect(sitemap).toContain('<loc>https://cookrew.dev/</loc>')
    expect(sitemap).toContain(`/features/${FEATURES[0].slug}`)
    expect(sitemap).not.toMatch(/cookrew\.dev\/market</)
    expect(text(files, 'llms.txt')).not.toMatch(/cookrew\.dev\/market/)
  })

  it('every page is served under a policy that lets nothing run, and the files are cached by what they are', () => {
    const headers = text(files, '_headers')
    expect(headers).toMatch(/^\/\*\n/m)
    expect(headers).toContain("script-src 'none'")
    expect(headers).toContain("frame-ancestors 'none'")
    expect(headers).toContain('X-Content-Type-Options: nosniff')
    expect(headers).toContain('Referrer-Policy: no-referrer')
    // Fonts are named with their version: kept for a year.
    expect(headers).toMatch(/\/assets\/\*\n\s+Cache-Control: public, max-age=31536000, immutable/)
    // ONE Cache-Control in the whole file. The host joins a header two matching blocks set
    // with a comma, so a rule for every page would be glued onto the fonts' rule. Pages keep
    // the host's own default, which is to ask again every time.
    expect(headers.match(/^\s+Cache-Control:/gm)).toHaveLength(1)
    for (const line of headers.split('\n')) expect(line.length, line).toBeLessThan(2000)
  })

  it('the pages name no cookie and no storage: there is nobody to remember', () => {
    // Note at /app/note keeps its sheet in the reader's browser on purpose; nothing else remembers anything.
    for (const [path, html] of pages(files).filter(([p]) => !p.startsWith('app/'))) expect(html, path).not.toMatch(/document\.cookie|localStorage|sessionStorage/)
  })
})

describe('what the site says a served team can reach', () => {
  it('does not say "nothing": it can place text on the clipboard (an accepted risk), and cannot read it', () => {
    const marketplace = text(buildStaticSite(input()), 'features/marketplace.html')
    expect(marketplace).toContain('What can a served team access on my computer?')
    expect(marketplace).not.toMatch(/access on my computer\?<\/summary><p>Nothing\./)
    expect(marketplace).toMatch(/can place text there; it cannot read your clipboard/)
  })
})
