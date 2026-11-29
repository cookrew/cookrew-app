import type { CanvasCredential, CanvasLink } from './canvas-link'
import type { HeldLinePass, LinePassIdentity, RelayPassCache, RelayPassCacheStatus } from './relay-pass-line-cache'
import { fetchRenewal, renewPath, renewStep, type RenewAnswer, type RenewTransport } from './relay-pass-line-renew'

export { RENEW_REFUSED_RETRY_MS, type RenewAnswer, type RenewCall, type RenewTransport } from './relay-pass-line-renew'

/**
 * A SECOND LINE, AT A STANDALONE RELAY, HELD ON PASSES THAT RUN OUT.
 *
 * The Mac's own line at the registry (index.ts · canvasRelay) is held on the
 * account session and is not touched by anything here: this is another
 * canvas-relay.ts assembly — its own canvas-link, uplink and bridge — dialled
 * at another origin with another credential. Either can be up while the other
 * is down; a phone that finds no line at one still has the other.
 *
 * THE CREDENTIAL IS A RELAY PASS (relay-pass-line-cache.ts), never the
 * session. canvas-link asks for its credential on every dial and redial; what
 * this answers is the pass the line is on, or the freshest pass held, or null
 * — and null means no dial, which is what every doubt comes to.
 *
 * WHERE IT DIALS IS THE PASS'S. The registry names the node's origin with each
 * pass, and the cache keeps only an exact https origin (relay-pass-line-cache.ts
 * · readRelayOrigin). canvas-link reads its origin after its credential on every
 * dial, and this answers the origin of the very pass it just offered; a
 * renewal goes to the origin of the pass the line stands on. A next pass the
 * registry names at another address is a redial there — never a renewal sent
 * to either host with the other's pass.
 *
 * A PASS LIVES TEN MINUTES AND A LINE FOR HOURS. The relay asks about the pass
 * each line stands on every 15 s and ends the line once it has run out
 * (relay/src/canvas.ts · recheck). So, from RENEW_AT of the pass the line
 * stands on, the line asks its relay to take the next one IN PLACE
 * (relay-pass-line-renew.ts): the same line, and every exchange riding it
 * carries on. Only onto a later pass of the same sitting — the relay takes
 * nothing else — so a pass of another sign-in is a redial, never an ask.
 *
 * THE REDIAL IS THE FALLBACK, AND IT IS NOT SEAMLESS: the line is dropped and
 * dialled again on the newer pass, and whatever rode it ends (canvas-relay.ts ·
 * onDrop → bridge.reset). It is taken when the relay cannot renew (404, a
 * relay from before renewals: early when nothing rides the line), when the
 * relay does not know the line on its pass (401/409: at once), and, whatever
 * else came of renewing, at ROTATE_AT at the latest — before the relay ends
 * the line at a moment of its own choosing.
 *
 * A line whose pass cannot be renewed at all (the registry down, refusing, or
 * saying something this Mac will not carry) is left to run until the relay
 * ends it, and then is not dialled again until a pass is had. FAIL CLOSED: no
 * pass, no line; and the original line is the fallback, as it is today.
 *
 * A PASS THE RELAY KEEPS REFUSING AT THE DOOR (FAILED_DIALS_BEFORE_DISCARD
 * dials in a row that never reached `ready`) is let go, so a revoked pass is
 * not redialled until it runs out.
 */

export const TICK_MS = 5_000
export const FAILED_DIALS_BEFORE_DISCARD = 2

/** What the controller needs of a canvas-relay.ts assembly. */
export interface PassLineHandle {
  readonly link: Pick<CanvasLink, 'start' | 'stop' | 'refresh' | 'held' | 'name' | 'onChange' | 'onDrop'>
  readonly bridge: { readonly open: () => number }
}

/**
 * A canvas-relay.ts assembly. `origin` is asked after `credential` on every
 * dial (canvas-link.ts · dial) and answers that pass's origin.
 */
export type PassLineFactory = (origin: () => string, credential: () => CanvasCredential | null) => PassLineHandle

export interface RelayPassLineDeps {
  readonly node: string
  /** Its passes, and with them where the node answers. Loopback only if the cache was built to take it. */
  readonly cache: RelayPassCache
  readonly identity: () => LinePassIdentity | null
  /** The owner's say: the setting, a live session, workspaces reachable. Asked on every dial and tick. */
  readonly enabled: () => boolean
  readonly build: PassLineFactory
  /** How a renewal reaches the relay: fetch, unless a test stands in for it. */
  readonly renew?: RenewTransport
  readonly now?: () => number
  readonly schedule?: (fn: () => void, ms: number) => () => void
  readonly tickMs?: number
  readonly log?: (message: string) => void
}

/** The last thing that came of renewing, for the health line. */
export type RenewalOutcome = 'renewed' | 'lost' | 'busy' | 'refused' | 'redial' | 'not_offered' | 'distrusted' | 'sign_in_changed' | 'moved'

