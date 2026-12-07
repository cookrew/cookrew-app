/**
 * HOW THE OWNER'S CARDS SHARE THE SIGN-IN JAR (signin-jar.ts), on this Mac.
 *
 *   start   a card's Chrome starts with its own kept cookies, plus what the jar
 *           has that the card lacks (the vault keeper below: the manager's
 *           restore then sets only what Chrome does not already hold);
 *   close   a closing card's cookies go into its own vault, and into the jar;
 *   handoff the person handed a card back (browser-handoff.ts): its cookies go
 *           into the jar at once, and every other running card of the owner
 *           takes what it lacks, live, without a restart.
 *   desktop the desktop's own web view of a card (native-card-cookies.ts) has
 *           its own cookie store: what it sets comes here as it is pushed, and
 *           what it loads with is the card's cookies plus what the jar adds, so
 *           the desktop and the console (which sees the card's Chrome) are
 *           signed in as one (owner 12-08: 「console访问时用desktop同一份鉴权」).
 *   sweep   every minute each running card of the owner is read: what changed
 *           in it since the last look goes into the jar, the others take what
 *           they lack (Kumomado's sync_once, on one Mac). A card seen for the
 *           first time only ADDS what the jar lacks: it may have started from
 *           an older vault, and an old value must not replace a newer one.
 *
 * A card of a workspace served to someone else is never part of it.
 */

import type { HeadlessCookie } from './headless-chrome'
import type { CardCookieKeeper } from './headless-browser-manager'
import { cookieKey, cookieParamFor, vaultCookieFrom, type VaultCookie } from './card-cookie-shape'
import { giveToJar, takeFromJar, type JarState, type JarStore } from './signin-jar'

export interface LiveCard {
  getCookies?(): Promise<readonly unknown[]>
  setCookies?(cookies: readonly HeadlessCookie[]): Promise<void>
}

export interface SigninShareDeps {
  readonly jar: JarStore
  /** A card of the owner's own (not a served workspace's). */
  readonly ownsCard: (browserId: string) => boolean
  /** The owner's cards with a running Chrome now. */
  readonly liveCards: () => readonly string[]
  readonly live: (browserId: string) => LiveCard | null
  /** The jar changed here: the between-Macs sync should push soon. */
  readonly changed?: () => void
  readonly now?: () => number
  readonly log?: (line: string) => void
}

export interface SigninShare {
  /** The manager's vault, with the jar folded in (start and close). */
  keeper(vault: CardCookieKeeper): CardCookieKeeper
  /** A card's cookies into the jar; how many the jar now holds, or null when the card is not the owner's. */
  give(browserId: string, cookies: readonly unknown[]): number | null
  /** The card's live cookies into the jar, then every other live card of the owner takes what it lacks. */
  spreadFrom(browserId: string): Promise<{ given: number; reached: number }>
  /** Only what changed in this card since it was last read here (first look: only what the jar lacks). */
  offer(browserId: string, cookies: readonly unknown[]): number | null
  /** Every live card of the owner but `except` takes what it lacks; how many took something. */
  reach(except: string | null): Promise<number>
  /** Read every live card of the owner: offer what changed, then reach the others. */
  sweep(): Promise<{ offered: number; reached: number }>
  /** What the jar adds to `have` for this card (the desktop web view's load); none for a card not the owner's. */
  lacking(browserId: string, have: readonly unknown[]): VaultCookie[]
  /** The cookies the jar holds now (for the between-Macs sync). */
  state(): JarState
  /** Replace the jar (a sync merged another Mac's in), and give what is new to the live cards. */
  adopt(next: JarState): Promise<number>
}

