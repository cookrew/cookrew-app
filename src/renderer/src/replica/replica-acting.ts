/**
 * DOES THE MAC DO WHAT THE FINGER ASKS? AND THE SMALL HINT WHEN IT DOES NOT.
 *
 * The phone sends intents whether or not the Mac acts on them: the Mac's
 * viewer may have no acting wired (main/replica/replica-viewer.ts `act`
 * absent: read-only), or an agent may hold the card. Today's wire carries
 * neither fact down (shared/replica-wire.ts has no field for it), and the
 * picture's own line, which knows `agentHeld`, lives inside MobileBrowserFrame.
 * So the face learns it from the copy itself, the one thing it already has:
 *
 *   - a typed value is answered when that field's value comes back changed
 *     (the recorder records the Mac's input as an Input event for the node);
 *   - a tap on a control is answered by any change to the copy, a new
 *     document included (a link the Mac followed).
 *
 * An intent nothing answered within REPLICA_ACK_MS makes the copy read-only
 * ('off') and the hint says so; while off, a tap on a control says it at once
 * rather than 1.5 s later. Any answer makes it acting ('on') again and takes
 * the hint away. A page whose own changes never stop (a ticking clock) answers
 * every tap: such a page shows no hint for taps, only for typing.
 *
 * When the wire learns to say it (a hello field or a message of its own), that
 * fact replaces the inference here; the hint and its text stay.
 */

export const REPLICA_ACK_MS = 1500
export const REPLICA_HINT_MS = 2500

export type ReplicaHint = 'readonly' | 'long'

export const REPLICA_HINT_TEXT: Record<ReplicaHint, string> = {
  readonly: '只读 · 电脑没有执行这次操作',
  long: '内容太长，没有发给电脑'
}

export type ReplicaActing = 'unknown' | 'on' | 'off'

export interface ActingWatchDeps {
  now(): number
  later(run: () => void, ms: number): unknown
  cancelLater(handle: unknown): void
  onHint(hint: ReplicaHint | null): void
}

export interface ActingWatch {
  /** An intent left that the copy should answer: an input by its field's change, a tap on a control by any change. */
  expect(kind: 'tap' | 'input', id: number): void
  /** A batch of the Mac's changes is being drawn; `echoed` are the fields whose value it carries. */
  changed(echoed: ReadonlySet<number>): void
  /** A new document is drawn: everything waiting is answered. */
  newDocument(): void
  say(hint: ReplicaHint): void
  state(): ReplicaActing
  dispose(): void
}

interface Waiting {
  readonly kind: 'tap' | 'input'
  readonly id: number
  readonly at: number
  /** Unanswered past REPLICA_ACK_MS: it made the copy read-only, and a late answer still makes it acting. */
  readonly late: boolean
}

/** Intents kept waiting at most; the oldest goes first. */
const WAITING_MAX = 16

export function createActingWatch(deps: ActingWatchDeps): ActingWatch {
  let acting: ReplicaActing = 'unknown'
  let waiting: readonly Waiting[] = []
  let ackTimer: unknown = null
  let hint: ReplicaHint | null = null
  let hintTimer: unknown = null
  let disposed = false

  const show = (next: ReplicaHint | null): void => {
    if (hintTimer !== null) deps.cancelLater(hintTimer)
    hintTimer = next === null ? null : deps.later(() => show(null), REPLICA_HINT_MS)
    if (next === null && hint === null) return
    hint = next
    deps.onHint(next)
  }

  const answered = (): void => {
    acting = 'on'
    if (hint === 'readonly') show(null)
  }

  const arm = (): void => {
    const first = waiting.find((one) => !one.late)
    if (first === undefined || ackTimer !== null) return
    ackTimer = deps.later(check, Math.max(0, first.at + REPLICA_ACK_MS - deps.now()))
  }

  function check(): void {
    ackTimer = null
    if (disposed) return
    const now = deps.now()
    const due = (one: Waiting): boolean => !one.late && one.at + REPLICA_ACK_MS <= now
    if (waiting.some(due)) {
      waiting = waiting.map((one) => (due(one) ? { ...one, late: true } : one))
      acting = 'off'
      show('readonly')
    }
    arm()
  }

  return {
    expect: (kind, id) => {
      if (disposed) return
      if (kind === 'tap' && acting === 'off') show('readonly')
      waiting = [...waiting, { kind, id, at: deps.now(), late: false }].slice(-WAITING_MAX)
      arm()
    },
    changed: (echoed) => {
      if (disposed || waiting.length === 0) return
      const left = waiting.filter((one) => one.kind === 'input' && !echoed.has(one.id))
      if (left.length === waiting.length) return
      waiting = left
      answered()
    },
    newDocument: () => {
      if (disposed || waiting.length === 0) return
      waiting = []
      answered()
    },
    say: (next) => {
      if (!disposed) show(next)
    },
    state: () => acting,
    dispose: () => {
      if (disposed) return
      if (ackTimer !== null) deps.cancelLater(ackTimer)
      ackTimer = null
      waiting = []
      show(null)
      disposed = true
    }
  }
}
