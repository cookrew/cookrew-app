import { tunnelEvent } from '../../shared/replica-resources'
import { sanitizeRecordedEvent, type RecorderEvent } from '../../shared/replica-sanitize'
import {
  REPLICA_HISTORY_MAX,
  REPLICA_MUTATION_MAX,
  REPLICA_SNAPSHOT_MAX,
  snapshotChunks,
  type ReplicaDown,
  type ReplicaEncoding,
  type ReplicaHello,
  type ReplicaMutations,
  type ReplicaSnapshot
} from '../../shared/replica-wire'
import { ReplicaControls } from './replica-controls'
import { packBatch, packSnapshot } from './replica-pack'

/**
 * ONE CARD'S PAGE REPLICA, AS THE MAC KEEPS IT (design: docs/browser-native-view-design-2026-11-30.html).
 *
 * `{gen, title, vw, vh, snapshot, ops[], seq}` for the document on screen. Every
 * hello from the recorder (recorder-script.ts) starts the next gen: a new top
 * document, or a checkpoint of the same one. A gen is its hello, its snapshot
 * (sent in chunks) and the changes recorded after that snapshot, numbered from 1
 * and batched per flush (one frame, 16 ms). Nothing before the snapshot is a
 * change; nothing of an old gen is ever replayed into a new one.
 *
 * A phone that joins, or asks again (rresync), gets the latest gen from its
 * start: hello, every chunk, every change. That is only possible while the gen
 * keeps every change since its snapshot, so the history is bounded the other
 * way round from a ring: at REPLICA_HISTORY_MAX changes (or as many bytes as a
 * snapshot may have) the recorder is asked for a fresh checkpoint, which is a
 * new gen with an empty history. A checkpoint that never comes, a snapshot over
 * REPLICA_SNAPSHOT_MAX, one change over REPLICA_MUTATION_MAX, the recorder
 * saying it could not send, or more form controls than can be indexed: the gen
 * becomes a picture (`rhello{picture:true}`) and sends nothing more, and the
 * phone falls back to the live view. The next document tries again.
 *
 * WHAT IS KEPT IS THE JSON; each listener hears it in the encoding it asked
 * for (replica-pack.ts): plain, or gzip for a phone that can open it. The
 * gzip of a snapshot or a batch is made once, the first time a listener wants
 * it, and kept beside the JSON for the rest of the gen. Every bound above is
 * the JSON's, whatever travels.
 *
 * Every event is sanitized here before it is kept (replica-sanitize.ts), with
 * the controls index built from the same stream (replica-controls.ts), and then
 * tunneled (shared/replica-resources.ts): every picture, font and stylesheet URL
 * becomes an opaque `cookrewref:<id>`, salted per card, and the ref -> URL map
 * stays here, one per gen (`urlFor`). A new gen starts an empty map, and a gen
 * that became the picture answers no ref.
 */

export const REPLICA_FLUSH_MS = 16
const TITLE_MAX = 512
const VIEWPORT_MAX = 20_000

const META = 4
const FULL_SNAPSHOT = 2
/** Events that may follow a snapshot: incremental, custom, plugin. */
const CHANGES = new Set([3, 5, 6])

export interface ReplicaSessionOptions {
  /** Ask the recorder for a fresh full snapshot (replica-tap.ts · checkpoint). */
  readonly checkpoint: () => void
  /** This card's salt for its refs (shared/replica-resources.ts · refFor): another card's ref names nothing here. */
  readonly salt?: string
  readonly flushMs?: number
  /** Run once after `ms`; the answer cancels it. setTimeout by default. */
  readonly schedule?: (run: () => void, ms: number) => () => void
}

type RecorderMessage =
  | { readonly k: 'hello'; readonly title: string; readonly vw: number; readonly vh: number }
  | { readonly k: 'ev'; readonly e: RecorderEvent }
  | { readonly k: 'over' }

const bounded = (value: unknown): number =>
  typeof value === 'number' && Number.isFinite(value) ? Math.min(Math.max(Math.round(value), 0), VIEWPORT_MAX) : 0

