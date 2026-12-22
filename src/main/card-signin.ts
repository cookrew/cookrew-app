/**
 * A BROWSER CARD'S REAL PAGE, SIGNED IN, ON THE OWNER'S PHONE (owner 12-08:
 * no layout stream, no H.264 for web pages; 「网页走刚开发的cookies复制和ua排版，
 * 以及使用手机网络」; the phone app is the native MyGo app, native/native_pages_phone.go).
 *
 *   GET  /api/browser/<card>/signin   {url, cookies, storage?}: the card's address and that
 *                                      one site's cookies (the card's, plus what the owner's
 *                                      sign-in jar adds); never another site's. storage is
 *                                      the page's localStorage, of the card's own origin only:
 *                                      a site that keeps its sign-in there (Telegram Web's
 *                                      auth keys, owner's phone 12-19) is signed out without it
 *   POST /api/browser/<card>/signin   {cookies}: what the site holds after the person
 *                                      closed it on the phone: into the card's Chrome
 *                                      (or vault), the jar, and the owner's other cards
 *
 * The owner's own devices only, and never on the plain relay line: cookies are
 * credentials (mobile-api.ts checks both before it asks here).
 */

import { vaultCookieFrom, type VaultCookie } from './card-cookie-shape'

export const SIGNIN_COOKIES_MAX = 2000

/** Whether a cookie of `domain` goes to `host` (a leading dot or not, the host or its subdomains). */
export function cookieGoesTo(host: string, domain: string): boolean {
  const d = domain.replace(/^\./, '').toLowerCase()
  const h = host.toLowerCase()
  return d.length > 0 && (h === d || h.endsWith(`.${d}`))
}

/** The http(s) page's host; null for anything else (a use card, about:, file:). */
export function pageHost(url: string): string | null {
  try {
    const u = new URL(url)
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.hostname.toLowerCase() : null
  } catch {
    return null
  }
}

/**
 * Second-level suffixes a site's name sits under (a short list, not the whole Public Suffix
 * List): aliyun.com is a site, but so is taobao.com.cn, not com.cn.
 */
const TWO_LEVEL = new Set(['com.cn', 'net.cn', 'org.cn', 'gov.cn', 'edu.cn', 'com.hk', 'com.tw', 'co.uk', 'org.uk', 'co.jp', 'ne.jp', 'or.jp', 'com.au', 'net.au', 'co.kr', 'com.sg', 'com.br', 'co.in', 'co.nz', 'com.mx'])

/** The site a host belongs to: signin.aliyun.com → aliyun.com; an IP or a one-label name is its own. */
export function siteOf(host: string): string {
  const h = host.toLowerCase().replace(/\.$/, '')
  if (/^[\d.]+$/.test(h) || h.includes(':') || !h.includes('.')) return h
  const labels = h.split('.')
  const keep = TWO_LEVEL.has(labels.slice(-2).join('.')) ? 3 : 2
  return labels.slice(-keep).join('.')
}

/**
 * The cookies of the page's SITE, none partitioned: a sign-in hops across its subdomains
 * (signin.aliyun.com → account.aliyun.com → console.aliyun.com, owner's phone 12-08), and each
 * keeps host-only cookies of its own that the next needs. Never another site's.
 */
export function siteCookies(host: string, cookies: readonly VaultCookie[]): VaultCookie[] {
  const site = siteOf(host)
  return cookies.filter((c) => c.partitionKey === undefined && siteOf(c.domain.replace(/^\./, '')) === site)
}

/** A page's localStorage, of one origin: what a phone's web view starts with. */
export interface PageStorage {
  readonly origin: string
  readonly items: ReadonlyArray<readonly [string, string]>
}

export const STORAGE_ITEM_MAX = 512 * 1024
export const STORAGE_TOTAL_MAX = 2 * 1024 * 1024

