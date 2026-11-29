import type { NodeListAnswer } from './relay-pass-line-nodes'
import type { HeldNodeLine, RelayPassLine, RelayPassLineStatus } from './relay-pass-line'

/**
 * THE SECOND LINE BY DEFAULT: AT THE FIRST RELAY THE REGISTRY LISTS.
 *
 * With no setting file (relay-pass-line-setting.ts) nobody has named a node,
 * so this asks the account's registry which relays there are
 * (relay-pass-line-nodes.ts) and holds the ordinary single-node line
 * (relay-pass-line.ts) at the first by id — one rule, so every Mac of a fleet
 * picks the same relay and a phone looking for one finds it there.
 *
 * WHEN THE LIST IS ASKED: at start, on every refresh() (the account, its
 * reachability or its session changed), and every AUTO_LIST_EVERY_MS. A failed
 * ask is asked again sooner, backing off from AUTO_RETRY_MIN_MS to the half
 * hour; nothing is asked while the account cannot hold a line at all.
 *
 * WHAT AN ANSWER DOES:
 *   the same first node        nothing: the line it holds carries on
 *   another first node         that line ends, and one is started at the new node
 *   no node at all, or a 404   the line ends; none is held until one is listed
 *   a failed ask               nothing: what is held is kept until an answer says otherwise
 *
 * EVERYTHING THE SINGLE LINE PROMISES STILL HOLDS, because each line IS one:
 * its address comes only with its passes, as an exact https origin, nothing
 * that uses it follows a redirect, and the session never leaves the accounts
 * class. The list chooses a node id and nothing else.
 */

/** "At most every 30 min": the half-hour clock, beside the asks refresh() makes. */
export const AUTO_LIST_EVERY_MS = 30 * 60_000
export const AUTO_RETRY_MIN_MS = 60_000
export const AUTO_TICK_MS = 5_000

export interface AutoRelayPassLineDeps {
  /** One ask of the registry's list (relay-pass-line-nodes.ts · askRelayNodes). Never throws. */
  readonly list: () => Promise<NodeListAnswer>
  /** The single-node line, built the way a pinned node's is. */
  readonly lineFor: (node: string) => RelayPassLine
  /** The account can hold a line now: signed in, session live, workspaces reachable. */
  readonly enabled: () => boolean
  readonly now?: () => number
  readonly schedule?: (fn: () => void, ms: number) => () => void
  readonly log?: (message: string) => void
}

const defaultSchedule = (fn: () => void, ms: number): (() => void) => {
  const handle = setTimeout(fn, ms)
  handle.unref?.()
  return () => clearTimeout(handle)
}

const IDLE: RelayPassLineStatus = {
  on: false,
  held: false,
  node: null,
  name: null,
  origin: null,
  rotations: 0,
  renewals: 0,
  renewal: null,
  pass: { held: null, blockedForMs: 0, lastRefusal: null, asks: 0 }
}

/** The node a list answer names first, or null; undefined when the answer says nothing (a failed ask). */
const firstOf = (answer: NodeListAnswer): string | null | undefined => {
  if (answer.kind === 'failed') return undefined
  if (answer.kind === 'off' || answer.nodes.length === 0) return null
  return [...answer.nodes].map((node) => node.id).sort()[0]
}

export function createAutoRelayPassLine(deps: AutoRelayPassLineDeps): RelayPassLine {
  const now = deps.now ?? Date.now
  const schedule = deps.schedule ?? defaultSchedule
  const log = deps.log ?? ((): void => undefined)
  const listeners = new Set<() => void>()
  let running = false
  let current: { readonly node: string; readonly line: RelayPassLine; readonly off: () => void } | null = null
  let nextAskAt = 0
  let failures = 0
  let asking = false
  let cancelTick: (() => void) | null = null

  const tell = (): void => {
    for (const listener of [...listeners]) {
      try {
        listener()
      } catch (error) {
        log(`relay pass line: a change listener failed (${error instanceof Error ? error.message : String(error)})`)
      }
    }
  }

  /** The line at `node`, or none. Its listener goes before it is stopped: an ended line has no more news. */
  const holdAt = (node: string | null): void => {
    if ((current?.node ?? null) === node) return
    // A new line is not held yet: its own onChange says when it is. Only an ended held line is news now.
    let wasHeld = false
    if (current !== null) {
      const ended = current
      current = null
      wasHeld = ended.line.nodes().length > 0
      ended.off()
      ended.line.stop()
      log(`relay pass line: the line at ${ended.node} ended (${node === null ? 'the registry lists no relay' : `${node} is listed first now`})`)
    }
    if (node !== null) {
      const line = deps.lineFor(node)
      current = { node, line, off: line.onChange(tell) }
      log(`relay pass line: holding a line at ${node}, the first relay the registry lists`)
      if (running) line.start()
    }
    if (wasHeld) tell()
  }

  const settle = (answer: NodeListAnswer): void => {
    const first = firstOf(answer)
    if (first === undefined) {
      failures += 1
      nextAskAt = now() + Math.min(AUTO_LIST_EVERY_MS, AUTO_RETRY_MIN_MS * 2 ** (failures - 1))
      log(`relay pass line: could not read the relay list (${answer.kind === 'failed' ? answer.reason : ''}); asking again in ${Math.round((nextAskAt - now()) / 1000)} s`)
      return
    }
    failures = 0
    nextAskAt = now() + AUTO_LIST_EVERY_MS
    holdAt(first)
  }

  const ask = (): void => {
    if (!running || asking || now() < nextAskAt || !deps.enabled()) return
    asking = true
    deps.list().then(
      (answer) => {
        asking = false
        if (running) settle(answer)
      },
      () => {
        asking = false
        if (running) settle({ kind: 'failed', reason: 'error' })
      }
    )
  }

  const tick = (): void => {
    cancelTick = null
    if (!running) return
    try {
      ask()
    } finally {
      if (running) cancelTick = schedule(tick, AUTO_TICK_MS)
    }
  }

  return {
    start: () => {
      if (running) return
      running = true
      nextAskAt = 0
      current?.line.start()
      ask()
      cancelTick = schedule(tick, AUTO_TICK_MS)
    },
    stop: () => {
      running = false
      cancelTick?.()
      cancelTick = null
      current?.line.stop()
    },
    refresh: () => {
      if (!running) return
      current?.line.refresh()
      nextAskAt = 0
      ask()
    },
    held: () => current?.line.held() ?? false,
    nodes: (): readonly HeldNodeLine[] => current?.line.nodes() ?? [],
    onChange: (listener) => {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
    status: () => current?.line.status() ?? IDLE
  }
}
