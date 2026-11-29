import { describe, expect, it } from 'vitest'
import { randomUUID } from 'node:crypto'
import type { CanvasCredential } from '../src/main/canvas-link'
import { createRelayPassCache, ROTATE_AT, REFRESH_AT, RENEW_AT, USABLE_UNTIL, type LinePassIdentity, type PassAsk } from '../src/main/relay-pass-line-cache'
import {
  FAILED_DIALS_BEFORE_DISCARD,
  RENEW_REFUSED_RETRY_MS,
  TICK_MS,
  createRelayPassLine,
  type PassLineHandle,
  type RenewAnswer,
  type RenewCall
} from '../src/main/relay-pass-line'
import { DEVICE, NODE, ORIGIN, REGISTRY_NOW, TTL, USERNAME, answer, linePassClaims, manualTime, passBody, settle, tokenOf } from './support/relay-pass-line-kit'

/**
 * THE SECOND LINE, HELD ON PASSES THAT RUN OUT.
 *
 * The line itself is canvas-link, unchanged; this is what decides which pass
 * it dials with and how it outlives each one. A relay pass lives ten minutes
 * and the relay ends a line held on one shortly after (relay/src/canvas.ts ·
 * recheck). A relay that can renews it IN PLACE (POST /v2/canvas/link/<dev>/pass):
 * the same line, the same exchanges, a later end. Every way that can fail
 * comes back to the redial — the only renewal an older relay knows, and the
 * one that cuts whatever rides the line — chosen early when nothing rides it
 * and at the last safe moment when something does.
 */

const ME: LinePassIdentity = { username: USERNAME, deviceId: DEVICE }
const LOCAL = Date.parse('2026-11-28T03:00:00Z')
const RENEW_URL = `${ORIGIN}/v2/canvas/link/${DEVICE}/pass`
/** The registry moving the node to another address (its allow-list changed). */
const MOVED = 'https://edge-hk-2.example.net'

const claimsOf = (token: string): Record<string, unknown> =>
  JSON.parse(Buffer.from(token.split('.')[0], 'base64url').toString('utf8')) as Record<string, unknown>

/** What a relay that renews answers: applied, at the new pass's own exp. */
const applied = (call: RenewCall): RenewAnswer => ({ ok: true, status: 200, retryAfterMs: null, exp: claimsOf(call.pass).exp as number })
const status = (code: number, retryAfterMs: number | null = null): RenewAnswer => ({ ok: true, status: code, retryAfterMs, exp: null })
const lost: RenewAnswer = { ok: false }

/** canvas-link's behaviour as far as the controller can see it. */
class FakeLine implements PassLineHandle {
  state: 'idle' | 'dialing' | 'held' = 'idle'
  running = false
  dials: string[] = []
  /** Where each dial went: canvas-link reads the origin after the credential, on every dial. */
  dialledAt: string[] = []
  stops = 0
  open = 0
  private changes = new Set<(held: boolean) => void>()
  private drops = new Set<() => void>()
  constructor(
    private readonly credential: () => CanvasCredential | null,
    private readonly origin: () => string
  ) {}

  private end(): void {
    const had = this.state !== 'idle'
    const wasHeld = this.state === 'held'
    this.state = 'idle'
    if (had) this.drops.forEach((l) => l())
    if (wasHeld) this.changes.forEach((l) => l(false))
  }
  private dial(): void {
    if (!this.running || this.state !== 'idle') return
    const c = this.credential()
    if (c === null) return
    this.dials.push(c.token)
    this.dialledAt.push(this.origin())
    this.state = 'dialing'
  }
  /** The relay sent `ready`. */
  accept(): void {
    this.state = 'held'
    this.changes.forEach((l) => l(true))
  }
  /** The relay refused the dial, or ended the line. */
  cut(): void {
    this.end()
  }
  readonly bridge = { open: (): number => this.open }
  readonly link = {
    start: (): void => {
      if (this.running) return
      this.running = true
      this.dial()
    },
    stop: (): void => {
      this.running = false
      this.stops += 1
      this.end()
    },
    refresh: (): void => {
      if (!this.running) return
      if (this.credential() === null) {
        this.end()
        return
      }
      this.dial()
    },
    held: (): boolean => this.state === 'held',
    name: (): string | null => (this.state === 'held' ? `@${USERNAME}/desktop/${DEVICE}` : null),
    onChange: (l: (held: boolean) => void): (() => void) => {
      this.changes.add(l)
      return () => void this.changes.delete(l)
    },
    onDrop: (l: () => void): (() => void) => {
      this.drops.add(l)
      return () => void this.drops.delete(l)
    }
  }
}

