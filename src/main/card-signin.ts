/**
 * A BROWSER CARD'S REAL PAGE, SIGNED IN, ON THE OWNER'S PHONE (owner 12-08:
 * no layout stream, no H.264 for web pages; 「网页走刚开发的cookies复制和ua排版，
 * 以及使用手机网络」; the phone app is the native MyGo app, native/native_pages_phone.go).
 *
 *   GET  /api/browser/<card>/signin   {url, cookies}: the card's address and that one
 *                                      site's cookies (the card's, plus what the owner's
 *                                      sign-in jar adds); never another site's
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

export interface CardSigninDeps {
  /**
   * The person is signing in to this card's own browser themselves (a sign-in
   * handoff, browser-handoff.ts · kind 'signin'): its session stays in that one
   * browser, so the Mac FAILS CLOSED — it hands out no cookies and takes none in
   * for it, before any read or write. An old phone build or a local-render path
   * that still calls this door is refused, so the session cannot leak to a phone.
   */
  readonly underSigninHandoff: (cardId: string) => boolean
  /** The card's current address; null when it is no web card of the owner's. */
  readonly pageOf: (cardId: string) => string | null
  /** The card's cookies now (browser:native-cookies' answer): its Chrome's, else its vault's. */
  readonly cookiesOf: (cardId: string) => Promise<readonly VaultCookie[] | null>
  /** What the owner's jar adds to them (signin-share.ts · lacking). */
  readonly lacking: (cardId: string, have: readonly VaultCookie[]) => readonly VaultCookie[]
  /** Hand cookies to the card (browser:native-cookies-save's path, which feeds the jar too). */
  readonly save: (cardId: string, cookies: readonly VaultCookie[]) => Promise<{ readonly saved: number } | { readonly reason: string }>
}

export type SigninRead = { readonly url: string; readonly cookies: VaultCookie[] } | { readonly reason: 'not_a_card' | 'not_a_page' | 'signin_handoff' }

export async function readCardSignin(deps: CardSigninDeps, cardId: string): Promise<SigninRead> {
  // Fail closed first, before reading a single cookie of a card the person is
  // signing in to themselves: its session never leaves its own browser.
  if (deps.underSigninHandoff(cardId)) return { reason: 'signin_handoff' }
  const url = deps.pageOf(cardId)
  if (url === null) return { reason: 'not_a_card' }
  const host = pageHost(url)
  if (host === null) return { reason: 'not_a_page' }
  const own = (await deps.cookiesOf(cardId)) ?? []
  return { url, cookies: siteCookies(host, [...own, ...deps.lacking(cardId, own)]) }
}

export async function writeCardSignin(deps: CardSigninDeps, cardId: string, given: unknown): Promise<{ readonly saved: number } | { readonly reason: string }> {
  // Fail closed first: a card the person is signing in to takes no cookies back
  // through this door (an old phone build or a local-render path cannot push).
  if (deps.underSigninHandoff(cardId)) return { reason: 'signin_handoff' }
  const url = deps.pageOf(cardId)
  const host = url === null ? null : pageHost(url)
  if (host === null) return { reason: 'not_a_card' }
  if (!Array.isArray(given) || given.length > SIGNIN_COOKIES_MAX) return { reason: 'bad_cookies' }
  // Only the card's own site: a phone cannot write another site's sign-ins through it.
  const cookies = siteCookies(host, given.map(vaultCookieFrom).filter((c): c is VaultCookie => c !== null))
  if (cookies.length === 0) return { saved: 0 }
  return deps.save(cardId, cookies)
}
