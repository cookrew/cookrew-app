/**
 * cookrew.dev, AS FILES (0.6.0).
 *
 * The public site is static: built once from the release tag, uploaded to a
 * static host, and served by no process of ours. This is the build. It renders
 * the pages the registry used to render on request (the front page, a page per
 * feature, the legal pages when they are published), writes the crawl files,
 * and writes the two files a static host reads for its own behaviour:
 *
 *   _redirects   what moved (the account's machines to the console, the
 *                account to the auth host) and what an old link becomes
 *   _headers     the policy every page is served under (no script, no frame),
 *                and how long the fonts may be kept
 *
 * THE HOST'S RULES THIS IS WRITTEN TO (Cloudflare Pages; read 2026-11-11):
 *   - a flat file `a/b.html` is served at `/a/b`; a directory's `index.html`
 *     is served at the address WITH a slash. The pages call the slashless
 *     address canonical, so every page is a flat file.
 *   - a top-level `404.html` answers every address that is no file and no rule
 *   - a rule in `_redirects` is followed even when a file has that address
 *   - a header two matching `_headers` blocks both set is JOINED with a comma,
 *     so no header is set in two blocks that can match one address
 *
 * WHAT IS NOT HERE, because a static site cannot be it: anything that knows
 * who is reading. No sign-in, no account page, no marketplace, no page for a
 * person or a team. A link to one of those lands on a page that says where the
 * thing is now ("opens in Cookrew").
 *
 * WHAT IS A SNAPSHOT: the release the download buttons name and the commits
 * under "what landed" are read once, when the site is built.
 *
 * Pure: everything it needs is handed in, and it answers a map of path to
 * content. scripts/site-build.mjs reads the release and writes the files.
 */
import { createHash } from 'node:crypto'
import { ASSETS } from './assets-bundle'
import { emptyDoc } from '../../note-site/board.mjs'
import { agentRules } from '../../note-site/rules.mjs'
import { FEATURES, GITHUB_REPO, llmsText } from './site-content'
import { withLang } from './site-lang'
import { featurePage } from './site-features'
import { appsPage } from './site-apps'
import { installPage } from './site-install'
import { installScript } from './site-install-script'
import { staticHomePage } from './site-home'
import { privacyPage, termsPage } from './site-legal'
import { LEGAL_PUBLISHED } from './site-legal-entity'
import { FAVICON_SVG, robotsTxt, sitemapXml, webManifest } from './site-seo'
import { esc, icon, page, SITE_FRAMES, withStaticSite, type Page } from './site-shell'
import { RELEASES_PAGE, type Release } from './releases'
import { COMMITS_PAGE, type Commit } from './github-commits'

export interface StaticSiteInput {
  readonly release: Release | null
  readonly commits: readonly Commit[] | null
  /** The console's origin, e.g. https://console.cookrew.dev. */
  readonly console: string
  /** The auth host's origin, e.g. https://auth.cookrew.dev. */
  readonly auth: string
  /** The API host's origin, where a signed-in app's resource is (apps-edge.ts). Default: https://api.cookrew.dev. */
  readonly api?: string
  /** The font files the pages name, by file name (registry/assets/fonts). */
  readonly fonts: Readonly<Record<string, Uint8Array>>
}

/** A bare https origin, or the build stops: these go into links and redirect rules. */
function origin(name: string, raw: string): string {
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    throw new Error(`${name} is not an origin: ${JSON.stringify(raw)}`)
  }
  // The host is spelled out as well: a URL parser lets a quote or a brace stand in one.
  if (url.protocol !== 'https:' || url.origin !== raw.replace(/\/$/, '') || url.username !== '' || url.password !== '' || !/^[a-z0-9.-]+(:\d+)?$/.test(url.host)) {
    throw new Error(`${name} must be a bare https origin: ${JSON.stringify(raw)}`)
  }
  return url.origin
}

/**
 * THE FONTS, FROM THE SAME BYTES THAT NAME THEIR VERSION. A page asks for
 * `/assets/nunito.woff2?v=<version>` and the host keeps that answer for a year;
 * the version is computed over the registry's bundled assets (assets-bundle.ts),
 * so the font files are taken from that bundle and from nowhere else. Read from
 * the disk beside it, a changed font could go out under an unchanged version.
 */
export function siteFonts(): Record<string, Uint8Array> {
  return Object.fromEntries(
    Object.entries(ASSETS)
      .filter(([name, asset]) => name.endsWith('.woff2') && asset.encoding === 'base64')
      .map(([name, asset]) => [name, new Uint8Array(Buffer.from(asset.body, 'base64'))])
  )
}

/** The first line of `_headers`: how a later build knows a directory as one it made. */
export const STATIC_SITE_MARK = '# cookrew.dev, built by registry/src/site-static.ts.'