type Renewer = (call: RenewCall, n: number) => RenewAnswer | Promise<RenewAnswer>

interface Rig {
  line: FakeLine
  time: ReturnType<typeof manualTime>
  asked: () => number
  passes: string[]
  renewCalls: RenewCall[]
  control: ReturnType<typeof createRelayPassLine>
  setEnabled: (on: boolean) => void
  setWho: (who: LinePassIdentity | null) => void
  setRegistryUp: (up: boolean) => void
  /** A new sign-in: every pass minted from now on is of another sitting. */
  newSitting: () => void
  renewWith: (fn: Renewer) => void
  logs: string[]
}

interface RigOptions {
  /** The origin the registry names with the nth pass it mints (from 1). */
  readonly originFor?: (n: number) => string
  readonly allowLoopbackOrigin?: boolean
  readonly renew?: Renewer
}

const rig = (options: RigOptions = {}): Rig => {
  const time = manualTime(LOCAL)
  const originFor = options.originFor ?? ((): string => ORIGIN)
  let enabled = true
  let who: LinePassIdentity | null = ME
  let up = true
  let asks = 0
  let sid = randomUUID()
  let renewer: Renewer = options.renew ?? applied
  const passes: string[] = []
  const renewCalls: RenewCall[] = []
  const logs: string[] = []
  // As the registry mints: one sitting per sign-in, and each pass ending later than the last.
  const ask: PassAsk = async () => {
    asks += 1
    if (!up) return { ok: false, reason: 'offline' }
    const iat = REGISTRY_NOW + (time.now() - LOCAL)
    const claims = linePassClaims({ sub: who?.username ?? USERNAME, sid, iat, exp: iat + TTL })
    const body = passBody(claims, { origin: originFor(asks) })
    passes.push(String(body.pass))
    return { ok: true, response: answer(201, body) }
  }
  const cache = createRelayPassCache({
    node: NODE,
    ask,
    identity: () => who,
    now: time.now,
    random: () => 1,
    ...(options.allowLoopbackOrigin === undefined ? {} : { allowLoopbackOrigin: options.allowLoopbackOrigin })
  })
  let line: FakeLine | null = null
  const control = createRelayPassLine({
    node: NODE,
    cache,
    identity: () => who,
    enabled: () => enabled,
    build: (origin, credential) => {
      line = new FakeLine(credential, origin)
      return line
    },
    renew: async (call) => {
      renewCalls.push(call)
      return renewer(call, renewCalls.length)
    },
    now: time.now,
    schedule: time.schedule,
    log: (m) => logs.push(m)
  })
  return {
    get line() {
      if (line === null) throw new Error('no line built')
      return line
    },
    time,
    asked: () => asks,
    passes,
    renewCalls,
    control,
    setEnabled: (on) => void (enabled = on),
    setWho: (next) => void (who = next),
    setRegistryUp: (next) => void (up = next),
    newSitting: () => void (sid = randomUUID()),
    renewWith: (fn) => void (renewer = fn),
    logs
  }
}

/** Start, let the first pass arrive, and let the relay accept the line. */
const heldRig = async (options: RigOptions = {}): Promise<Rig> => {
  const r = rig(options)
  r.control.start()
  await settle()
  expect(r.line.dials).toHaveLength(1)
  r.line.accept()
  return r
}

/** Move the clock tick by tick, letting every answer land between ticks, as a real clock would. */
const run = async (r: Rig, ms: number): Promise<void> => {
  for (let done = 0; done < ms; done += TICK_MS) {
    r.time.advance(Math.min(TICK_MS, ms - done))
    await settle()
  }
}

