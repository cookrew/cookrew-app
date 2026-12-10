import { EventEmitter } from 'node:events'
import http from 'node:http'
import type net from 'node:net'
import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { handleMobileApi, markSigninHandoffs, type MobileApiDeps } from '../src/main/mobile-api'
import { cookieGoesTo, pageHost, readCardSignin, siteCookies, siteOf, writeCardSignin, type CardSigninDeps } from '../src/main/card-signin'
import { relayLineHeaders } from '../src/main/seal-proof'
import type { VaultCookie } from '../src/main/card-cookie-shape'

/**
 * A WEB CARD'S REAL PAGE ON THE OWNER'S PHONE (owner 12-08): the phone app gets
 * the card's address and that ONE site's cookies, and gives its sign-in back to
 * the card; the owner's paired devices only, never on the plain relay line.
 */
const c = (name: string, domain: string, extra: Partial<VaultCookie> = {}): VaultCookie => ({ name, value: `${name}-v`, domain, path: '/', httpOnly: true, secure: true, ...extra })

function deps(over: Partial<CardSigninDeps> = {}): CardSigninDeps & { saved: VaultCookie[][] } {
  const saved: VaultCookie[][] = []
  return {
    saved,
    underSigninHandoff: () => false,
    pageOf: (id) => (id === 'gh' ? 'https://github.com/login' : id === 'screen' ? 'screen://main' : null),
    cookiesOf: async () => [c('user_session', 'github.com'), c('_gh_sess', '.github.com'), c('sid', '.aliyun.com'), c('part', '.github.com', { partitionKey: 'https://x.com' })],
    lacking: () => [c('logged_in', '.github.com')],
    save: async (_id, cookies) => { saved.push([...cookies]); return { saved: cookies.length } },
    ...over
  }
}

describe('one site’s sign-in, out and back', () => {
  it('matches a cookie to a host as a browser would', () => {
    expect(cookieGoesTo('github.com', '.github.com')).toBe(true)
    expect(cookieGoesTo('gist.github.com', 'github.com')).toBe(true)
    expect(cookieGoesTo('github.com', 'hub.com')).toBe(false)
    expect(cookieGoesTo('evilgithub.com', 'github.com')).toBe(false)
    expect(pageHost('screen://main')).toBeNull()
    expect(siteCookies('github.com', [c('a', '.github.com'), c('b', '.aliyun.com')]).map((x) => x.name)).toEqual(['a'])
    // A sign-in hops across the site's subdomains: their host-only cookies go too, another site's never.
    expect(siteCookies('signin.aliyun.com', [c('login', 'account.aliyun.com'), c('con', 'console.aliyun.com'), c('all', '.aliyun.com'), c('evil', 'aliyun.com.evil.io'), c('tb', '.taobao.com')]).map((x) => x.name)).toEqual(['login', 'con', 'all'])
    expect(siteOf('www.taobao.com.cn')).toBe('taobao.com.cn')
    expect(siteOf('127.0.0.1')).toBe('127.0.0.1')
  })

  it('gives the phone the card’s site only, with what the jar adds, never partitioned', async () => {
    const read = await readCardSignin(deps(), 'gh')
    expect(read).toMatchObject({ url: 'https://github.com/login' })
    expect('cookies' in read && read.cookies.map((x) => x.name)).toEqual(['user_session', '_gh_sess', 'logged_in'])
    expect(await readCardSignin(deps(), 'screen')).toEqual({ reason: 'not_a_page' })
    expect(await readCardSignin(deps(), 'nope')).toEqual({ reason: 'not_a_card' })
  })

  it('takes back only the card’s site', async () => {
    const d = deps()
    expect(await writeCardSignin(d, 'gh', [c('user_session', 'github.com'), c('sid', '.aliyun.com'), { junk: 1 }])).toEqual({ saved: 1 })
    expect(d.saved).toEqual([[expect.objectContaining({ name: 'user_session' })]])
    expect(await writeCardSignin(d, 'gh', 'nope')).toEqual({ reason: 'bad_cookies' })
    expect(await writeCardSignin(d, 'nope', [])).toEqual({ reason: 'not_a_card' })
  })

  it('fails closed for a card under a sign-in handoff: no cookie is read or written', async () => {
    // A dummy session the fail-closed guard must never touch (no real credentials).
    const cookiesOf = vi.fn(async () => [c('dummy_session', 'github.com')])
    const save = vi.fn(async () => ({ saved: 1 }))
    const d = { ...deps(), underSigninHandoff: (id: string) => id === 'gh', cookiesOf, save }
    expect(await readCardSignin(d, 'gh')).toEqual({ reason: 'signin_handoff' })
    expect(await writeCardSignin(d, 'gh', [c('user_session', 'github.com')])).toEqual({ reason: 'signin_handoff' })
    // The card's own cookies were never read, and nothing was written back.
    expect(cookiesOf).not.toHaveBeenCalled()
    expect(save).not.toHaveBeenCalled()
    // Another card, not under a handoff, is unchanged.
    expect(await readCardSignin(d, 'gh2')).toEqual({ reason: 'not_a_card' })
  })

  it('the session stays in the browser across the handoff: refused while open, served again after hand-back', async () => {
    // A dummy session living in the card's browser (no real credentials).
    const cookiesOf = vi.fn(async () => [c('dummy_session', 'github.com')])
    let handoffOpen = true
    const d = { ...deps(), underSigninHandoff: () => handoffOpen, cookiesOf }
    // While the person is signing in, the phone door hands out nothing.
    expect(await readCardSignin(d, 'gh')).toEqual({ reason: 'signin_handoff' })
    expect(cookiesOf).not.toHaveBeenCalled()
    // Hand-back: the card still holds the same dummy session (it never left the browser).
    handoffOpen = false
    const after = await readCardSignin(d, 'gh')
    expect('cookies' in after && after.cookies.map((x) => x.name)).toContain('dummy_session')
  })
})

