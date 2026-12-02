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
 * NEVER HELD FOR A PICTURE (QA 2026-12-01: up to 5 s of empty card on a phone
 * for a page whose structure was in after 300 ms). A snapshot or a batch is
 * drawn the moment its JSON is in, with every ref the phone holds as its blob:
 * URL and every other one as a placeholder (replica-placeholder.ts). The refs
 * it names are asked for then (replica-resources.ts), and each one that
 * arrives is put into the drawn copy (replica-ref-patches.ts, the surface's
 * `patch`), one pass for all that came together. One that never comes leaves
 * its placeholder. Falling back, or the line moving to a newer gen, drops the
 * patches still pending. The copy says it is native once it is mounted.
 *
 * A compressed snapshot or batch (`enc: 'gzip'`, replica-body.ts) is opened
 * first: it waits, and holds what is behind it, until its JSON is out (the copy
 * is never drawn out of order). One that does not open is a broken copy.
 */
import { REPLICA_REF_PREFIX } from '../../../shared/replica-resources'
import { readReplicaDown, type ReplicaHello, type ReplicaTile, type ReplicaUp } from '../../../shared/replica-wire'
import { createReplicaBodies, type ReplicaBodyText } from './replica-body'
import type { ReplicaPatch } from './replica-patch'
import { placehold } from './replica-placeholder'
import { createRefPatches } from './replica-ref-patches'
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
  /** Put pictures that arrived into the copy on screen (replica-patch.ts); absent, placeholders stay. */
  patch?(patch: ReplicaPatch): void
  close(): void
}

export interface ReplicaApplyOptions {
  readonly surface: ReplicaSurface
  readonly send: (msg: ReplicaUp) => void
  readonly onPhase?: (phase: ReplicaPhase) => void
  /** Fetches the refs a drawn step names as blob: URLs (replica-resources.ts); none: they stay placeholders. */
  readonly resources?: ReplicaResourceLoader
  /** A tile (replica-tiles.ts): painted beside the copy, never part of its order. */
  readonly onTile?: (tile: ReplicaTile) => void
}

