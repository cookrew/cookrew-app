/**
 * APPLYING THE REPLICA WIRE TO THE PHONE'S COPY OF THE PAGE.
 *
 * Every message from the Mac is read strictly (shared/replica-wire.ts), ordered
 * (replica-sequence.ts) and then drawn by a surface: the snapshot mounted, each
 * change batch applied, in seq order. A gap sends `rresync` and the batches of
 * the old count are ignored until the Mac's answer comes. The page saying it
 * cannot be copied, a snapshot or a backlog too big, gaps that keep coming, or
 * anything that cannot be drawn closes the copy: the card is the live picture
 * again, and the phase says why (the badge, ReplicaFrame.tsx).
 */
import { readReplicaDown, type ReplicaHello, type ReplicaUp } from '../../../shared/replica-wire'
import {
  REPLICA_START,
  endReplica,
  stepReplica,
  type ReplicaReason,
  type ReplicaSequence,
  type ReplicaStep,
  type ReplicaStepResult
} from './replica-sequence'

export { REPLICA_RESYNC_MAX, type ReplicaReason } from './replica-sequence'

/** One recorded event as rrweb emits it; the rest of its shape is rrweb's to read. */
export interface RecordedEvent {
  readonly type: number
  readonly timestamp: number
  readonly data?: unknown
}

export type ReplicaPhase =
  /** Waiting for the first snapshot; the picture is on screen. */
  | { readonly kind: 'loading' }
  /** The copy is drawn. */
  | { readonly kind: 'native'; readonly gen: number; readonly vw: number; readonly vh: number; readonly title: string }
  /** Back to the picture, and why. */
  | { readonly kind: 'picture'; readonly reason: ReplicaReason }

/** What draws the copy (replica-surface.ts): any failure is thrown. */
export interface ReplicaSurface {
  mount(hello: ReplicaHello, events: readonly RecordedEvent[]): void
  apply(events: readonly RecordedEvent[]): void
  close(): void
}

export interface ReplicaApplyOptions {
  readonly surface: ReplicaSurface
  readonly send: (msg: ReplicaUp) => void
  readonly onPhase?: (phase: ReplicaPhase) => void
}

export interface ReplicaApply {
  /** One message off the line, already parsed from JSON. Anything that is not a replica message is ignored. */
  take(raw: unknown): void
  /** The line or the card closed: the copy goes and the picture stays. The first reason is kept. */
  end(reason: ReplicaReason): void
  phase(): ReplicaPhase
  /** The gen of the copy on screen, for a scroll intent; null when none is. */
  mountedGen(): number | null
}

const FULL_SNAPSHOT = 2
const EVENT_TYPE_MAX = 6

const isRecorded = (value: unknown): value is RecordedEvent => {
  if (typeof value !== 'object' || value === null) return false
  const event = value as { type?: unknown; timestamp?: unknown }
  return (
    typeof event.type === 'number' &&
    Number.isInteger(event.type) &&
    event.type >= 0 &&
    event.type <= EVENT_TYPE_MAX &&
    typeof event.timestamp === 'number' &&
    Number.isFinite(event.timestamp)
  )
}

/**
 * A snapshot's or a batch's events, or null for anything that is not a list of
 * recorded events. A snapshot must hold a full snapshot; a batch must not (a
 * rebuild in the middle of a count is not a change, it is a new gen).
 */
export function parseRecorded(json: string, kind: 'snapshot' | 'ops'): RecordedEvent[] | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(json)
  } catch {
    return null
  }
  if (!Array.isArray(parsed) || !parsed.every(isRecorded)) return null
  const full = parsed.some((event) => event.type === FULL_SNAPSHOT)
  return full === (kind === 'snapshot') ? parsed : null
}

export function createReplicaApply(options: ReplicaApplyOptions): ReplicaApply {
  let sequence: ReplicaSequence = REPLICA_START
  let phase: ReplicaPhase = { kind: 'loading' }
  let mounted: number | null = null

  const become = (next: ReplicaPhase): void => {
    phase = next
    options.onPhase?.(next)
  }

  const fallBack = (reason: ReplicaReason): void => {
    if (phase.kind === 'picture') return
    mounted = null
    try {
      options.surface.close()
    } finally {
      become({ kind: 'picture', reason })
    }
  }

  /** Draw one step; false when it could not be drawn (the replica is then over). */
  const draw = (step: ReplicaStep): boolean => {
    if (step.kind === 'send') {
      options.send(step.msg)
      return true
    }
    if (step.kind === 'fallback') {
      fallBack(step.reason)
      return false
    }
    const events = parseRecorded(step.kind === 'mount' ? step.events : step.ops, step.kind === 'mount' ? 'snapshot' : 'ops')
    if (events === null) return false
    try {
      if (step.kind === 'mount') options.surface.mount(step.hello, events)
      else options.surface.apply(events)
    } catch {
      return false
    }
    if (step.kind === 'mount') {
      mounted = step.hello.gen
      become({ kind: 'native', gen: step.hello.gen, vw: step.hello.vw, vh: step.hello.vh, title: step.hello.title })
    }
    return true
  }

  const run = (result: ReplicaStepResult): void => {
    sequence = result.state
    for (const step of result.steps) {
      if (draw(step)) continue
      if (phase.kind !== 'picture') end('broken')
      return
    }
  }

  const end = (reason: ReplicaReason): void => run(endReplica(sequence, reason))

  return {
    take: (raw) => {
      if (sequence.ended !== null) return
      const msg = readReplicaDown(raw)
      if (msg !== null) run(stepReplica(sequence, msg))
    },
    end,
    phase: () => phase,
    mountedGen: () => mounted
  }
}