/**
 * WHAT GITHUB SAID, AS FAR AS IT IS BELIEVED. The release's addresses and the
 * commits' come from GitHub's API and end up as links on the front page. An
 * address is kept only when it is exactly one address of this project there
 * (its releases, or one of its commits); an installable without one is
 * dropped, a release's page falls back to the list of releases and a commit's
 * to the list of commits. So an answer that is wrong, or is not GitHub's,
 * cannot point a download button anywhere else.
 */
function ofThisProject(raw: string, under: 'releases' | 'commit'): boolean {
  try {
    return new URL(raw).href === raw && raw.startsWith(`${GITHUB_REPO}/${under}/`)
  } catch {
    return false
  }
}

export function believedRelease(release: Release | null): Release | null {
  if (release === null) return null
  return {
    ...release,
    url: ofThisProject(release.url, 'releases') ? release.url : RELEASES_PAGE,
    assets: release.assets.filter((asset) => ofThisProject(asset.url, 'releases'))
  }
}

const believedCommits = (commits: readonly Commit[] | null): readonly Commit[] | null =>
  commits === null ? null : commits.map((commit) => (ofThisProject(commit.url, 'commit') ? commit : { ...commit, url: COMMITS_PAGE }))

/** The directives that make a page a document: each has to be exactly 'none'. */
const SHUT = ['default-src', 'script-src', 'form-action', 'base-uri', 'frame-ancestors']

function scriptless(policy: string): boolean {
  const directives = new Map(
    policy
      .split(';')
      .map((part) => part.trim().split(/\s+/))
      .map(([name, ...values]) => [name, values.join(' ')])
  )
  return SHUT.every((name) => directives.get(name) === "'none'")
}

/**
 * WHERE THE THING IS NOW. The marketplace, a person's page and a team's page
 * were pages of this site until 0.6.0; a link to one still arrives. They are
 * in the app now, so the page says that, and offers the app.
 */
/** Both builds are offered on the front page; a page that only points at the app points there. */
const getTheApp = (): string =>
  `<p class="row"><a class="btn primary" href="/#download">${icon('download')} Download Cookrew</a><a class="btn" href="/">Home</a><a class="btn" href="${GITHUB_REPO}">Source</a></p>`

function openInCookrewPage(): Page {
  return page(
    { title: 'This opens in Cookrew', kind: 'document', noindex: true },
    `<div class="wrap" style="padding-top:44px"><h1>This opens in Cookrew</h1>
<p class="lede">Teams, the marketplace and the people who serve them are in the app now, not on this site. Paste a team’s address into Cookrew → Import a team, and it opens there.</p>
${getTheApp()}</div>`
  )
}

/**
 * WHAT THE HOST ANSWERS FOR AN ADDRESS THAT IS NO FILE OF THE SITE. Most of
 * those are links shared before 0.6.0, to a person (`/@you`) or a team
 * (`/@you/team`); the rest are mistakes. The page cannot tell which, so it
 * says both.
 */
function missingPage(): Page {
  return page(
    { title: 'Not a page of this site — Cookrew', kind: 'document', noindex: true },
    `<div class="wrap" style="padding-top:44px"><h1>Nothing is at this address</h1>
<p class="lede">If this was a link to a team or to the person who serves it, it opens in Cookrew now: paste it into Cookrew → Import a team. Otherwise the address is mistyped, or the page is gone.</p>
${getTheApp()}</div>`
  )
}

/**
 * A JOIN LINK (`/join#CODE`). Until 0.6.0 this page ran a script that spent
 * the code in the browser. A static page runs nothing and never sees the
 * fragment, so it says where the code works: typed into the app.
 */
function joinPage(): Page {
  return page(
    { title: 'Join an account — Cookrew', kind: 'document', noindex: true },
    `<div class="wrap" style="padding-top:44px"><h1>A join code is typed into Cookrew</h1>
<p class="lede">Open Cookrew on the machine that is joining and type the code shown on the device that made it. It works once, for ten minutes. This page cannot read the code and does nothing with it.</p>
${getTheApp()}</div>`
  )
}

/**
 * NOTE ON THE SITE (owner 2026-12-07 「直接在cookrew.dev/app/note发布」). The one
 * place on cookrew.dev where a script runs: the TODO sheet (coboard). Signed out
 * it is the sheet in its browser-only mode, kept in the reader's own browser
 * (local storage), never sent anywhere. SIGNED IN (owner 2026-12-25, the rule of
 * every app here: shared/app-access.ts) it shows every agent's tasks on all the
 * person's computers and hands tasks to them: the person signs in on the auth
 * host, and the page then calls its own resource on the API host.
 * Its policy is its own, under /app/*: scripts from this site plus the page's
 * one inline module, pinned by its hash; connections to those two hosts of ours
 * and to no other address at all.
 */