/** One message from the recorder, read strictly; null for anything else. */
function readRecorderMessage(payload: string): RecorderMessage | null {
  let raw: unknown
  try {
    raw = JSON.parse(payload)
  } catch {
    return null
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null
  const message = raw as Record<string, unknown>
  if (message.k === 'hello') {
    const title = typeof message.title === 'string' ? message.title.slice(0, TITLE_MAX) : ''
    return { k: 'hello', title, vw: bounded(message.vw), vh: bounded(message.vh) }
  }
  if (message.k === 'over') return { k: 'over' }
  const event = message.e as RecorderEvent | undefined
  if (message.k === 'ev' && typeof event === 'object' && event !== null && typeof event.type === 'number') return { k: 'ev', e: event }
  return null
}

const defaultSchedule = (run: () => void, ms: number): (() => void) => {
  const timer = setTimeout(run, ms)
  return () => clearTimeout(timer)
}

interface Listener {
  readonly hear: (message: ReplicaDown) => void
  readonly encoding: ReplicaEncoding
}

export class ReplicaSession {
  private currentGen = 0
  private hello: ReplicaHello | null = null
  private meta: RecorderEvent | null = null
  private chunks: readonly ReplicaSnapshot[] | null = null
  /** The snapshot's JSON, and its chunks for a gzip reader once one has wanted them. */
  private snapshotJson: string | null = null
  private packedChunks: readonly ReplicaSnapshot[] | null = null
  /** Each batch's gzip form, made the first time a gzip reader wants it. */
  private packedBatches = new WeakMap<ReplicaMutations, ReplicaMutations>()
  private history: ReplicaMutations[] = []
  private historyBytes = 0
  private seq = 0
  private pending: string[] = []
  private cancelFlush: (() => void) | null = null
  private checkpointAsked = false
  /** This gen's refs and the URLs they stand for; never sent. */
  private refs = new Map<string, string>()
  private readonly controls = new ReplicaControls()
  private readonly listeners = new Set<Listener>()

  constructor(private readonly options: ReplicaSessionOptions) {}

  get gen(): number {
    return this.currentGen
  }

  get picture(): boolean {
    return this.hello?.picture === true
  }

  /** The gen has a copy to draw on (its snapshot is out, and it is not the picture): tiles may paint on it. */
  get live(): boolean {
    return this.hello !== null && !this.picture && this.chunks !== null
  }

  /** Hear every message as it is made, in `encoding` (plain unless the phone asked for gzip). */
  subscribe(listener: (message: ReplicaDown) => void, encoding: ReplicaEncoding = 'plain'): () => void {
    const entry: Listener = { hear: listener, encoding }
    this.listeners.add(entry)
    return () => void this.listeners.delete(entry)
  }

  /** The URL a ref of `gen` stands for; null for another gen, an unknown ref, or a gen shown as the picture. */
  urlFor(gen: number, ref: string): string | null {
    if (gen !== this.currentGen || this.hello === null || this.picture) return null
    return this.refs.get(ref) ?? null
  }

  /** The latest gen from its start, in `encoding`, for a phone that joins or asks again. */
  replay(encoding: ReplicaEncoding = 'plain'): ReplicaDown[] {
    if (this.hello === null) return []
    if (this.picture) return [this.hello]
    return [this.hello, ...this.snapshotIn(encoding), ...this.history.map((batch) => this.batchIn(batch, encoding))]
  }

  /** One binding payload from the recorder. */
  accept(payload: string): void {
    const message = readRecorderMessage(payload)
    if (message === null) return
    if (message.k === 'hello') return this.begin(message.title, message.vw, message.vh)
    if (this.hello === null || this.picture) return
    if (message.k === 'over') return this.toPicture()
    this.event(message.e)
  }

  /** Send the changes waiting since the last flush, as batches the wire accepts. */
  flush(): void {
    this.cancelFlush?.()
    this.cancelFlush = null
    if (this.pending.length === 0 || this.hello === null || this.picture) {
      this.pending = []
      return
    }
    const texts = this.pending
    this.pending = []
    let batch: string[] = []
    let size = 2
    const send = (): void => {
      if (batch.length === 0) return
      this.record({ t: 'rmut', gen: this.currentGen, seq: (this.seq += 1), ops: `[${batch.join(',')}]` })
      batch = []
      size = 2
    }
    for (const text of texts) {
      if (size + text.length + 1 > REPLICA_MUTATION_MAX) send()
      batch.push(text)
      size += text.length + 1
    }
    send()
    this.bound()
  }

  private begin(title: string, vw: number, vh: number): void {
    this.cancelFlush?.()
    this.cancelFlush = null
    this.currentGen += 1
    this.hello = { t: 'rhello', v: 1, gen: this.currentGen, title, vw, vh }
    this.meta = null
    this.dropSnapshot()
    this.history = []
    this.historyBytes = 0
    this.seq = 0
    this.pending = []
    this.checkpointAsked = false
    this.refs = new Map()
    this.controls.reset()
    this.broadcast(this.hello)
  }

  private event(event: RecorderEvent): void {
    if (event.type === META && this.chunks === null) {
      this.meta = event
      return
    }
    if (event.type === FULL_SNAPSHOT) {
      // A second snapshot in one gen is a checkpoint the recorder took without a hello: still a new gen.
      if (this.chunks !== null && this.hello) this.begin(this.hello.title, this.hello.vw, this.hello.vh)
      return this.snapshot(event)
    }
    if (this.chunks === null || !CHANGES.has(event.type)) return
    this.controls.update(event)
    if (this.controls.overflowed) return this.toPicture()
    const text = JSON.stringify(this.tunnel(sanitizeRecordedEvent(event, this.controls.lookup)))
    if (text.length + 2 > REPLICA_MUTATION_MAX) return this.toPicture()
    this.pending.push(text)
    if (this.cancelFlush === null) {
      this.cancelFlush = (this.options.schedule ?? defaultSchedule)(() => this.flush(), this.options.flushMs ?? REPLICA_FLUSH_MS)
    }
  }

  private snapshot(event: RecorderEvent): void {
    this.controls.update(event)
    if (this.controls.overflowed) return this.toPicture()
    const events = [...(this.meta ? [this.meta] : []), sanitizeRecordedEvent(event, this.controls.lookup)].map((one) => this.tunnel(one))
    const data = JSON.stringify(events)
    if (data.length > REPLICA_SNAPSHOT_MAX) return this.toPicture()
    this.snapshotJson = data
    this.chunks = snapshotChunks(this.currentGen, data)
    this.broadcastEach((encoding) => this.snapshotIn(encoding))
  }

  /** This gen's snapshot chunks as a reader of `encoding` gets them; none before the snapshot. */
  private snapshotIn(encoding: ReplicaEncoding): readonly ReplicaSnapshot[] {
    if (this.chunks === null || encoding === 'plain' || this.snapshotJson === null) return this.chunks ?? []
    this.packedChunks ??= packSnapshot(this.currentGen, this.snapshotJson)
    return this.packedChunks
  }

  /** One batch as a reader of `encoding` gets it. */
  private batchIn(batch: ReplicaMutations, encoding: ReplicaEncoding): ReplicaMutations {
    if (encoding === 'plain') return batch
    const known = this.packedBatches.get(batch)
    if (known) return known
    const packed = packBatch(batch)
    this.packedBatches.set(batch, packed)
    return packed
  }

  private dropSnapshot(): void {
    this.chunks = null
    this.snapshotJson = null
    this.packedChunks = null
  }

  /** One sanitized event with its resource URLs replaced by this gen's refs. */
  private tunnel(event: RecorderEvent): unknown {
    return tunnelEvent(event, this.options.salt ?? '', this.refs).event
  }

  private record(message: ReplicaMutations): void {
    this.history.push(message)
    this.historyBytes += message.ops.length
    this.broadcastEach((encoding) => [this.batchIn(message, encoding)])
  }

  /** A full history asks for a checkpoint once; twice full, the checkpoint is not coming. */
  private bound(): void {
    if (this.history.length >= REPLICA_HISTORY_MAX * 2 || this.historyBytes >= REPLICA_SNAPSHOT_MAX * 2) return this.toPicture()
    if (this.checkpointAsked) return
    if (this.history.length >= REPLICA_HISTORY_MAX || this.historyBytes >= REPLICA_SNAPSHOT_MAX) {
      this.checkpointAsked = true
      this.options.checkpoint()
    }
  }

  private toPicture(): void {
    if (this.hello === null || this.picture) return
    this.cancelFlush?.()
    this.cancelFlush = null
    this.hello = { ...this.hello, picture: true }
    this.dropSnapshot()
    this.history = []
    this.historyBytes = 0
    this.pending = []
    this.broadcast(this.hello)
  }

  private broadcast(message: ReplicaDown): void {
    this.broadcastEach(() => [message])
  }

  /** Each listener hears the messages made for its encoding, in order. */
  private broadcastEach(messagesIn: (encoding: ReplicaEncoding) => readonly ReplicaDown[]): void {
    for (const listener of [...this.listeners]) for (const message of messagesIn(listener.encoding)) listener.hear(message)
  }
}