/** To this fraction of the first pass's life, measured from when it arrived. */
const runTo = async (r: Rig, fraction: number): Promise<void> => run(r, LOCAL + TTL * fraction - r.time.now())

describe('the origin it dials', () => {
  it('is the one the registry named with the pass, and no other', async () => {
    const r = await heldRig()
    expect(r.line.dialledAt).toEqual([ORIGIN])
    // A redial after a blip goes to the same place, on the same pass.
    r.line.cut()
    r.line.link.refresh()
    expect(r.line.dialledAt).toEqual([ORIGIN, ORIGIN])
  })

  it.each([
    ['plain http', 'http://edge-hk.example.net'],
    ['a path', 'https://edge-hk.example.net/relay'],
    ['credentials', 'https://u:p@edge-hk.example.net'],
    ['loopback, uninvited', 'http://127.0.0.1:9000']
  ])('is no line at all when the registry names %s (fail closed)', async (_why, origin) => {
    const r = rig({ originFor: () => origin })
    r.control.start()
    await settle()
    expect(r.asked()).toBe(1)
    expect(r.line.dials).toHaveLength(0)
    expect(r.control.status()).toMatchObject({ held: false, origin: null, pass: { lastRefusal: 'unreadable:origin' } })
  })

  it('takes loopback only when a test builds the cache to', async () => {
    const r = rig({ originFor: () => 'http://127.0.0.1:9000', allowLoopbackOrigin: true })
    r.control.start()
    await settle()
    expect(r.line.dialledAt).toEqual(['http://127.0.0.1:9000'])
  })

  it('a next pass at another address is a redial there, never a renewal sent to either', async () => {
    const r = await heldRig({ originFor: (n) => (n === 1 ? ORIGIN : MOVED) })
    r.line.open = 1
    await runTo(r, RENEW_AT)
    await run(r, 2 * TICK_MS)
    expect(r.renewCalls).toHaveLength(0)
    expect(r.line.stops).toBe(1)
    expect(r.line.dials).toEqual([r.passes[0], r.passes[1]])
    expect(r.line.dialledAt).toEqual([ORIGIN, MOVED])
    expect(r.control.status().renewal).toBe('moved')
  })
})

describe('dialling', () => {
  it('asks for a pass first and dials with that pass, never anything else', async () => {
    const r = rig()
    r.control.start()
    // Nothing to dial with yet: the line waits rather than dialling empty-handed.
    expect(r.line.dials).toHaveLength(0)
    await settle()
    expect(r.asked()).toBe(1)
    expect(r.line.dials).toEqual([r.passes[0]])
  })

  it('is no line at all while it is off, and asks for nothing', async () => {
    const r = rig()
    r.setEnabled(false)
    r.control.start()
    await settle()
    r.time.advance(TICK_MS * 10)
    await settle()
    expect(r.asked()).toBe(0)
    expect(r.line.dials).toHaveLength(0)
  })

  it('takes the line down when it is switched off, and brings it back when it is on', async () => {
    const r = await heldRig()
    r.setEnabled(false)
    r.control.refresh()
    expect(r.line.link.held()).toBe(false)
    r.setEnabled(true)
    r.control.refresh()
    await settle()
    expect(r.line.dials).toHaveLength(2)
  })

  it('stops whole: no line, no clock', async () => {
    const r = await heldRig()
    r.control.stop()
    expect(r.line.link.held()).toBe(false)
    const asked = r.asked()
    r.time.advance(TTL * 3)
    await settle()
    expect(r.asked()).toBe(asked)
    expect(r.line.dials).toHaveLength(1)
    expect(r.renewCalls).toHaveLength(0)
  })
})

