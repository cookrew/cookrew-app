import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createConsoleGate, GATE_COPY, TRIP_KEY, TRIP_QUIET_MS, type GateDeps } from '../src/renderer/src/console/console-gate'
import { storageGrants, type Http } from '../src/renderer/src/account-pair-client'
import type { GrantOptions } from '../src/shared/account-pair'
import { memory } from './support/console-client'

/**
 * THE GATE: one pass, twelve hours, every machine — and no proof on this page
 * (owner 2026-12-04: one sign-in, at auth.cookrew.dev). With no pass held the
 * page goes to auth.cookrew.dev for one, coming back to where it was; it stays
 * only when going would bounce or could not help, and then offers that one way.
 */

const DEVICE = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd'
const HOUR = 3_600_000
let clock = 1_800_000_000_000

const options = (over: Partial<GrantOptions> = {}): GrantOptions => ({
  methods: { password: true, passkey: true },
  needsPassword: false,
  passkey: { challenge: 'AAAA', rpId: 'cookrew.dev', timeout: 60_000, userVerification: 'required', allowCredentials: [{ type: 'public-key', id: 'AQID' }] },
  ...over
})

interface World {
  deps: GateDeps
  posts: { path: string; body: unknown }[]
  stored: ReturnType<typeof memory>
  tab: ReturnType<typeof memory>
  /** Where the page went for the pass, as the return address it named. */
  trips: string[]
  route: { at: string; leave: boolean }
}

const world = (over: { options?: GrantOptions | null; phonePass?: () => { status: number; body: unknown }; start?: () => { ok: true } | { ok: false; message: string } } = {}): World => {
  const posts: World['posts'] = []
  const stored = memory()
  const tab = memory()
  const trips: string[] = []
  const route = { at: '/d/abc', leave: true }
  const registry: Http = {
    get: async () => ({ status: 404, body: null }),
    post: async (path, body) => {
      posts.push({ path, body })
      if (path.endsWith('/options')) return over.options === null ? { status: 0, body: null } : { status: 200, body: over.options ?? options() }
      // Not a paired phone unless the test says so (v2-device-grant.ts · issuePhoneGrant).
      if (path === '/v2/me/device-grant/phone') return over.phonePass?.() ?? { status: 403, body: { error: 'not_phone' } }
      return { status: 404, body: null }
    }
  }
  return {
    posts,
    stored,
    tab,
    trips,
    route,
    deps: {
      registry,
      deviceId: async () => DEVICE,
      grants: storageGrants(stored),
      elsewhere: async (returnTo) => {
        trips.push(returnTo)
        return over.start?.() ?? { ok: true }
      },
      returnTo: () => route.at,
      mayLeave: () => route.leave,
      trips: tab,
      now: () => clock
    }
  }
}

const hold = (w: World, grant: { grant: string; exp: number; deviceId: string }): void => w.stored.setItem('cr_grant', JSON.stringify(grant))

beforeEach(() => {
  vi.useFakeTimers()
  clock = 1_800_000_000_000
})
afterEach(() => vi.useRealTimers())

describe('no pass held', () => {
  it('goes to auth.cookrew.dev for one, coming back to the page it is on: no banner, no proof asked here', async () => {
    const w = world()
    const gate = createConsoleGate(w.deps)
    expect(gate.get().status).toBe('unknown')
    await gate.check()
    expect(gate.get()).toEqual({ status: 'away' })
    expect(w.trips).toEqual(['/d/abc'])
    // Nothing on this page proves anything: no passkey, no password, ever sent from here.
    expect(w.posts.map((p) => p.path)).not.toContain('/v2/me/device-grant')
    expect(Object.keys(gate)).not.toContain('withPasskey')
  })

  it('an account with neither a password nor a passkey is told where to add one, and not sent where it cannot prove anything', async () => {
    const w = world({ options: options({ methods: { password: false, passkey: false }, needsPassword: true, passkey: null }) })
    const gate = createConsoleGate(w.deps)
    await gate.check()
    expect(gate.get()).toEqual({ status: 'closed', line: GATE_COPY.needsPassword, busy: false, canSignIn: false })
    expect(w.trips).toEqual([])
  })

  it('a registry that does not answer is said plainly, and the way there stays', async () => {
    const w = world({ options: null })
    const gate = createConsoleGate(w.deps)
    await gate.check()
    expect(gate.get()).toEqual({ status: 'closed', line: GATE_COPY.unreachable, busy: false, canSignIn: true })
    expect(w.trips).toEqual([])
  })

  it('a trip that could not start says why, and the button takes the person there when pressed', async () => {
    let fails = true
    const w = world({ start: () => (fails ? { ok: false, message: 'Sign-in could not start.' } : { ok: true }) })
    const gate = createConsoleGate(w.deps)
    await gate.check()
    expect(gate.get()).toMatchObject({ status: 'closed', line: 'Sign-in could not start.', canSignIn: true })
    fails = false
    w.tab.removeItem(TRIP_KEY)
    await gate.signIn()
    expect(gate.get()).toEqual({ status: 'away' })
    expect(w.trips).toHaveLength(2)
  })

  it('does not bounce: a trip made a moment ago in this tab is not made again on its own, and the button still goes', async () => {
    const w = world()
    w.tab.setItem(TRIP_KEY, String(clock - 5_000))
    const gate = createConsoleGate(w.deps)
    await gate.check()
    expect(gate.get()).toEqual({ status: 'closed', line: GATE_COPY.again, busy: false, canSignIn: true })
    expect(w.trips).toEqual([])
    await gate.signIn()
    expect(w.trips).toEqual(['/d/abc'])
    // A while later, a page opened in this tab goes on its own again.
    clock += TRIP_QUIET_MS + 1
    const later = createConsoleGate(w.deps)
    await later.check()
    expect(later.get()).toEqual({ status: 'away' })
  })

  it('a trip that came back without the pass is said, and not made again on its own', async () => {
    const w = world()
    const gate = createConsoleGate(w.deps)
    gate.declined('That is not the account password.')
    await gate.check()
    expect(gate.get()).toEqual({ status: 'closed', line: 'That is not the account password.', busy: false, canSignIn: true })
    expect(w.trips).toEqual([])
  })

  it('a page that needs no machine stays where it is', async () => {
    const w = world()
    w.route.leave = false
    const gate = createConsoleGate(w.deps)
    await gate.check()
    expect(gate.get()).toMatchObject({ status: 'closed', canSignIn: true })
    expect(w.trips).toEqual([])
  })
})