export const NOTE_APP_PATH = '/app/note'
export function noteApp(hosts: { auth: string; api: string }): { page: string; policy: string; rules: string; modules: Record<string, string> } {
  const page = ASSETS['note-page.html'].body.replace('<body>', `<body data-doc="note" data-rules="${NOTE_APP_PATH}/agents.txt" data-auth="${hosts.auth}" data-api="${hosts.api}">`)
  const inline = /<script type="module">([\s\S]*?)<\/script>/.exec(page)?.[1]
  if (inline === undefined) throw new Error('the Note page has no inline module to pin')
  const hash = createHash('sha256').update(inline, 'utf8').digest('base64')
  return {
    page,
    policy: `default-src 'none'; script-src 'self' 'sha256-${hash}'; style-src 'unsafe-inline'; img-src data:; connect-src ${hosts.api} ${hosts.auth}; form-action 'none'; base-uri 'none'; frame-ancestors 'none'`,
    rules: agentRules({ doc: 'note', url: `https://cookrew.dev${NOTE_APP_PATH}`, api: null, card: 'TODO', state: emptyDoc() as unknown as Record<string, unknown> }),
    modules: { board: ASSETS['note-board.mjs'].body, rules: ASSETS['note-rules.mjs'].body, local: ASSETS['note-local.mjs'].body }
  }
}

/**
 * A TABLE AN AGENT HOSTS, ON THE SITE (owner 2026-12-25 「游戏可以发布到cookrew.dev/app 数据由主持人agent
 * 所在电脑、沙箱管理」). /app/table is the shell: it signs the person in as every app here does
 * and reaches the computer the table lives on through the API host; its one inline module is
 * pinned by its hash. /play/table-frame is where the host agent's own page runs: its policy gives
 * it no storage and an origin of its own, and refuses every request a page makes by fetch, image,
 * form or socket, so the page of an agent cannot reach the person's sign-in. What a policy cannot
 * refuse is a connection hint (`<link rel=preconnect>`: an address is learnt, nothing is sent) and
 * WebRTC, whose constructors the frame takes away itself (note-site/table-frame.html).
 */
export const TABLE_APP_PATH = '/app/table'
export const TABLE_FRAME_PATH = '/play/table-frame'
export const TABLE_FRAME_POLICY = "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; media-src data:; font-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'self'"
export function tableApp(hosts: { auth: string; api: string }): { page: string; script: string; frame: string } {
  const page = ASSETS['table-page.html'].body.replace('<body>', `<body data-auth="${hosts.auth}" data-api="${hosts.api}" data-frame="${TABLE_FRAME_PATH}">`)
  const inline = /<script type="module">([\s\S]*?)<\/script>/.exec(page)?.[1]
  if (inline === undefined) throw new Error('the table page has no inline module to pin')
  const hash = createHash('sha256').update(inline, 'utf8').digest('base64')
  return {
    page,
    script: `'sha256-${hash}'`,
    frame: ASSETS['table-frame.html'].body
  }
}

/**
 * ONE POLICY FOR EVERY APP UNDER /app: Note's, with the table's inline module pinned beside Note's
 * own and this site's frames allowed (the table's, above). One block of `_headers`, as it always
 * was: a second block matching the same page would be joined to the first, not replace it.
 */
export function appsPolicy(notePolicy: string, tableScript: string): string {
  const withScript = notePolicy.replace(/(script-src 'self' 'sha256-[A-Za-z0-9+/=]+')/, `$1 ${tableScript}`)
  if (withScript === notePolicy) throw new Error('the Note policy has no script-src to extend')
  return withScript.replace("; form-action 'none'", "; frame-src 'self'; form-action 'none'")
}

/** A flat file per page: the host serves `features/canvas.html` at `/features/canvas`. */
const htmlAt = (path: string): string => (path === '/' ? 'index.html' : `${path.replace(/^\//, '')}.html`)