export function createSigninShare(deps: SigninShareDeps): SigninShare {
  const now = deps.now ?? Date.now
  const log = deps.log ?? ((line: string): void => console.error(line))
  let jar = deps.jar.load()

  const keep = (next: JarState): void => {
    if (!deps.jar.save(next)) log('[cookrew] sign-in jar: not kept (no encryption on this Mac); sharing stays in memory')
    jar = next
  }

  /** Each card's cookies as last read here: key → value. */
  const seen = new Map<string, Map<string, string>>()
  const remember = (browserId: string, cookies: readonly VaultCookie[]): void => {
    const known = seen.get(browserId) ?? new Map<string, string>()
    for (const c of cookies) known.set(cookieKey(c), c.value)
    seen.set(browserId, known)
  }

  const give = (browserId: string, cookies: readonly unknown[]): number | null => {
    if (!deps.ownsCard(browserId)) return null
    const cookiesNow = giveToJar(jar.cookies, cookies, now())
    if (JSON.stringify(cookiesNow) === JSON.stringify(jar.cookies)) return cookiesNow.length
    keep({ ...jar, cookies: cookiesNow, localVersion: jar.localVersion + 1 })
    deps.changed?.()
    return cookiesNow.length
  }

  /** Give each live card what it lacks; how many cards took something. */
  const reachLive = async (except: string | null): Promise<number> => {
    let reached = 0
    for (const id of deps.liveCards()) {
      if (id === except || !deps.ownsCard(id)) continue
      const card = deps.live(id)
      if (!card?.getCookies || !card.setCookies) continue
      try {
        const lacking = takeFromJar(await card.getCookies(), jar.cookies, now())
        if (lacking.length === 0) continue
        await card.setCookies(lacking.map(cookieParamFor))
        remember(id, lacking)
        reached += 1
      } catch (error) {
        log(`[cookrew] sign-in jar: card ${id} did not take the shared sign-ins (${error instanceof Error ? error.message : 'error'})`)
      }
    }
    return reached
  }

  const offer = (browserId: string, raw: readonly unknown[]): number | null => {
    if (!deps.ownsCard(browserId)) return null
    const cookies = raw.map(vaultCookieFrom).filter((c): c is VaultCookie => c !== null)
    const known = seen.get(browserId)
    const inJar = new Set(jar.cookies.map(cookieKey))
    const fresh = known
      ? cookies.filter((c) => known.get(cookieKey(c)) !== c.value)
      : cookies.filter((c) => !inJar.has(cookieKey(c)))
    remember(browserId, cookies)
    if (fresh.length === 0) return 0
    give(browserId, fresh)
    return fresh.length
  }

  let sweeping = false
  const sweep = async (): Promise<{ offered: number; reached: number }> => {
    if (sweeping) return { offered: 0, reached: 0 }
    sweeping = true
    try {
      const before = jar.localVersion
      let offered = 0
      const live = new Set(deps.liveCards())
      for (const id of live) {
        if (!deps.ownsCard(id)) continue
        const card = deps.live(id)
        if (!card?.getCookies) continue
        try { offered += offer(id, await card.getCookies()) ?? 0 } catch { /* a card closing: next sweep */ }
      }
      // A card gone is forgotten: when it comes back it starts again from a first look.
      for (const id of [...seen.keys()]) if (!live.has(id)) seen.delete(id)
      return { offered, reached: jar.localVersion === before ? 0 : await reachLive(null) }
    } finally {
      sweeping = false
    }
  }

  return {
    offer,
    reach: reachLive,
    sweep,
    lacking: (browserId, have) => (deps.ownsCard(browserId) ? takeFromJar(have, jar.cookies, now()).filter((c) => c.partitionKey === undefined) : []),
    keeper: (vault) => ({
      load(browserId) {
        const kept = vault.load(browserId)
        if (!deps.ownsCard(browserId)) return kept
        const own: readonly VaultCookie[] = kept ?? []
        const lacking = takeFromJar(own, jar.cookies, now())
        return lacking.length === 0 ? kept : [...own, ...lacking]
      },
      save(browserId, cookies) {
        const saved = vault.save(browserId, cookies)
        offer(browserId, cookies)
        seen.delete(browserId)
        return saved
      }
    }),
    give,
    async spreadFrom(browserId) {
      const card = deps.live(browserId)
      if (!deps.ownsCard(browserId) || !card?.getCookies) return { given: 0, reached: 0 }
      const given = give(browserId, await card.getCookies()) ?? 0
      return { given, reached: await reachLive(browserId) }
    },
    state: () => jar,
    async adopt(next) {
      // A card gave while the sync ran: keep what it gave on top, still to be pushed.
      const moved = jar.localVersion !== next.localVersion
      keep(moved ? { ...next, cookies: giveToJar(next.cookies, jar.cookies, now()), localVersion: jar.localVersion } : next)
      return reachLive(null)
    }
  }
}
