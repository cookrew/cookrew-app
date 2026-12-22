import { EventEmitter } from 'node:events'
import http from 'node:http'
import type net from 'node:net'
import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { handleMobileApi, type MobileApiDeps } from '../src/main/mobile-api'
import { addsKeys, bringsMore, cookieGoesTo, pageHost, readCardSignin, siteCookies, siteOf, liveStorage, STORAGE_ITEM_MAX, storageFor, writeCardSignin, writeStorageScript, type CardSigninDeps } from '../src/main/card-signin'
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

  it('gives the page’s localStorage of the card’s own origin only (Telegram Web signs in there)', async () => {
    const tg = (answered: unknown) => deps({ pageOf: () => 'https://web.telegram.org/k/#-1', readStorage: async () => answered })
    const read = await readCardSignin(tg({ origin: 'https://web.telegram.org', items: [['user_auth', '{"dcID":2}'], ['dc2_auth_key', 'k'], ['bad', 3]] }), 'tg')
    expect('storage' in read && read.storage).toEqual({ origin: 'https://web.telegram.org', items: [['dc2_auth_key', 'k'], ['user_auth', '{"dcID":2}']] })
    // The tab went to another site meanwhile, or no Chrome runs: no storage, the cookies still.
    expect('storage' in (await readCardSignin(tg({ origin: 'https://evil.io', items: [['a', 'b']] }), 'tg'))).toBe(false)
    expect('storage' in (await readCardSignin(tg(null), 'tg'))).toBe(false)
    expect('storage' in (await readCardSignin(deps({ readStorage: async () => { throw new Error('gone') } }), 'gh'))).toBe(false)
    expect(storageFor('https://a.io', { origin: 'https://a.io', items: [['big', 'x'.repeat(STORAGE_ITEM_MAX)]] })).toBeNull()
  })

  it('waits for a just-started Chrome to put its page on the card’s origin, and no longer than it may', async () => {
    const answers: unknown[] = [null, { origin: 'about:blank', items: [] }, { origin: 'https://web.telegram.org', items: [['user_auth', 'x']] }]
    let asked = 0
    const evaluate = async () => answers[Math.min(asked++, answers.length - 1)]
    expect(await liveStorage(evaluate, 'https://web.telegram.org', 4000, async () => undefined)).toEqual({ origin: 'https://web.telegram.org', items: [['user_auth', 'x']] })
    expect(asked).toBe(3)
    let slept = 0
    expect(await liveStorage(async () => { throw new Error('no page') }, 'https://web.telegram.org', 1000, async (ms) => { slept += ms })).toBeNull()
    expect(slept).toBe(1000)
  })

  it('takes back only the card’s site', async () => {
    const d = deps()
    expect(await writeCardSignin(d, 'gh', [c('user_session', 'github.com'), c('sid', '.aliyun.com'), { junk: 1 }])).toEqual({ saved: 1 })
    expect(d.saved).toEqual([[expect.objectContaining({ name: 'user_session' })]])
    expect(await writeCardSignin(d, 'gh', 'nope')).toEqual({ reason: 'bad_cookies' })
    expect(await writeCardSignin(d, 'nope', [])).toEqual({ reason: 'not_a_card' })
  })

  // Measured 12-19 (native/REMOTE-BROWSER.md): a site keeping its sign-in in localStorage was
  // signed in on the phone and still out in the card, because only cookies came back.
  it('takes back the page’s localStorage of the card’s own origin only, with no cookie at all', async () => {
    const written: Array<{ origin: string; items: unknown }> = []
    const tg = deps({
      pageOf: () => 'https://web.telegram.org/k/',
      writeStorage: async (_id, storage) => { written.push({ origin: storage.origin, items: storage.items }); return storage.items.length }
    })
    const items = [['user_auth', '{"dcID":2}'], ['dc2_auth_key', 'k']]
    expect(await writeCardSignin(tg, 'tg', [], { origin: 'https://web.telegram.org', items })).toEqual({ saved: 0, stored: 2 })
    expect(written).toEqual([{ origin: 'https://web.telegram.org', items: [['dc2_auth_key', 'k'], ['user_auth', '{"dcID":2}']] }])
    // Another origin's storage, a non-string item list, an oversize item: nothing written.
    expect(await writeCardSignin(tg, 'tg', [], { origin: 'https://evil.io', items })).toEqual({ saved: 0 })
    expect(await writeCardSignin(tg, 'tg', [], { origin: 'https://web.telegram.org', items: 'x' })).toEqual({ saved: 0 })
    expect(await writeCardSignin(tg, 'tg', [], { origin: 'https://web.telegram.org', items: [['big', 'x'.repeat(STORAGE_ITEM_MAX)]] })).toEqual({ saved: 0 })
    expect(written).toHaveLength(1)
    // A Mac whose card cannot be written (no Chrome, the page elsewhere) still takes the cookies.
    const gone = deps({ writeStorage: async () => { throw new Error('gone') } })
    expect(await writeCardSignin(gone, 'gh', [c('user_session', 'github.com')], { origin: 'https://github.com', items })).toEqual({ saved: 1, stored: 0 })
  })

  it('writes storage into the page only while it is on that origin, and never clears a key', () => {
    const script = writeStorageScript({ origin: 'https://a.io', items: [['k', 'v"\'</script>']] })
    const run = (origin: string) => {
      const store = new Map<string, string>([['other', 'kept']])
      const localStorage = { setItem: (k: string, v: string) => void store.set(k, v) }
      const n = new Function('location', 'localStorage', `return ${script}`)({ origin }, localStorage) as number
      return { n, store: Object.fromEntries(store) }
    }
    expect(run('https://a.io')).toEqual({ n: 1, store: { other: 'kept', k: 'v"\'</script>' } })
    expect(run('https://evil.io')).toEqual({ n: -1, store: { other: 'kept' } })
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

  it('carry the phone’s localStorage back with its cookies', async () => {
    const stored: unknown[] = []
    const origin = await start(deps({ writeStorage: async (_id, storage) => { stored.push(storage); return storage.items.length } }))
    const auth = { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' }
    const back = await fetch(`${origin}/api/browser/gh/signin`, { method: 'POST', headers: auth, body: JSON.stringify({ cookies: [], storage: { origin: 'https://github.com', items: [['tok', 'v']] } }) })
    expect(await back.json()).toEqual({ saved: 0, stored: 1 })
    expect(stored).toEqual([{ origin: 'https://github.com', items: [['tok', 'v']] }])
    const relayed = await fetch(`${origin}/api/browser/gh/signin`, { method: 'POST', headers: { ...auth, ...relayLineHeaders() }, body: JSON.stringify({ cookies: [], storage: { origin: 'https://github.com', items: [['tok', 'x']] } }) })
    expect(relayed.status).toBe(403)
    expect(stored).toHaveLength(1)
  })
})

describe('the phone’s face of a web card', () => {

  it('the phone app is the native MyGo app: card pages untrusted, the Mac\'s cookies set by its own plugin before the page loads', () => {
    const pages = readFileSync('native/native_pages_phone.go', 'utf8')
    expect(pages).toMatch(/Page: mygo\.PageOptions\{Untrusted: true/)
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

describe('bringsMore: whether the desktop view holds a sign-in its Chrome lacks', () => {
  const page = (...keys: string[]) => ({ origin: 'https://web.telegram.org', items: keys.map((k) => [k, 'v'] as const) })
  const signedIn = page('account1', 'dc1_auth_key', 'dc2_auth_key', 'dc4_auth_key', 'dc5_auth_key', 'user_auth')
  const qrPage = page('account1', 'dc2_auth_key', 'dc3_auth_key')

  it('takes a sign-in into a Chrome on its sign-in page', () => {
    expect(bringsMore(qrPage, signedIn)).toBe(true)
    expect(bringsMore(page(), signedIn)).toBe(true)
  })

  it('keeps a signed-in Chrome from a view that is signed out or holds an older session', () => {
    expect(bringsMore(signedIn, qrPage)).toBe(false)
    expect(bringsMore(signedIn, signedIn)).toBe(false)
  })
})

describe('addsKeys: a sign-in arriving in the card\'s Chrome reloads its page', () => {
  const tg = { origin: 'https://web.telegram.org', items: [['dc2_auth_key', 'k'], ['user_auth', '{"id":1}']] as const }

  it('is true when a key the page lacked arrives (Telegram\'s user_auth)', () => {
    expect(addsKeys({ origin: tg.origin, items: [['dc2_auth_key', 'old']] }, tg)).toBe(true)
    expect(addsKeys({ origin: tg.origin, items: [] }, tg)).toBe(true)
  })

  it('is false when only values change, so a page is not reloaded on every push', () => {
    expect(addsKeys({ origin: tg.origin, items: [['dc2_auth_key', 'old'], ['user_auth', '{}'], ['other', 'x']] }, tg)).toBe(false)
  })
})