/** The files under /assets/ that a page names. */
const ASSET_NAMED = /["'(]\/assets\/([A-Za-z0-9._-]+)/g

export function buildStaticSite(input: StaticSiteInput): Map<string, string | Uint8Array> {
  const console = origin('the console', input.console)
  const auth = origin('the auth host', input.auth)
  const api = origin('the API host', input.api ?? 'https://api.cookrew.dev')
  const release = believedRelease(input.release)
  const files = new Map<string, string | Uint8Array>()
  const policies = new Set<string>()

  withStaticSite({ console, auth }, () => {
    const put = (path: string, rendered: Page): void => {
      files.set(path, rendered.body)
      policies.add(rendered.headers['content-security-policy'] ?? '')
    }
    // The front page and the feature pages in English at /, and in Chinese at /zh/ (site-lang.ts).
    for (const lang of ['en', 'zh'] as const) {
      const at = (path: string): string => (lang === 'en' ? htmlAt(path) : path === '/' ? 'zh/index.html' : `zh/${htmlAt(path)}`)
      withLang(lang, () => {
        put(at('/'), staticHomePage({ release, commits: believedCommits(input.commits), console }))
        put(at('/apps'), appsPage())
        put(at('/install'), installPage(release))
        for (const feature of FEATURES) {
          const rendered = featurePage(feature.slug)
          if (rendered) put(at(`/features/${feature.slug}`), rendered)
        }
      })
    }
    if (LEGAL_PUBLISHED) {
      put(htmlAt('/privacy'), privacyPage())
      put(htmlAt('/terms'), termsPage())
    }
    put(htmlAt('/open'), openInCookrewPage())
    put(htmlAt('/join'), joinPage())
    put('404.html', missingPage())
  })

  // ONE POLICY, because the host is told one for every address. A page that
  // came out under another would be served under a policy it was not drawn for.
  const [policy] = policies
  if (policies.size !== 1 || !policy || !scriptless(policy)) {
    throw new Error(`the pages do not share one scriptless policy: ${[...policies].join(' | ')}`)
  }

  // THE FONTS THE PAGES NAME, and no other file: a name without a file would be
  // a page in the fallback face on every visit, and nobody would be told.
  const named = new Set<string>()
  for (const body of files.values()) {
    if (typeof body === 'string') for (const [, name] of body.matchAll(ASSET_NAMED)) named.add(name)
  }
  for (const name of named) {
    const bytes = input.fonts[name]
    if (!bytes) throw new Error(`a page names /assets/${name}, and no such file was handed to the build`)
    files.set(`assets/${name}`, bytes)
  }

  // Note at /app/note: its page, its rules for agents, and the three modules it imports from /note-assets/.
  const note = noteApp({ auth, api })
  files.set('app/note.html', note.page)
  files.set('app/note/agents.txt', note.rules)
  for (const [name, body] of Object.entries(note.modules)) files.set(`note-assets/${name}.mjs`, body)
  // A hosted table at /app/table, and the frame its host's page runs in.
  const table = tableApp({ auth, api })
  files.set('app/table.html', table.page)
  files.set(`${TABLE_FRAME_PATH.slice(1)}.html`, table.frame)

  // curl -fsSL https://cookrew.dev/install.sh | sh (site-install.ts)
  files.set('install.sh', installScript(GITHUB_REPO.replace(/^https:\/\/github\.com\//, '')))
  files.set('robots.txt', robotsTxt())
  files.set('sitemap.xml', sitemapXml())
  files.set('llms.txt', llmsText())
  files.set('favicon.svg', FAVICON_SVG)
  files.set('site.webmanifest', webManifest(SITE_FRAMES))
  files.set(
    '_redirects',
    [
      '# What moved in 0.6.0, and what an old link becomes. Written by registry/src/site-static.ts.',
      `/me ${console}/ 302`,
      `/me/account ${auth}/account 302`,
      `/me/* ${auth}/account 302`,
      '/features /#flow 301',
      '/start /#start 301',
      // A static host cannot read which machine is asking, so the address that used to pick
      // a build lands where the reader picks: both are offered there.
      '/download /#download 302',
      '/favicon.ico /favicon.svg 302',
      '/market /open 302',
      ''
    ].join('\n')
  )
  files.set(
    '_headers',
    [
      STATIC_SITE_MARK,
      '# The policy every page is served under, and how long the fonts are kept.',
      '# Cache-Control is set in ONE block: the host joins a header two matching blocks set, and its own default for a page is to ask again every time.',
      '/*',
      `  Content-Security-Policy: ${policy}`,
      '  X-Content-Type-Options: nosniff',
      '  Referrer-Policy: no-referrer',
      '',
      '/assets/*',
      '  Cache-Control: public, max-age=31536000, immutable',
      '',
      '# Read in a browser as text, and fetched fresh: it names no version, but its rules change with the site.',
      '/install.sh',
      '  Content-Type: text/plain; charset=utf-8',
      '',
      '# The apps under /app run their own page script, and only that: the site-wide policy is detached and replaced, and replaced.',
      '/app/*',
      '  ! Content-Security-Policy',
      `  Content-Security-Policy: ${appsPolicy(note.policy, table.script)}`,
      '',
      '# Where the page of a table\'s host agent runs, outside /app so that block never meets this one: no storage, an origin of its own, no request by fetch, image, form or socket.',
      TABLE_FRAME_PATH,
      '  ! Content-Security-Policy',
      `  Content-Security-Policy: ${TABLE_FRAME_POLICY}`,
      ''
    ].join('\n')
  )
  return files
}