export interface RelayPassLineStatus {
  readonly on: boolean
  readonly held: boolean
  /** Null only in auto mode while the registry lists no node (relay-pass-line-auto.ts). */
  readonly node: string | null
  readonly name: string | null
  /** Where the line is dialled now (the registry's word, with its pass); null with no pass on it. */
  readonly origin: string | null
  /** Redials onto a newer pass: each one ended whatever rode the line. */
  readonly rotations: number
  /** Passes taken in place: nothing rode the line any the worse for it. */
  readonly renewals: number
  readonly renewal: RenewalOutcome | null
  readonly pass: RelayPassCacheStatus
}

export interface RelayPassLine {
  readonly start: () => void
  readonly stop: () => void
  /** The account, the setting or reachability changed: reconsider now. */
  readonly refresh: () => void
  readonly held: () => boolean
  /**
   * The node lines HELD right now, for the reach card (reach.ts): the node and
   * the origin of the pass its line stands on — the registry's word, never a
   * guess. Empty while dialling, refused or down.
   */
  readonly nodes: () => readonly HeldNodeLine[]
  /** Told whenever a line comes up or goes down: the moment to republish the card. */
  readonly onChange: (listener: () => void) => () => void
  readonly status: () => RelayPassLineStatus
}

export interface HeldNodeLine {
  readonly id: string
  readonly origin: string
}

const defaultSchedule = (fn: () => void, ms: number): (() => void) => {
  const handle = setTimeout(fn, ms)
  handle.unref?.()
  return () => clearTimeout(handle)
}

const sameIdentity = (pass: HeldLinePass, who: LinePassIdentity): boolean => pass.username === who.username && pass.deviceId === who.deviceId

/** A pass the line could move to from `from`: another one, of the same identity, ending later. */
const isLater = (next: HeldLinePass | null, from: HeldLinePass): next is HeldLinePass =>
  next !== null && next.jti !== from.jti && sameIdentity(next, from) && next.exp > from.exp

