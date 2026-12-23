/**
 * A BROWSER CARD'S LOGINS, FOR THE DESKTOP'S OWN WEB VIEW OF IT (owner 12-07,
 * option A: native/app/native_page.go). The Go app shows a card of this
 * machine in the system's web view while the card's Chrome stays what the
 * agents drive; both must be signed in as one.
 *
 *   browser:native-cookies       the card's cookies now: its running Chrome's,
 *                                else its vault's (card-cookie-vault.ts)
 *   browser:native-cookies-save  cookies the web view set: into the running
 *                                Chrome, else merged into the vault
 *
 * Owner only (index.ts wraps both in ownerOnly): cookies are credentials, and
 * no phone or console asks for them. A partitioned cookie stays in Chrome: the
 * web view's session has no partitions to put it in.
 */

import type { CardCookieVault } from './card-cookie-vault'
import { cookieKey, cookieParamFor, isExpired, vaultCookieFrom, type VaultCookie } from './card-cookie-shape'
import type { HeadlessCookie } from './headless-chrome'

export const NATIVE_COOKIES_MAX = 5000

export interface NativeCookieDeps {
  /** The card's running Chrome, when there is one. */
  readonly live: (browserId: string) => {
    getCookies?(): Promise<readonly unknown[]>
    setCookies?(cookies: readonly HeadlessCookie[]): Promise<void>
  } | null
  readonly vault: Pick<CardCookieVault, 'load' | 'save'>
  /** A browser card of this machine's that streams (index.ts · streamsCard). */
  readonly isCard: (browserId: string) => boolean
  readonly now?: () => number
}

export type NativeCookiesAnswer = { readonly cookies: VaultCookie[] } | { readonly reason: string }

const shareable = (now: number) => (cookie: VaultCookie | null): cookie is VaultCookie =>
  cookie !== null && cookie.partitionKey === undefined && !isExpired(cookie, now)

export async function cookiesForNative(deps: NativeCookieDeps, browserId: unknown): Promise<NativeCookiesAnswer> {
  if (typeof browserId !== 'string' || !deps.isCard(browserId)) return { reason: 'not_a_card' }
  const now = (deps.now ?? Date.now)()
  const live = deps.live(browserId)
  if (live?.getCookies) {
    const raw = await live.getCookies().catch(() => null)
    if (raw !== null) return { cookies: raw.map(vaultCookieFrom).filter(shareable(now)) }
  }
  return { cookies: (deps.vault.load(browserId) ?? []).filter(shareable(now)) }
}

export async function cookiesFromNative(deps: NativeCookieDeps, browserId: unknown, given: unknown): Promise<{ readonly saved: number } | { readonly reason: string }> {
  if (typeof browserId !== 'string' || !deps.isCard(browserId)) return { reason: 'not_a_card' }
  if (!Array.isArray(given) || given.length > NATIVE_COOKIES_MAX) return { reason: 'bad_cookies' }
  const now = (deps.now ?? Date.now)()
  const cookies = given.map(vaultCookieFrom).filter(shareable(now))
  if (cookies.length === 0) return { saved: 0 }
  const live = deps.live(browserId)
  if (live?.setCookies) {
    const params = cookies.map(cookieParamFor)
    // Chrome refuses a whole batch for one cookie it does not like: then one at a time.
    if (await live.setCookies(params).then(() => true, () => false)) return { saved: params.length }
    let saved = 0
    for (const param of params) if (await live.setCookies([param]).then(() => true, () => false)) saved += 1
    return { saved }
  }
  const kept = new Map((deps.vault.load(browserId) ?? []).map((cookie) => [cookieKey(cookie), cookie]))
  for (const cookie of cookies) kept.set(cookieKey(cookie), cookie)
  const result = deps.vault.save(browserId, [...kept.values()])
  return 'saved' in result ? { saved: cookies.length } : { reason: result.refused }
}

/**
 * WHOSE LOGINS A CARD'S WEB VIEW LOADS WITH. It takes its Chrome's at every
 * load, and a Chrome the site turned away holds a signed-out visit's cookie of
 * the same name: the person's sign-in was replaced by it (2026-12-23). The side
 * someone acted in last is right: a view that has given its logins keeps them
 * until someone acts in the Chrome.
 */
export class ViewLogins {
  private readonly given = new Map<string, { readonly at: number; readonly cookies: ReadonlyMap<string, VaultCookie> }>()

  constructor(private readonly deps: {
    /** When someone last acted in the card's Chrome; 0 for never. */
    readonly actedAt: (card: string) => number
    /** Whether a web view of the card is loaded: it holds its own logins already. */
    readonly viewLoaded: (card: string) => boolean
    readonly now?: () => number
  }) {}

  gave(card: string, cookies: readonly unknown[]): void {
    const kept = new Map(this.leading(card))
    for (const cookie of cookies.map(vaultCookieFrom)) if (cookie) kept.set(cookieKey(cookie), cookie)
    this.given.set(card, { at: (this.deps.now ?? Date.now)(), cookies: kept })
  }

  /** What the card's web view is given to load with, of what its Chrome holds; null when it keeps what it has. */
  forView(card: string, chrome: readonly VaultCookie[]): VaultCookie[] | null {
    const own = this.leading(card)
    if (own.size === 0) return [...chrome]
    if (this.deps.viewLoaded(card)) return null
    return [...chrome.filter((cookie) => !own.has(cookieKey(cookie))), ...own.values()]
  }

  private leading(card: string): ReadonlyMap<string, VaultCookie> {
    const given = this.given.get(card)
    if (given && this.deps.actedAt(card) <= given.at) return given.cookies
    this.given.delete(card)
    return new Map()
  }
}
