/**
 * THE GATE (0.6.0): one proof, twelve hours, every machine.
 *
 * Signed in, the console knows the account's machines by name. To see inside
 * any of them this browser holds a twelve-hour pass bound to its key (the
 * "device pass", `cr_grant`); each machine's door lets it in on that pass
 * (account-pair-client.ts · enterWithGrant).
 *
 * ONE SIGN-IN (owner 2026-12-04, verbatim): "在auth.cookrew.dev登录后，
 * console.cookrew.dev就不必再登了，再次需要登录也是跳转到auth页面登录的。" The pass
 * comes back with the sign-in itself (console-session.ts · complete), so
 * a fresh sign-in opens Devices with nothing more. And this page never asks for
 * a proof of its own: no passkey here, no password here, no banner. When no
 * pass is held (the twelve hours ran out, or the sign-in proved neither) the
 * page goes to auth.cookrew.dev on its own, where the proof is made, and comes
 * back with the pass to the page it was on.
 *
 * WHEN IT DOES NOT GO ON ITS OWN, and says why instead, with one way there:
 *   - a trip just came back without the pass (cancelled, refused), or one was
 *     started a moment ago in this tab: a page that bounced again would be a loop;
 *   - the account has neither a password nor a passkey: there is nothing to
 *     prove it with at auth.cookrew.dev either;
 *   - the page needs no machine (an invite): it goes once the person does.
 */
import { GRANT_MARGIN_MS, type DeviceGrant, type GrantOptions } from '../../../shared/account-pair'
import { grantOptions, heldGrant, readGrant, type GrantStore, type Http } from '../account-pair-client'
import type { KeyValue, StartResult } from './console-session'

export const GATE_COPY = {
  needsPassword: 'This account has no password and no passkey yet. Add one in Account & security, then come back.',
  unreachable: 'Cookrew’s registry is not answering. Try again in a moment.',
  noKey: 'This browser has no key for Cookrew. Sign in again.',
  notThisBrowser: 'That was confirmed for another browser. Try again here.',
  /** A trip was made a moment ago, and the page is back without the pass. */
  again: 'Your machines open once you sign in again at auth.cookrew.dev.'
} as const

/**
 * `away`: on its way to auth.cookrew.dev for the pass. `closed`: no pass, and the
 * page stays, saying why (`line`); `canSignIn` when the way there is open.
 */
export type GateState =
  | { readonly status: 'unknown' }
  | { readonly status: 'away' }
  | { readonly status: 'closed'; readonly line: string | null; readonly busy: boolean; readonly canSignIn: boolean }
  | { readonly status: 'open'; readonly until: number }

export interface GateDeps {
  /** The registry's API, with the console's session. */
  readonly registry: Http
  /** This browser's device id, or null when it has no key. */
  readonly deviceId: () => Promise<string | null>
  readonly grants: GrantStore
  /** To auth.cookrew.dev for the pass, coming back to `returnTo` (console-session.ts · passElsewhere). Leaves this page. */
  readonly elsewhere: (returnTo: string) => Promise<StartResult>
  /** Where the page is now: what the trip comes back to. */
  readonly returnTo: () => string
  /** May the page leave for the pass now: only where machines are what the page is for. */
  readonly mayLeave: () => boolean
  /** Lives for the tab: when this tab last left for the pass. */
  readonly trips: KeyValue
  readonly now?: () => number
}

export interface ConsoleGate {
  get(): GateState
  subscribe(listener: () => void): () => void
  /** Is a pass held for this browser's key; if not, go to auth.cookrew.dev for one (or say why not). */
  check(): Promise<void>
  /** The person pressed the one way: auth.cookrew.dev, now. */
  signIn(): Promise<void>
  /** A pass that came back from the auth host. */
  took(grant: DeviceGrant): Promise<void>
  /** A trip for the pass came back without it: said, and not made again on its own. */
  declined(message: string | null): void
  /** Signed out: no pass, and nothing known. */
  forget(): void
}

export const TRIP_KEY = 'cr_console_gate_trip'
/** A trip started this recently in this tab, and the page is back without the pass: it does not bounce again. */
export const TRIP_QUIET_MS = 60_000