describe('renewing in place', () => {
  it('fetches the next pass ahead of time, without touching the line', async () => {
    const r = await heldRig()
    r.line.open = 1
    await runTo(r, REFRESH_AT)
    await run(r, TICK_MS)
    expect(r.asked()).toBe(2)
    expect(r.renewCalls).toHaveLength(0)
    expect(r.line.stops).toBe(0)
    expect(r.line.link.held()).toBe(true)
  })

  it('asks the relay nothing before its renewal moment, and does not redial an idle line it can renew', async () => {
    const r = await heldRig()
    r.line.open = 0
    await runTo(r, RENEW_AT - 0.005)
    expect(r.asked()).toBe(2)
    expect(r.renewCalls).toHaveLength(0)
    expect(r.line.stops).toBe(0)
  })

  it('renews onto the next pass without dropping the line or what rides it', async () => {
    const r = await heldRig()
    r.line.open = 2
    await runTo(r, RENEW_AT)
    await run(r, 2 * TICK_MS)
    expect(r.renewCalls).toHaveLength(1)
    const [call] = r.renewCalls
    // To the line's own relay, on its own path, with the pass it stands on and the next one: never the session.
    expect(call.url).toBe(RENEW_URL)
    expect(call.bearer).toBe(r.passes[0])
    expect(call.pass).toBe(r.passes[1])
    for (const token of [call.bearer, call.pass]) expect(claimsOf(token)).toMatchObject({ scope: 'relay', role: 'line', aud: `relay:${NODE}` })
    expect(r.line.stops).toBe(0)
    expect(r.line.link.held()).toBe(true)
    expect(r.control.status()).toMatchObject({ renewals: 1, rotations: 0 })
    // Long past the first pass's forced redial, nothing has been dropped.
    await runTo(r, ROTATE_AT + 0.05)
    expect(r.line.stops).toBe(0)
    // And a redial after a blip goes on the pass the line was renewed onto.
    r.line.cut()
    r.line.link.refresh()
    expect(r.line.dials).toEqual([r.passes[0], r.passes[1]])
  })

  it('renews again and again: the line outlives many passes', async () => {
    const r = await heldRig()
    r.line.open = 1
    await run(r, TTL * 4)
    expect(r.control.status().renewals).toBeGreaterThanOrEqual(4)
    expect(r.line.stops).toBe(0)
    expect(r.line.dials).toHaveLength(1)
    // Each renewal shows the pass the one before it took the line onto.
    r.renewCalls.slice(1).forEach((call, i) => expect(call.bearer).toBe(r.renewCalls[i].pass))
  })

  it('repeats the very same request when an answer is lost, and takes the pass when one lands', async () => {
    const r = await heldRig({ renew: (call, n) => (n <= 2 ? lost : applied(call)) })
    r.line.open = 1
    await runTo(r, RENEW_AT)
    await run(r, 60_000)
    expect(r.renewCalls.length).toBeGreaterThanOrEqual(3)
    const [first] = r.renewCalls
    expect(r.renewCalls.every((c) => c.bearer === first.bearer && c.pass === first.pass)).toBe(true)
    expect(r.control.status().renewals).toBe(1)
    expect(r.line.stops).toBe(0)
  })

  it('429: waits as long as it is told, then repeats the same request', async () => {
    const r = await heldRig({ renew: (call, n) => (n === 1 ? status(429, 20_000) : applied(call)) })
    r.line.open = 1
    await runTo(r, RENEW_AT)
    await run(r, 2 * TICK_MS)
    // Asked at the renewal moment, told 20 s: not again at +15 s, again by +25 s.
    expect(r.renewCalls).toHaveLength(1)
    await run(r, 5_000)
    expect(r.renewCalls).toHaveLength(1)
    await run(r, 10_000)
    expect(r.renewCalls).toHaveLength(2)
    expect(r.renewCalls[1]).toEqual(r.renewCalls[0])
    expect(r.control.status().renewals).toBe(1)
  })

  it('403: the line stands; a new pass is minted and offered after the relay’s wait', async () => {
    const r = await heldRig({ renew: (call, n) => (n === 1 ? status(403) : applied(call)) })
    r.line.open = 1
    await runTo(r, RENEW_AT)
    await run(r, 2 * TICK_MS)
    expect(r.renewCalls).toHaveLength(1)
    const refused = r.renewCalls[0].pass
    await run(r, RENEW_REFUSED_RETRY_MS - 3 * TICK_MS)
    expect(r.renewCalls).toHaveLength(1)
    // The refused pass is let go and another is minted in its place.
    expect(r.passes.length).toBe(3)
    await run(r, 3 * TICK_MS)
    expect(r.renewCalls).toHaveLength(2)
    expect(r.renewCalls[1].bearer).toBe(r.passes[0])
    expect(r.renewCalls[1].pass).not.toBe(refused)
    expect(r.renewCalls[1].pass).toBe(r.passes[2])
    expect(r.line.stops).toBe(0)
    expect(r.control.status().renewals).toBe(1)
  })

  it.each([401, 409])('%i: the relay does not know this line on this pass, so it is redialled onto the fresh one at once', async (code) => {
    const r = await heldRig({ renew: () => status(code) })
    r.line.open = 1
    await runTo(r, RENEW_AT)
    await run(r, 2 * TICK_MS)
    expect(r.renewCalls).toHaveLength(1)
    expect(r.line.stops).toBe(1)
    expect(r.line.dials).toEqual([r.passes[0], r.passes[1]])
    expect(r.control.status()).toMatchObject({ renewals: 0, rotations: 1 })
  })

  it('a sign-in that changed is redialled, and never offered to the relay as a renewal', async () => {
    const r = await heldRig()
    r.line.open = 1
    r.newSitting()
    await runTo(r, RENEW_AT)
    await run(r, 2 * TICK_MS)
    expect(r.renewCalls).toHaveLength(0)
    expect(r.line.stops).toBe(1)
    expect(r.line.dials).toEqual([r.passes[0], r.passes[1]])
  })

  it('does not believe a 200 that names another exp: the line keeps its pass and is redialled before it runs out', async () => {
    const r = await heldRig({ renew: () => ({ ok: true, status: 200, retryAfterMs: null, exp: 123 }) })
    r.line.open = 1
    await runTo(r, ROTATE_AT - 0.01)
    expect(r.renewCalls.length).toBeGreaterThanOrEqual(1)
    expect(r.control.status().renewals).toBe(0)
    expect(r.line.stops).toBe(0)
    await runTo(r, ROTATE_AT + 0.01)
    expect(r.line.stops).toBe(1)
    expect(r.line.dials).toEqual([r.passes[0], r.passes[1]])
  })

  it('a relay that never answers a renewal: redialled at the last safe moment (the fallback)', async () => {
    const r = await heldRig({ renew: () => lost })
    r.line.open = 3
    await runTo(r, ROTATE_AT - 0.01)
    expect(r.renewCalls.length).toBeGreaterThanOrEqual(2)
    expect(r.line.stops).toBe(0)
    await runTo(r, ROTATE_AT + 0.01)
    expect(r.line.stops).toBe(1)
    expect(r.logs.join('\n')).toMatch(/3 exchanges/)
  })
})