describe('a pass already held', () => {
  it('opens the gate without asking anyone anything', async () => {
    const w = world()
    hold(w, { grant: 'held', exp: clock + 6 * HOUR, deviceId: DEVICE })
    const gate = createConsoleGate(w.deps)
    await gate.check()
    expect(gate.get()).toEqual({ status: 'open', until: clock + 6 * HOUR })
    expect(w.posts).toEqual([])
  })

  it('held for another key, or about to end, is no pass: the page goes for one', async () => {
    const w = world()
    hold(w, { grant: 'theirs', exp: clock + 6 * HOUR, deviceId: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee' })
    const gate = createConsoleGate(w.deps)
    await gate.check()
    expect(gate.get().status).toBe('away')
    const w2 = world()
    hold(w2, { grant: 'ending', exp: clock + 30_000, deviceId: DEVICE })
    const gate2 = createConsoleGate(w2.deps)
    await gate2.check()
    expect(gate2.get().status).toBe('away')
  })

  it('when the twelve hours are up with the page still open, the page goes for a new one', async () => {
    const w = world()
    hold(w, { grant: 'held', exp: clock + 12 * HOUR, deviceId: DEVICE })
    const gate = createConsoleGate(w.deps)
    await gate.check()
    expect(gate.get().status).toBe('open')
    clock += 12 * HOUR
    await vi.advanceTimersByTimeAsync(12 * HOUR)
    // Gone for a new one; a page the browser kept (Back) offers the way again rather than bouncing.
    expect(w.trips).toEqual(['/d/abc'])
    expect(gate.get()).toEqual({ status: 'closed', line: GATE_COPY.again, busy: false, canSignIn: true })
  })

  it('a pass that comes back from the auth host opens the gate, if it is for this browser’s key', async () => {
    const w = world()
    const gate = createConsoleGate(w.deps)
    await gate.took({ grant: 'other', exp: clock + 12 * HOUR, deviceId: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee' })
    expect(gate.get()).toMatchObject({ status: 'closed', line: GATE_COPY.notThisBrowser })
    await gate.took({ grant: 'mine', exp: clock + 12 * HOUR, deviceId: DEVICE })
    expect(gate.get()).toEqual({ status: 'open', until: clock + 12 * HOUR })
  })

  it('is let go of on sign-out', async () => {
    const w = world()
    hold(w, { grant: 'held', exp: clock + 6 * HOUR, deviceId: DEVICE })
    const gate = createConsoleGate(w.deps)
    await gate.check()
    gate.forget()
    expect(gate.get()).toEqual({ status: 'unknown' })
    expect(w.stored.getItem('cr_grant')).toBeNull()
  })
})

describe('a phone paired with a code (console-pair.ts)', () => {
  it('opens with no proof and no trip: the computer that showed the code kept it', async () => {
    const w = world({ phonePass: () => ({ status: 201, body: { grant: 'phone', exp: clock + 12 * HOUR, deviceId: DEVICE } }) })
    const gate = createConsoleGate(w.deps)
    await gate.check()
    expect(gate.get()).toEqual({ status: 'open', until: clock + 12 * HOUR })
    expect(w.trips).toEqual([])
  })

  it('takes no pass made for another device', async () => {
    const w = world({ phonePass: () => ({ status: 201, body: { grant: 'phone', exp: clock + 12 * HOUR, deviceId: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee' } }) })
    const gate = createConsoleGate(w.deps)
    await gate.check()
    expect(gate.get().status).toBe('away')
  })
})
