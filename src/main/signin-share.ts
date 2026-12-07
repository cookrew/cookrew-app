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
 *
 * A card of a workspace served to someone else is never part of it.
 */

import type { HeadlessCookie } from './headless-chrome'
import type { CardCookieKeeper } from './headless-browser-manager'
import { cookieParamFor, type VaultCookie } from './card-cookie-shape'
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
        reached += 1
      } catch (error) {
        log(`[cookrew] sign-in jar: card ${id} did not take the shared sign-ins (${error instanceof Error ? error.message : 'error'})`)
      }
    }
    return reached
  }

  return {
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
        give(browserId, cookies)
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