describe('a relay that cannot renew (404)', () => {
  it('redials onto the new pass early when nothing is riding the line, and asks it nothing more', async () => {
    const r = await heldRig({ renew: () => status(404) })
    r.line.open = 0
    await runTo(r, RENEW_AT)
    await run(r, 2 * TICK_MS)
    expect(r.renewCalls).toHaveLength(1)
    expect(r.line.stops).toBe(1)
    expect(r.line.dials).toEqual([r.passes[0], r.passes[1]])
    expect(r.control.status().rotations).toBe(1)
  })

  it('waits while exchanges ride the line, then redials at the last safe moment and says what it cut', async () => {
    const r = await heldRig({ renew: () => status(404) })
    r.line.open = 3
    await runTo(r, ROTATE_AT - 0.01)
    expect(r.renewCalls).toHaveLength(1)
    expect(r.line.stops).toBe(0)
    await runTo(r, ROTATE_AT + 0.01)
    expect(r.line.stops).toBe(1)
    expect(r.line.dials).toEqual([r.passes[0], r.passes[1]])
    expect(r.logs.join('\n')).toMatch(/3 exchanges/)
  })
})

describe('when no pass can be had', () => {
  it('keeps a line it cannot renew until the relay ends it, then holds none (fail closed)', async () => {
    const r = await heldRig()
    r.setRegistryUp(false)
    r.time.advance(TTL * ROTATE_AT + TICK_MS)
    await settle()
    // No fresh pass: nothing to renew or rotate onto, and the line it has is left to the relay.
    expect(r.renewCalls).toHaveLength(0)
    expect(r.line.stops).toBe(0)
    expect(r.line.link.held()).toBe(true)
    r.time.advance(TTL)
    await settle()
    r.line.cut()
    r.line.link.refresh()
    await settle()
    expect(r.line.dials).toHaveLength(1)
    expect(r.control.status().held).toBe(false)
    // And when the registry answers again, the line comes back on a new pass.
    r.setRegistryUp(true)
    r.time.advance(10 * 60_000)
    await settle()
    expect(r.line.dials).toHaveLength(2)
    expect(r.line.dials[1]).toBe(r.passes[r.passes.length - 1])
  })

  it('never dials on a pass past its last dial moment', async () => {
    const r = await heldRig()
    r.setRegistryUp(false)
    r.time.advance(TTL * USABLE_UNTIL + TICK_MS)
    await settle()
    r.line.cut()
    r.line.link.refresh()
    expect(r.line.dials).toHaveLength(1)
  })

  it('gives up a pass the relay keeps refusing, and fetches another', async () => {
    const r = rig()
    r.control.start()
    await settle()
    for (let i = 0; i < FAILED_DIALS_BEFORE_DISCARD; i += 1) {
      r.line.cut()
      r.line.link.refresh()
      await settle()
    }
    // The discarded pass is not dialled again; the next dial is on a new one.
    expect(new Set(r.line.dials.slice(0, FAILED_DIALS_BEFORE_DISCARD)).size).toBe(1)
    expect(r.asked()).toBe(2)
    expect(r.line.dials[r.line.dials.length - 1]).toBe(r.passes[1])
  })
})