/** The script that reads the page's localStorage (run in the card's Chrome, its active tab). */
export const READ_STORAGE_SCRIPT = '(() => { try { return { origin: location.origin, items: Object.entries(localStorage) } } catch { return null } })()'

/** The http(s) origin of url; null for anything else. */
export function pageOrigin(url: string): string | null {
  return pageHost(url) === null ? null : new URL(url).origin
}

/**
 * What the page answered, when it is the card's own origin: string items only, none over
 * STORAGE_ITEM_MAX, the smallest kept first while the whole stays under STORAGE_TOTAL_MAX.
 */
export function storageFor(origin: string, answered: unknown): PageStorage | null {
  if (typeof answered !== 'object' || answered === null) return null
  const { origin: at, items } = answered as { origin?: unknown; items?: unknown }
  if (at !== origin || !Array.isArray(items)) return null
  const pairs = items
    .filter((item): item is [string, string] => Array.isArray(item) && typeof item[0] === 'string' && typeof item[1] === 'string')
    .map(([key, value]) => [key, value] as const)
    .filter(([key, value]) => key.length + value.length <= STORAGE_ITEM_MAX)
    .sort((a, b) => a[0].length + a[1].length - (b[0].length + b[1].length))
  const kept: Array<readonly [string, string]> = []
  let total = 0
  for (const pair of pairs) {
    total += pair[0].length + pair[1].length
    if (total > STORAGE_TOTAL_MAX) break
    kept.push(pair)
  }
  return kept.length === 0 ? null : { origin, items: kept }
}

/** How long a just-started Chrome is given to put its page on the card's origin. */
export const STORAGE_WAIT_MS = 4000
const STORAGE_POLL_MS = 250

/**
 * The page's storage from a Chrome that may have just started (the phone opened the card
 * while none ran, owner 12-19): asked until its page is on origin, at most waitMs.
 */
export async function liveStorage(evaluate: () => Promise<unknown>, origin: string, waitMs = STORAGE_WAIT_MS, sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))): Promise<unknown> {
  for (let waited = 0; ; waited += STORAGE_POLL_MS) {
    const answered = await evaluate().catch(() => null)
    if (typeof answered === 'object' && answered !== null && (answered as { origin?: unknown }).origin === origin) return answered
    if (waited >= waitMs) return null
    await sleep(STORAGE_POLL_MS)
  }
}

export interface CardSigninDeps {
  /** The card's current address; null when it is no web card of the owner's. */
  readonly pageOf: (cardId: string) => string | null
  /** The card's cookies now (browser:native-cookies' answer): its Chrome's, else its vault's. */
  readonly cookiesOf: (cardId: string) => Promise<readonly VaultCookie[] | null>
  /** What the owner's jar adds to them (signin-share.ts · lacking). */
  readonly lacking: (cardId: string, have: readonly VaultCookie[]) => readonly VaultCookie[]
  /** Hand cookies to the card (browser:native-cookies-save's path, which feeds the jar too). */
  readonly save: (cardId: string, cookies: readonly VaultCookie[]) => Promise<{ readonly saved: number } | { readonly reason: string }>
  /** READ_STORAGE_SCRIPT's answer in the card's Chrome, once its page is on origin (liveStorage); null when there is none. */
  readonly readStorage?: (cardId: string, origin: string) => Promise<unknown>
  /** Write the phone's localStorage of the card's origin into its Chrome's page (writeStorageScript); how many items took. */
  readonly writeStorage?: (cardId: string, storage: PageStorage) => Promise<number>
}

export type SigninRead =
  | { readonly url: string; readonly cookies: VaultCookie[]; readonly storage?: PageStorage }
  | { readonly reason: 'not_a_card' | 'not_a_page' }

