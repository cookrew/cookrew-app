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
 *
 * With a resource loader (replica-resources.ts), a snapshot or a batch that
 * names refs the phone does not hold yet waits for them (a few seconds at
 * most) before it is drawn, and every step behind it waits too: the copy is
 * never drawn out of order. The copy says it is native only once it is
 * mounted. Falling back, or the line moving to a newer gen, drops whatever was
 * still waiting.
 *
 * A compressed snapshot or batch (`enc: 'gzip'`, replica-body.ts) is opened
 * first, the same way: it waits, and holds what is behind it, until its JSON
 * is out. One that does not open is a broken copy.
 */
import { readReplicaDown, type ReplicaHello, type ReplicaTile, type ReplicaUp } from '../../../shared/replica-wire'
import { createReplicaBodies, type ReplicaBodyText } from './replica-body'
import type { ReplicaResourceLoader } from './replica-resources'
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
  /** Turns the refs a step names into blob: URLs before it is drawn (replica-resources.ts); none: drawn as it came. */
  readonly resources?: ReplicaResourceLoader
  /** A tile (replica-tiles.ts): painted beside the copy, never part of its order. */
  readonly onTile?: (tile: ReplicaTile) => void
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

/**
 * A step on its way to the surface, with its JSON once it is opened and its
 * refs are blob: URLs (a promise while either is under way; null for a send,
 * or a body that did not open).
 */
interface Queued {
  readonly step: Exclude<ReplicaStep, { kind: 'fallback' }>
  readonly ready: string | Promise<string | null> | null
}

const genOf = (step: Queued['step']): number | null => (step.kind === 'mount' ? step.hello.gen : step.kind === 'apply' ? step.gen : null)

export function createReplicaApply(options: ReplicaApplyOptions): ReplicaApply {
  let sequence: ReplicaSequence = REPLICA_START
  let phase: ReplicaPhase = { kind: 'loading' }
  let mounted: number | null = null
  /** Steps not drawn yet, in the order they came; the first may be waiting for its resources. */
  let queue: readonly Queued[] = []
  /** Which wait is current: a fallback, or the gen moving on, makes an older one's answer nobody's. */
  let epoch = 0
  let waiting = false
  const bodies = createReplicaBodies()

  const become = (next: ReplicaPhase): void => {
    phase = next
    options.onPhase?.(next)
  }

  const fallBack = (reason: ReplicaReason): void => {
    if (phase.kind === 'picture') return
    mounted = null
    queue = []
    epoch += 1
    waiting = false
    options.resources?.close()
    try {
      options.surface.close()
    } finally {
      become({ kind: 'picture', reason })
    }
  }

  /** Is this step of the gen the line is on now? An older gen's copy will never be shown. */
  const current = (step: Queued['step']): boolean => {
    const gen = genOf(step)
    return gen === null || gen === sequence.hello?.gen
  }

  /** The step's JSON as the replayer should see it: opened, then refs turned into blob: URLs where the phone has them. */
  const prepare = (step: Queued['step']): Queued => {
    if (step.kind === 'send') return { step, ready: null }
    const gen = step.kind === 'mount' ? step.hello.gen : step.gen
    const body: ReplicaBodyText = step.kind === 'mount' ? bodies.snapshot(step.chunks) : bodies.batch(step.batch)
    const resolve = (json: string): string | Promise<string> => (options.resources ? options.resources.resolve(gen, json) : json)
    return { step, ready: typeof body === 'string' ? resolve(body) : body.then((json) => (json === null ? null : resolve(json))) }
  }

  /** Draw one step whose JSON is ready; false when it could not be drawn (the replica is then over). */
  const draw = (step: Queued['step'], text: string | null): boolean => {
    if (step.kind === 'send') {
      options.send(step.msg)
      return true
    }
    if (!current(step)) return true
    const events = parseRecorded(text ?? '', step.kind === 'mount' ? 'snapshot' : 'ops')
    if (events === null) return false
    try {
      if (step.kind === 'mount') options.surface.mount(step.hello, events)
      else options.surface.apply(events)
    } catch {
      return false
    }
    if (step.kind === 'mount') {
      mounted = step.hello.gen
      options.resources?.mounted(step.hello.gen)
      become({ kind: 'native', gen: step.hello.gen, vw: step.hello.vw, vh: step.hello.vh, title: step.hello.title })
    }
    return true
  }

  /** Draw what is ready, in order; a step still fetching holds the ones behind it (never reordered). */
  const pump = (): void => {
    while (!waiting && queue.length > 0) {
      const [next, ...rest] = queue as [Queued, ...Queued[]]
      if (next.ready instanceof Promise) {
        waiting = true
        const at = epoch
        void next.ready.then((text) => {
          if (at !== epoch) return
          waiting = false
          queue = [{ step: next.step, ready: text }, ...queue.slice(1)]
          pump()
        })
        return
      }
      queue = rest
      if (draw(next.step, next.ready)) continue
      if (phase.kind !== 'picture') end('broken')
      return
    }
  }

  const run = (result: ReplicaStepResult): void => {
    sequence = result.state
    const fallback = result.steps.find((step): step is Extract<ReplicaStep, { kind: 'fallback' }> => step.kind === 'fallback')
    if (fallback) return fallBack(fallback.reason)
    // Steps of a gen the line has left are not drawn: a wait for one of them holds nothing up any more.
    const kept = queue.filter((entry) => current(entry.step))
    if (waiting && kept[0] !== queue[0]) {
      epoch += 1
      waiting = false
    }
    // Fetching starts as each step arrives; drawing keeps the order they came in.
    const arrived = result.steps.map((step) => prepare(step as Queued['step']))
    queue = [...kept, ...arrived]
    pump()
  }

  const end = (reason: ReplicaReason): void => run(endReplica(sequence, reason))

  return {
    take: (raw) => {
      if (sequence.ended !== null) return
      const msg = readReplicaDown(raw)
      if (msg === null) return
      if (msg.t === 'rtile') return options.onTile?.(msg)
      if (msg.t === 'rsnap') bodies.take(msg)
      run(stepReplica(sequence, msg))
    },
    end,
    phase: () => phase,
    mountedGen: () => mounted
  }
}