describe('whose line', () => {
  it('starts again for a different account, and never offers the old account’s pass', async () => {
    const r = await heldRig()
    const old = r.passes[0]
    r.setWho({ username: 'other', deviceId: DEVICE })
    r.control.refresh()
    await settle()
    expect(r.line.stops).toBe(1)
    const after = r.line.dials.slice(1)
    expect(after).not.toContain(old)
    expect(after).toEqual([r.passes[1]])
  })

  it('holds no line when there is no account, and renews nothing', async () => {
    const r = await heldRig()
    r.setWho(null)
    r.control.refresh()
    expect(r.line.link.held()).toBe(false)
    await run(r, TTL)
    expect(r.line.dials).toHaveLength(1)
    expect(r.renewCalls).toHaveLength(0)
  })

  it('reports its state without a token in it', async () => {
    const r = await heldRig()
    await runTo(r, RENEW_AT)
    await run(r, 2 * TICK_MS)
    const status = r.control.status()
    expect(status).toMatchObject({ on: true, held: true, node: NODE, rotations: 0, renewals: 1, renewal: 'renewed' })
    const shown = JSON.stringify(status)
    for (const pass of r.passes) expect(shown).not.toContain(pass)
    expect(shown).not.toContain(tokenOf(linePassClaims()).split('.')[1])
  })
})

describe('what the reach card is told (nodes + onChange)', () => {
  it('names its node and the pass’s origin only while the line is held', async () => {
    const r = rig()
    let changes = 0
    r.control.onChange(() => void (changes += 1))
    r.control.start()
    await settle()
    // Dialled, not yet held: nothing to say.
    expect(r.control.nodes()).toEqual([])
    r.line.accept()
    expect(changes).toBe(1)
    expect(r.control.nodes()).toEqual([{ id: NODE, origin: ORIGIN }])
    r.line.cut()
    expect(changes).toBe(2)
    expect(r.control.nodes()).toEqual([])
  })

  it('stops telling once unsubscribed', async () => {
    const r = rig()
    let changes = 0
    const off = r.control.onChange(() => void (changes += 1))
    r.control.start()
    await settle()
    off()
    r.line.accept()
    expect(changes).toBe(0)
  })
})