export async function readCardSignin(deps: CardSigninDeps, cardId: string): Promise<SigninRead> {
  const url = deps.pageOf(cardId)
  if (url === null) return { reason: 'not_a_card' }
  const host = pageHost(url)
  if (host === null) return { reason: 'not_a_page' }
  const own = (await deps.cookiesOf(cardId)) ?? []
  const cookies = siteCookies(host, [...own, ...deps.lacking(cardId, own)])
  const origin = pageOrigin(url)
  const answered = origin !== null && deps.readStorage ? await deps.readStorage(cardId, origin).catch(() => null) : null
  const storage = origin === null ? null : storageFor(origin, answered)
  return storage === null ? { url, cookies } : { url, cookies, storage }
}

/**
 * What the phone's web view gives back: the site's cookies and, from 12-19, the page's
 * localStorage of the card's own origin. Before, storage went one way only (Mac → phone):
 * a site that keeps its sign-in there (measured on a fixture: native/REMOTE-BROWSER.md) was
 * signed in on the phone and still signed out in the card the agents drive.
 */
export async function writeCardSignin(
  deps: CardSigninDeps,
  cardId: string,
  given: unknown,
  storage?: unknown
): Promise<{ readonly saved: number; readonly stored?: number } | { readonly reason: string }> {
  const url = deps.pageOf(cardId)
  const host = url === null ? null : pageHost(url)
  if (host === null) return { reason: 'not_a_card' }
  if (!Array.isArray(given) || given.length > SIGNIN_COOKIES_MAX) return { reason: 'bad_cookies' }
  // Only the card's own site: a phone cannot write another site's sign-ins through it.
  const cookies = siteCookies(host, given.map(vaultCookieFrom).filter((c): c is VaultCookie => c !== null))
  // Only the card's own ORIGIN's storage, held to the same bounds as the way out (storageFor).
  const origin = url === null ? null : pageOrigin(url)
  const items = origin !== null && storage !== undefined && deps.writeStorage ? storageFor(origin, storage) : null
  const stored = items ? await deps.writeStorage!(cardId, items).catch(() => 0) : undefined
  const wrote = cookies.length === 0 ? { saved: 0 } : await deps.save(cardId, cookies)
  return stored === undefined || 'reason' in wrote ? wrote : { ...wrote, stored }
}

/**
 * The script that writes a phone's localStorage items into the card's page, only while that
 * page is on their origin (-1 when it is not: nothing written). Keys are set, never cleared:
 * as with cookies, what is missing on the phone is not a deletion (signin-jar.ts).
 */
export function writeStorageScript(storage: PageStorage): string {
  return `(() => { if (location.origin !== ${JSON.stringify(storage.origin)}) return -1; const items = ${JSON.stringify(storage.items)}; let n = 0; for (const [k, v] of items) { try { localStorage.setItem(k, v); n++ } catch {} } return n })()`
}

/**
 * Whether the desktop web view's storage holds a sign-in the card's Chrome lacks: it brings more
 * keys than the page has that it does not. Its session can be the older of the two (12-22: a view
 * opened after a day wrote a dead Telegram session into Chrome) or signed out, and its storage must
 * not then replace a sign-in made in Chrome since. A phone's view is seeded from Chrome: never older.
 */
export function bringsMore(before: unknown, storage: PageStorage): boolean {
  const items = (before as { items?: unknown } | null)?.items
  const had = new Set<unknown>(Array.isArray(items) ? items.map((item) => (Array.isArray(item) ? item[0] : undefined)) : [])
  const brought = new Set<unknown>(storage.items.map(([key]) => key))
  const added = [...brought].filter((key) => !had.has(key)).length
  const lost = [...had].filter((key) => !brought.has(key)).length
  return added > lost
}

/** Whether storage writes a key the page had none of (before: READ_STORAGE_SCRIPT's answer, read just before). */
export function addsKeys(before: unknown, storage: PageStorage): boolean {
  const items = (before as { items?: unknown } | null)?.items
  const had = new Set(Array.isArray(items) ? items.map((item) => (Array.isArray(item) ? item[0] : undefined)) : [])
  return storage.items.some(([key]) => !had.has(key))
}