export function createConsoleGate(deps: GateDeps): ConsoleGate {
  const now = deps.now ?? Date.now
  const listeners = new Set<() => void>()
  let state: GateState = { status: 'unknown' }
  let closing: ReturnType<typeof setTimeout> | null = null
  /** A trip came back without the pass: why, said, until a pass or a sign-out. */
  let declinedWith: string | null | undefined

  /** Bumped by `forget`: a check that was out when the person signed out opens nothing. */
  let generation = 0
  /**
   * A PHONE PAIRED WITH A CODE (console-pair.ts) needs no proof: the computer that showed the code kept
   * it, and the registry hands it a pass whenever it asks (v2-device-grant.ts · issuePhoneGrant).
   * Asked first; once refused (any other browser) it is not asked again until a sign-out.
   */
  let notPairedPhone = false
  const pairedPass = async (): Promise<DeviceGrant | null> => {
    if (notPairedPhone) return null
    const answer = await deps.registry.post('/v2/me/device-grant/phone', {}).catch(() => null)
    if (answer === null) return null
    const grant = answer.status === 201 ? readGrant(answer.body) : null
    if (grant === null && answer.status === 403) notPairedPhone = true
    return grant
  }

  const set = (next: GateState): void => {
    if (JSON.stringify(next) === JSON.stringify(state)) return
    state = next
    for (const listener of listeners) listener()
  }

  const closed = (line: string | null, canSignIn = true, busy = false): void => set({ status: 'closed', line, busy, canSignIn })

  const open = (grant: DeviceGrant): void => {
    declinedWith = undefined
    if (closing !== null) clearTimeout(closing)
    closing = setTimeout(() => {
      closing = null
      void check()
    }, Math.max(0, grant.exp - now() - GRANT_MARGIN_MS))
    set({ status: 'open', until: grant.exp })
  }

  const lastTrip = (): number => {
    try {
      const at = Number(deps.trips.getItem(TRIP_KEY))
      return Number.isFinite(at) ? at : 0
    } catch {
      return 0
    }
  }

  /** To auth.cookrew.dev. A trip that cannot start is said, and the button stays. */
  const go = async (mine = generation): Promise<void> => {
    set({ status: 'away' })
    try {
      deps.trips.setItem(TRIP_KEY, String(now()))
    } catch {
      // A tab that keeps nothing cannot tell a bounce from a visit: it goes, as it was asked to.
    }
    const started = await deps.elsewhere(deps.returnTo()).catch((): StartResult => ({ ok: false, message: GATE_COPY.unreachable }))
    if (mine !== generation) return
    if (!started.ok) return closed(started.message)
    // Leaving: should the browser keep this very page (Back), the way must work again soon.
    setTimeout(() => {
      if (mine === generation && state.status === 'away') closed(GATE_COPY.again)
    }, 4_000)
  }

  /** No pass held: go for one, or say why this page stays. */
  const noPass = async (mine: number): Promise<void> => {
    if (declinedWith !== undefined) return closed(declinedWith ?? GATE_COPY.again)
    const options: GrantOptions | null = await grantOptions(deps.registry)
    if (mine !== generation) return
    if (options === null) return closed(GATE_COPY.unreachable)
    if (options.needsPassword) return closed(GATE_COPY.needsPassword, false)
    if (!deps.mayLeave()) return closed(GATE_COPY.again)
    if (now() - lastTrip() < TRIP_QUIET_MS) return closed(GATE_COPY.again)
    await go(mine)
  }

  const check = async (): Promise<void> => {
    const mine = generation
    const deviceId = await deps.deviceId().catch(() => null)
    if (mine !== generation) return
    if (deviceId === null) return closed(GATE_COPY.noKey, false)
    const held = heldGrant(deps, deviceId)
    if (held !== null) return open(held)
    if (closing !== null) clearTimeout(closing)
    closing = null
    const paired = await pairedPass()
    if (mine !== generation) return
    if (paired !== null && paired.deviceId === deviceId) {
      deps.grants.write(paired)
      return open(paired)
    }
    await noPass(mine)
  }

  return {
    get: () => state,
    subscribe: (listener) => {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
    check,
    signIn: async () => {
      if (state.status === 'open' || state.status === 'away' || (state.status === 'closed' && (state.busy || !state.canSignIn))) return
      await go()
    },
    took: async (grant) => {
      const deviceId = await deps.deviceId().catch(() => null)
      if (deviceId === null || grant.deviceId !== deviceId) {
        declinedWith = GATE_COPY.notThisBrowser
        if (state.status !== 'open') closed(GATE_COPY.notThisBrowser)
        return
      }
      deps.grants.write(grant)
      await check()
    },
    declined: (message) => {
      declinedWith = message
    },
    forget: () => {
      generation += 1
      notPairedPhone = false
      declinedWith = undefined
      if (closing !== null) clearTimeout(closing)
      closing = null
      deps.grants.clear()
      set({ status: 'unknown' })
    }
  }
}
