/**
 * DID THE SIGN-IN REACH THE AGENT? The person signs in in the desktop's web
 * view of a card; an agent's steps may run in the card's Chrome. The view's
 * cookies and page storage go to Chrome, but a site may hold a session to the
 * browser that made it, and Chrome is then still signed out. The handoff used
 * to say "handed back" all the same (owner 2026-12-23).
 *
 * So the two are compared when the card comes back: Chrome opens the card's
 * address again with what it was given, and both pages are looked at. What the
 * pages say is compared here and goes nowhere.
 */

import { pageHost } from './card-signin'

export type SigninReached = 'reached' | 'missing' | 'unsure'

export interface PageLook {
  readonly url: string
  readonly password: boolean
  readonly words: string
  readonly ready: boolean
}

export interface LookedAt {
  evaluate(expression: string): Promise<unknown>
}

export interface HandbackDeps {
  /** The card's web view on the desktop, on screen or not; null when it has none. */
  readonly view: (card: string) => LookedAt | null
  /** The card's Chrome, started when it is not running. */
  readonly chrome: (card: string) => Promise<(LookedAt & { navigate(url: string): Promise<void> }) | null>
  /** The card's address now. */
  readonly addressOf: (card: string) => string | null
  readonly now?: () => number
  readonly sleep?: (ms: number) => Promise<void>
  readonly settleMs?: number
}

export interface HandbackSignin {
  readonly reached: SigninReached
  /** Where Chrome ended, with no query: host and path. */
  readonly chromeAt: string
}

/** How long Chrome's page is given to become the person's. */
export const HANDBACK_SETTLE_MS = 8_000
/** A finished sign-in page this long is the answer: nothing more is coming. */
const SIGN_IN_PAGE_MS = 2_000
const LOOK_EVERY_MS = 400
const SAME_WORDS = 0.6

export const LOOK = `(() => {
  const shown = (el) => { const r = el.getBoundingClientRect(); return r.width > 1 && r.height > 1 }
  return {
    url: location.href,
    password: [...document.querySelectorAll('input[type=password]')].some(shown),
    words: ((document.body && document.body.innerText) || '').slice(0, 6000),
    ready: document.readyState === 'complete'
  }
})()`

async function look(page: LookedAt): Promise<PageLook | null> {
  const raw = (await page.evaluate(LOOK).catch(() => null)) as Partial<PageLook> | null
  if (!raw || typeof raw.url !== 'string') return null
  return { url: raw.url, password: raw.password === true, words: typeof raw.words === 'string' ? raw.words : '', ready: raw.ready === true }
}

/** host/path, never the query: it may hold what a sign-in handed over. */
export function placeOf(url: string): string {
  try {
    const u = new URL(url)
    return `${u.host}${u.pathname}`
  } catch {
    return ''
  }
}

function alike(a: string, b: string): boolean {
  const [one, two] = [a, b].map((text) => new Set(text.split(/\s+/).filter(Boolean)))
  if (one.size === 0 || two.size === 0) return one.size === two.size
  const both = [...one].filter((word) => two.has(word)).length
  return both / Math.min(one.size, two.size) >= SAME_WORDS
}

/** The person's page and Chrome's, both settled. */
export function compareLooks(view: PageLook, chrome: PageLook, address: string): SigninReached {
  if (chrome.password !== view.password) return chrome.password ? 'missing' : 'reached'
  if (placeOf(view.url) === placeOf(chrome.url)) return alike(view.words, chrome.words) ? 'reached' : 'unsure'
  // Sent away from the address it was given, and not to where the person is.
  return placeOf(chrome.url) === placeOf(address) ? 'unsure' : 'missing'
}

/** Null when no web view of the card is on the desktop: the person signed in in Chrome itself. */
export async function checkHandback(deps: HandbackDeps, card: string): Promise<HandbackSignin | null> {
  const now = deps.now ?? Date.now
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)))
  const page = deps.view(card)
  const address = deps.addressOf(card)
  if (!page || address === null || pageHost(address) === null) return null
  const seen = await look(page)
  if (!seen) return null
  const chrome = await deps.chrome(card).catch(() => null)
  if (!chrome) return { reached: 'unsure', chromeAt: '' }
  const before = await look(chrome)
  if (before && compareLooks(seen, before, address) === 'reached') return { reached: 'reached', chromeAt: placeOf(before.url) }
  // Its page may be from before the sign-in: opened again, with the cookies it has now.
  await chrome.navigate(address).catch(() => undefined)
  const began = now()
  let last: PageLook | null = null
  let result: SigninReached = 'unsure'
  for (;;) {
    last = (await look(chrome)) ?? last
    if (last) {
      result = compareLooks(seen, last, address)
      if (result === 'reached' && last.ready) break
      if (result === 'missing' && last.ready && last.password && now() - began >= SIGN_IN_PAGE_MS) break
    }
    if (now() - began >= (deps.settleMs ?? HANDBACK_SETTLE_MS)) break
    await sleep(LOOK_EVERY_MS)
  }
  return { reached: result, chromeAt: last ? placeOf(last.url) : '' }
}

/** What the agent is told after "Handed back". */
export function handbackWords(signin: HandbackSignin | null): string {
  if (signin === null) return 'Take a snapshot and check it worked.'
  if (signin.reached === 'reached') return "The card's own browser shows the same page as the person's. Take a snapshot and check it worked."
  const at = signin.chromeAt ? ` (it is at ${signin.chromeAt})` : ''
  const stays = "Your commands on this card run in the desktop's web view, where the person is, for as long as the Cookrew app keeps that page loaded; after that they run in the card's own browser."
  return signin.reached === 'missing'
    ? `THE SIGN-IN DID NOT REACH THE CARD'S OWN BROWSER${at}: the site did not accept it there. ${stays} Your other browser cards are not signed in to this site. Take a snapshot before each step that needs the sign-in.`
    : `The card's own browser does not show what the person sees${at}, so it may not be signed in. ${stays} Take a snapshot and check it worked.`
}