describe('the phone is told which cards are being signed in to (markSigninHandoffs)', () => {
  it('marks only browser cards under a sign-in handoff, terminals and others untouched', () => {
    const nodes = [
      { id: 'gh', kind: 'browser', name: 'GitHub' },
      { id: 'term', kind: 'terminal', name: 'shell' },
      { id: 'other', kind: 'browser', name: 'Docs' }
    ]
    expect(markSigninHandoffs(nodes, (id) => id === 'gh')).toEqual([
      { id: 'gh', kind: 'browser', name: 'GitHub', signinHandoff: true },
      { id: 'term', kind: 'terminal', name: 'shell' },
      { id: 'other', kind: 'browser', name: 'Docs' }
    ])
  })
})

const TOKEN = 'pairing-token-1234567890'
const servers: http.Server[] = []
afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => new Promise<void>((resolve) => { s.closeAllConnections(); s.close(() => resolve()) })))
})
async function start(signin: CardSigninDeps) {
  const api = {
    pairingToken: TOKEN,
    store: Object.assign(new EventEmitter(), { focusedState: { nodes: [] }, workspaceState: () => ({ nodes: [] }) }),
    turns: Object.assign(new EventEmitter(), { list: () => [] }),
    ops: { listWorkspaces: () => ({ workspaces: [], activeId: 'w' }) },
    cardSignin: signin
  } as unknown as MobileApiDeps
  const server = http.createServer((request, response) => {
    const url = new URL(request.url ?? '/', `http://${request.headers.host}`)
    void handleMobileApi(request, response, url, api).then((served) => { if (!served) response.writeHead(404).end() })
  })
  servers.push(server)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  return `http://127.0.0.1:${(server.address() as net.AddressInfo).port}`
}

describe('the routes', () => {
  it('answer the owner, refuse anyone else and the plain relay line', async () => {
    const d = deps()
    const origin = await start(d)
    const auth = { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' }
    const got = await fetch(`${origin}/api/browser/gh/signin`, { headers: auth })
    expect(got.status).toBe(200)
    expect((await got.json()).cookies).toHaveLength(3)
    expect((await fetch(`${origin}/api/browser/gh/signin`)).status).not.toBe(200)
    expect((await fetch(`${origin}/api/browser/gh/signin`, { headers: { ...auth, ...relayLineHeaders() } })).status).toBe(403)
    const back = await fetch(`${origin}/api/browser/gh/signin`, { method: 'POST', headers: auth, body: JSON.stringify({ cookies: [c('user_session', 'github.com')] }) })
    expect(await back.json()).toEqual({ saved: 1 })
    expect((await fetch(`${origin}/api/browser/screen/signin`, { headers: auth })).status).toBe(404)
  })

  it('fail closed over the phone door while a sign-in handoff is open', async () => {
    const origin = await start(deps({ underSigninHandoff: (id) => id === 'gh' }))
    const auth = { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' }
    const got = await fetch(`${origin}/api/browser/gh/signin`, { headers: auth })
    expect(got.status).toBe(404)
    expect(await got.json()).toEqual({ reason: 'signin_handoff' })
    const back = await fetch(`${origin}/api/browser/gh/signin`, { method: 'POST', headers: auth, body: JSON.stringify({ cookies: [c('user_session', 'github.com')] }) })
    expect(back.status).toBe(400)
    expect(await back.json()).toEqual({ reason: 'signin_handoff' })
  })
})

describe('the phone’s face of a web card', () => {
  it('is the real page, not a stream; screen and phone cards keep theirs', () => {
    const layer = readFileSync('src/renderer/src/BrowserLayer.tsx', 'utf8')
    expect(layer).toContain("if (client === 'remote' && !vphone && isWebPage(tab.url))")
    expect(layer).toContain('<RealPageFace')
    vi.resetModules()
  })

  it('the phone app is the native MyGo app: card pages untrusted, the Mac\'s cookies set by its own plugin before the page loads', () => {
    const pages = readFileSync('native/native_pages_phone.go', 'utf8')
    expect(pages).toContain('Page: mygo.PageOptions{Untrusted: true}')
    // MyGo 0.10 has no cookies on phones (seen on an S24 12-08): our own plugin sets them, before the page loads.
    expect(pages).toContain('webcookies.Set(ctx, at, mine)')
    const plugin = JSON.parse(readFileSync('native/webcookies/mygo-plugin.json', 'utf8'))
    expect(plugin.mobile).toMatchObject({ id: 'webcookies', android: { class: 'WebCookiesPlugin' }, ios: { class: 'WebCookiesPlugin' } })
    expect(readFileSync('native/webcookies/android/WebCookiesPlugin.kt', 'utf8')).toContain('CookieManagerCompat.getCookieInfo')
    // The cookies come from the Mac's owner-only route, which hands only the card's site (card-signin.ts · siteCookies).
    expect(readFileSync('native/core/source/card_cookies.go', 'utf8')).toContain('"/api/browser/" + url.PathEscape(id) + "/signin"')
    expect(JSON.parse(readFileSync('native/mygo.json', 'utf8'))).toMatchObject({ identifier: 'dev.cookrew.native' })
  })
})