export interface ReplicaApply {
  /**
   * One message off the line, already parsed from JSON. Anything that is not a replica message is ignored.
   * True when it moved the copy along (a hello taken, a chunk or a batch put in the gen's order, a
   * fallback); false when it was ignored (invalid, an older gen, a repeat, a batch with no snapshot to
   * count from, after the end) or was a tile, which paints beside the copy and is never its progress.
   */
  take(raw: unknown): boolean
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
 * A step on its way to the surface, with its JSON once it is opened (a promise
 * while it is being opened; null for a send, or a body that did not open).
 */
interface Queued {
  readonly step: Exclude<ReplicaStep, { kind: 'fallback' } | { kind: 'clear' }>
  readonly ready: string | Promise<string | null> | null
}

const genOf = (step: Queued['step']): number | null => (step.kind === 'mount' ? step.hello.gen : step.kind === 'apply' ? step.gen : null)

export function createReplicaApply(options: ReplicaApplyOptions): ReplicaApply {
  let sequence: ReplicaSequence = REPLICA_START
  let phase: ReplicaPhase = { kind: 'loading' }
  let mounted: number | null = null
  /** Steps not drawn yet, in the order they came; the first may be being opened. */
  let queue: readonly Queued[] = []
  /** Which wait is current: a fallback, or the gen moving on, makes an older one's answer nobody's. */
  let epoch = 0
  let waiting = false
  const bodies = createReplicaBodies()
  /** Pictures still to be put into the copy on screen. */
  const patches = createRefPatches()
  let flushing = false
  const urlOf = (ref: string): string | null => options.resources?.urlOf(ref) ?? null

  const become = (next: ReplicaPhase): void => {
    phase = next
    options.onPhase?.(next)
  }

  /** Everything that arrived in this turn, put in at once. A copy that cannot be patched keeps its placeholders. */
  const flush = (): void => {
    flushing = false
    const patch = patches.take(urlOf)
    if (patch === null || phase.kind !== 'native') return
    try {
      options.surface.patch?.(patch)
    } catch {
      // The copy stays as it is.
    }
  }

  options.resources?.listen((ref, url) => {
    patches.settle(ref, url)
    if (flushing) return
    flushing = true
    queueMicrotask(flush)
  })

  const fallBack = (reason: ReplicaReason): void => {
    if (phase.kind === 'picture') return
    mounted = null
    queue = []
    epoch += 1
    waiting = false
    patches.reset(null)
    options.resources?.close()
    try {
      options.surface.close()
    } finally {
      become({ kind: 'picture', reason })
    }
  }

  /**
   * A field turned secret on the Mac (hello{picture, pending}): the copy holds it
   * in the clear, so it goes now, ahead of anything still being opened, and the
   * phase is loading again (the card's placeholder) until the next gen is drawn.
   * Not the end: the line stays, and the run's mount wait bounds the wait.
   */
  const takeDown = (): void => {
    if (phase.kind === 'picture') return
    mounted = null
    queue = []
    epoch += 1
    waiting = false
    patches.reset(null)
    try {
      options.surface.close()
    } finally {
      if (phase.kind !== 'loading') become({ kind: 'loading' })
    }
  }

  /** Is this step of the gen the line is on now? An older gen's copy will never be shown. */
  const current = (step: Queued['step']): boolean => {
    const gen = genOf(step)
    return gen === null || gen === sequence.hello?.gen
  }

  /** The step's JSON, opened (a compressed one takes a moment). */
  const prepare = (step: Queued['step']): Queued => {
    if (step.kind === 'send') return { step, ready: null }
    const body: ReplicaBodyText = step.kind === 'mount' ? bodies.snapshot(step.chunks) : bodies.batch(step.batch)
    return { step, ready: body }
  }

  /**
   * The events as the copy can draw them now: each ref the phone holds as its
   * blob: URL, the rest as placeholders, asked for and filed to be put in when
   * they come. A step that names no ref is drawn as it came, unless a picture
   * is pending (it may set an attribute the picture was going to).
   */
  const withRefs = (gen: number, text: string, events: readonly RecordedEvent[]): readonly RecordedEvent[] => {
    if (!text.includes(REPLICA_REF_PREFIX) && !patches.waiting()) return events
    const placed = placehold(events, urlOf)
    const coming = options.resources?.want(gen, placed.named) ?? new Set<string>()
    patches.record(placed, coming)
    return placed.events
  }

  /** Draw one step whose JSON is ready; false when it could not be drawn (the replica is then over). */
  const draw = (step: Queued['step'], text: string | null): boolean => {
    if (step.kind === 'send') {
      options.send(step.msg)
      return true
    }
    if (!current(step)) return true
    const parsed = parseRecorded(text ?? '', step.kind === 'mount' ? 'snapshot' : 'ops')
    if (parsed === null) return false
    const gen = step.kind === 'mount' ? step.hello.gen : step.gen
    // A new copy: nothing pending is for it.
    if (step.kind === 'mount') patches.reset(gen)
    try {
      const events = withRefs(gen, text ?? '', parsed)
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

  /** Draw what is ready, in order; a step still being opened holds the ones behind it (never reordered). */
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
    if (result.steps.some((step) => step.kind === 'clear')) takeDown()
    // The line moved to a newer gen: what the old copy was waiting for is nobody's.
    if (patches.gen() !== null && patches.gen() !== sequence.hello?.gen) patches.reset(null)
    // Steps of a gen the line has left are not drawn: a wait for one of them holds nothing up any more.
    const kept = queue.filter((entry) => current(entry.step))
    if (waiting && kept[0] !== queue[0]) {
      epoch += 1
      waiting = false
    }
    // Opening starts as each step arrives; drawing keeps the order they came in.
    const arrived = result.steps.filter((step): step is Queued['step'] => step.kind !== 'clear' && step.kind !== 'fallback').map(prepare)
    queue = [...kept, ...arrived]
    pump()
  }

  const end = (reason: ReplicaReason): void => run(endReplica(sequence, reason))

  return {
    take: (raw) => {
      if (sequence.ended !== null) return false
      const msg = readReplicaDown(raw)
      if (msg === null) return false
      if (msg.t === 'rtile') {
        options.onTile?.(msg)
        return false
      }
      if (msg.t === 'rsnap') bodies.take(msg)
      const before = sequence
      const result = stepReplica(sequence, msg)
      run(result)
      // The step function hands back the very same state for what it ignores (replica-sequence.ts · nothing).
      return result.state !== before || result.steps.length > 0
    },
    end,
    phase: () => phase,
    mountedGen: () => mounted
  }
}