export function createRelayPassLine(deps: RelayPassLineDeps): RelayPassLine {
  const now = deps.now ?? Date.now
  const schedule = deps.schedule ?? defaultSchedule
  const tickMs = deps.tickMs ?? TICK_MS
  const log = deps.log ?? ((): void => undefined)
  const renew = deps.renew ?? fetchRenewal()
  const { cache } = deps

  let running = false
  /** The pass the line is dialled on, or was renewed onto. Kept until the line drops. */
  let offered: HeldLinePass | null = null
  /** `ready` arrived since that dial. */
  let connected = false
  let failedJti: string | null = null
  let failedDials = 0
  let rotations = 0
  let cancelTick: (() => void) | null = null
  // ── renewing in place ──
  let renewing = false
  /** No renewal is asked before this. */
  let renewWaitUntil = 0
  /** A renewal whose answer was lost or deferred: asked again exactly as it was. */
  let renewTo: HeldLinePass | null = null
  /** False once this line's relay answered 404: it has no renewal, so this line is redialled instead. */
  let canRenew = true
  let renewals = 0
  let renewal: RenewalOutcome | null = null

  const who = (): LinePassIdentity | null => (deps.enabled() ? deps.identity() : null)
  /** Set once built; read through here so a factory that asks its credential at once finds a defined world. */
  let built: PassLineHandle | null = null

  /** Ask for a pass if one is due; when it comes and no line is held, dial on it. */
  const kick = (): void => {
    if (!running || who() === null || !cache.due()) return
    void cache.ensure().then(
      (pass) => {
        if (pass !== null && running && built !== null && !built.link.held()) built.link.refresh()
      },
      () => undefined
    )
  }

  /** The pass for a dial: the one the line is on while it is good, else the freshest held. */
  const credential = (): CanvasCredential | null => {
    const identity = running ? who() : null
    if (identity === null) return null
    if (offered !== null && sameIdentity(offered, identity) && now() < offered.usableUntil) {
      return { token: offered.token, deviceId: identity.deviceId }
    }
    const fresh = cache.current()
    if (fresh === null || !sameIdentity(fresh, identity)) {
      kick()
      return null
    }
    offered = fresh
    return { token: fresh.token, deviceId: identity.deviceId }
  }

  /**
   * The origin of the pass credential() just offered. canvas-link never dials
   * without a credential, so the empty answer is never dialled: it is there
   * only so that nothing but a checked origin can ever be.
   */
  const origin = (): string => offered?.origin ?? ''

  built = deps.build(origin, credential)
  const { link, bridge } = built
  const listeners = new Set<() => void>()
  /** After this file's own bookkeeping, so a listener reading nodes() sees the line as it now is. */
  const tell = (): void => {
    for (const listener of [...listeners]) {
      try {
        listener()
      } catch (error) {
        log(`relay pass line: a change listener failed (${error instanceof Error ? error.message : String(error)})`)
      }
    }
  }

  link.onChange((held) => {
    if (held) {
      connected = true
      failedDials = 0
      failedJti = null
      // A new line, perhaps at a relay that was upgraded since: asked again.
      canRenew = true
    }
    tell()
  })

  link.onDrop(() => {
    const dropped = offered
    const reached = connected
    offered = null
    connected = false
    renewTo = null
    renewWaitUntil = 0
    if (dropped === null || reached) return
    // A dial on this pass that never reached `ready`.
    failedDials = failedJti === dropped.jti ? failedDials + 1 : 1
    failedJti = dropped.jti
    if (failedDials >= FAILED_DIALS_BEFORE_DISCARD) {
      log(`relay pass line: the relay would not take this pass ${failedDials} times; asking for another`)
      cache.discard(dropped.jti)
      failedDials = 0
      failedJti = null
      kick()
    }
  })

  /** Off the old pass and onto the newest: a drop, then a dial. Whatever rides the line ends. */
  const rotate = (why: string): void => {
    const riding = bridge.open()
    rotations += 1
    log(`relay pass line: redialling onto a fresh pass (${why}); ${riding} exchanges in flight end with the old line`)
    link.stop()
    link.start()
  }

  const holding = (): HeldLinePass | null => (connected && offered !== null && link.held() ? offered : null)

  /** Should the line be redialled onto a newer pass now? Why, or null. */
  const rotateDue = (): string | null => {
    const from = holding()
    if (from === null || !isLater(cache.current(), from)) return null
    const at = now()
    if (at >= from.rotateAt) return 'its pass is about to run out'
    if (!canRenew && at >= from.refreshAt && bridge.open() === 0) return 'this relay cannot renew, and nothing is riding the line'
    return null
  }

  /** What the relay's answer means, acted on — unless the line moved on while it was out. */
  const settleRenewal = (from: HeldLinePass, next: HeldLinePass, answer: RenewAnswer): void => {
    renewing = false
    if (!running || holding() !== from) return
    const step = renewStep(answer, next.exp)
    renewTo = null
    switch (step.do) {
      case 'applied':
        offered = next
        renewWaitUntil = 0
        renewals += 1
        renewal = 'renewed'
        return
      case 'repeat':
        renewTo = next
        renewWaitUntil = now() + step.waitMs
        renewal = answer.ok ? 'busy' : 'lost'
        return
      case 'remint':
        cache.discard(next.jti)
        renewWaitUntil = now() + step.waitMs
        renewal = 'refused'
        log('relay pass line: the relay would not renew onto that pass; the line stands, and another is asked for')
        kick()
        return
      case 'distrust':
        renewWaitUntil = now() + step.waitMs
        renewal = 'distrusted'
        log('relay pass line: a renewal answer this Mac will not act on; the line stands on the pass it had')
        return
      case 'redial':
        renewal = 'redial'
        rotate('the relay does not know this line on its pass')
        return
      case 'unsupported':
        canRenew = false
        renewal = 'not_offered'
        log('relay pass line: this relay does not renew a line in place; it will be redialled before its pass runs out')
        return
    }
  }

  /** From the line's renewal moment: ask its relay to take the next pass in place. */
  const renewDue = (): void => {
    const from = holding()
    if (from === null || renewing || !canRenew) return
    const at = now()
    if (at < from.renewAt || at < renewWaitUntil) return
    const next = renewTo ?? cache.current()
    if (next === null || next.jti === from.jti) return
    // The relay renews only within one sign-in: a pass of another is a new line.
    // Another address for the node is another relay: its line is dialled there, on the pass for it.
    if (next.origin !== from.origin) {
      renewal = 'moved'
      rotate('the registry names another address for this relay')
      return
    }
    if (next.sid !== from.sid) {
      renewal = 'sign_in_changed'
      rotate('the sign-in changed')
      return
    }
    if (!isLater(next, from)) return
    renewing = true
    renew({ url: `${from.origin}${renewPath(from.deviceId)}`, bearer: from.token, pass: next.token }).then(
      (answer) => settleRenewal(from, next, answer),
      () => settleRenewal(from, next, { ok: false })
    )
  }

  const tick = (): void => {
    cancelTick = null
    if (!running) return
    try {
      const identity = who()
      if (identity === null) {
        if (link.held()) link.refresh()
      } else {
        kick()
        const why = rotateDue()
        if (why !== null) rotate(why)
        else renewDue()
      }
    } finally {
      if (running) cancelTick = schedule(tick, tickMs)
    }
  }

  return {
    start: () => {
      if (running) return
      running = true
      link.start()
      kick()
      cancelTick = schedule(tick, tickMs)
    },
    stop: () => {
      running = false
      cancelTick?.()
      cancelTick = null
      link.stop()
    },
    refresh: () => {
      if (!running) return
      const identity = who()
      if (identity === null) {
        // canvas-link asks its credential, finds none, and takes the line down.
        link.refresh()
        return
      }
      if (offered !== null && !sameIdentity(offered, identity)) {
        // Another account or device: nothing the old one held is offered again.
        link.stop()
        offered = null
        link.start()
        kick()
        return
      }
      link.refresh()
      kick()
    },
    held: () => link.held(),
    nodes: () => {
      const on = running ? holding() : null
      return on === null ? [] : [{ id: deps.node, origin: on.origin }]
    },
    onChange: (listener) => {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
    status: () => ({
      on: running && who() !== null,
      held: link.held(),
      node: deps.node,
      name: link.name(),
      origin: offered?.origin ?? null,
      rotations,
      renewals,
      renewal,
      pass: cache.status()
    })
  }
}
