import { tunnelEvent } from '../../shared/replica-resources'
import { sanitizeRecordedEvent, scrubSecrets, type RecorderEvent } from '../../shared/replica-sanitize'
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
import { REPLICA_DOCUMENTS_MAX, StickySecrets } from './replica-sticky'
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
/**
 * A field that turns secret after the snapshot: the phone holds it drawn in the
 * clear (a value, an option drawn as chosen), so the gen becomes the picture at
 * once and a checkpoint is asked to draw it masked. One ask per gen (shared with
 * the history's own), and across gens at most one per this gap: a page that
 * flips a field's secrecy on every gen costs one full snapshot per gap, not one
 * per flip. A later ask waits for the gap and is dropped if a new document
 * arrived meanwhile. A checkpoint that never comes leaves the picture.
 */
export const REPLICA_SECRET_CHECKPOINT_GAP_MS = 5000
/**
 * How deep one recorded event may nest (objects and arrays): about a DOM 1500
 * elements deep. Deeper is the picture (the recursive steps after reading would
 * otherwise exhaust the stack on a page built to do so).
 */
export const REPLICA_EVENT_DEPTH_MAX = 3000
const TITLE_MAX = 512
const DOC_MAX = 64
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
  /** The clock for REPLICA_SECRET_CHECKPOINT_GAP_MS; Date.now by default. */
  readonly now?: () => number
}

/**
 * Who is speaking (recorder-script.ts): `doc` the document (its timeOrigin, the
 * same in every world of it), `rec` this recorder incarnation (its ids are its
 * own), `store` whether the page's own sensitivity store was there before it
 * ('kept') or is new. Any of them missing: not known (fail closed).
 */
interface Identity {
  readonly doc: string
  readonly rec: string
  readonly store: 'kept' | 'new'
}

type RecorderMessage =
  | { readonly k: 'hello'; readonly title: string; readonly vw: number; readonly vh: number; readonly who: Identity | null }
  | { readonly k: 'ev'; readonly e: RecorderEvent }
  /** `doc`: the document it came from (recorder-script.ts · sayOver): its hello may still be held behind it. */
  | { readonly k: 'over'; readonly doc: string | null }

const bounded = (value: unknown): number =>
  typeof value === 'number' && Number.isFinite(value) ? Math.min(Math.max(Math.round(value), 0), VIEWPORT_MAX) : 0

const token = (value: unknown): string | null => (typeof value === 'string' && value !== '' && value.length <= DOC_MAX ? value : null)

function identityOf(message: Record<string, unknown>): Identity | null {
  const doc = token(message.doc)
  const rec = token(message.rec)
  const store = message.store === 'kept' || message.store === 'new' ? message.store : null
  return doc === null || rec === null || store === null ? null : { doc, rec, store }
}

/**
 * Nested deeper than REPLICA_EVENT_DEPTH_MAX (arrays and objects), checked with
 * a stack of its own: every later step (sanitizing, tunnelling, JSON) recurses,
 * and a page's DOM is the page's to make as deep as it likes.
 */
function tooDeep(value: unknown): boolean {
  const stack: { readonly value: unknown; readonly depth: number }[] = [{ value, depth: 0 }]
  while (stack.length > 0) {
    const { value: one, depth } = stack.pop() as { value: unknown; depth: number }
    if (typeof one !== 'object' || one === null) continue
    if (depth >= REPLICA_EVENT_DEPTH_MAX) return true
    for (const inner of Array.isArray(one) ? one : Object.values(one)) {
      if (typeof inner === 'object' && inner !== null) stack.push({ value: inner, depth: depth + 1 })
    }
  }
  return false
}

/**
 * One message from the recorder, read strictly; null for anything that is not
 * one. What does not parse (malformed, or nested past what the parser can take)
 * or nests past the bound is `over`: the gen becomes the picture, fail closed.
 */
function readRecorderMessage(payload: string): RecorderMessage | null {
  let raw: unknown
  try {
    raw = JSON.parse(payload)
  } catch {
    return { k: 'over', doc: null }
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null
  const message = raw as Record<string, unknown>
  if (message.k === 'hello') {
    const title = typeof message.title === 'string' ? message.title.slice(0, TITLE_MAX) : ''
    return { k: 'hello', title, vw: bounded(message.vw), vh: bounded(message.vh), who: identityOf(message) }
  }
  if (message.k === 'over') return { k: 'over', doc: token(message.doc) }
  if (message.k !== 'ev') return null
  const event = message.e as RecorderEvent | undefined
  // An event that is not one, or nests past the bound: the recorder is not saying what it should. Fail closed.
  if (typeof event !== 'object' || event === null || Array.isArray(event) || typeof event.type !== 'number' || tooDeep(event)) return { k: 'over', doc: typeof message.doc === 'string' ? token(message.doc) : null }
  if (message.k === 'ev') return { k: 'ev', e: event }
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
  /** When a field turning secret last asked for a checkpoint, and the later ask waiting for the gap. */
  private secretAskedAt = Number.NEGATIVE_INFINITY
  private secretAskLater: (() => void) | null = null
  /** The gen a field turning secret made the picture. */
  private secretGen = -1
  /** The document the recorder's last hello named (identify); null before one did. */
  private doc: string | null = null
  /** A document that said it cannot be sent before its hello arrived (markOver): its hello is the picture. */
  private overNext: string | null = null
  /** The recorder incarnation the last hello named. */
  private rec: string | null = null
  /** Each recent document's sensitivity, newest last (identify). */
  private readonly documents = new Map<string, StickySecrets>()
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

  /**
   * One binding payload from the recorder. The recorder runs in a page, so what
   * it says is untrusted: anything that goes wrong reading or processing it is
   * the picture for the gen, never an exception out of here (the main process
   * must not fall over for a page). The error is logged without the payload.
   */
  accept(payload: string): void {
    try {
      this.take(payload)
    } catch (error) {
      console.error('The page replica could not process what the recorder said; the card shows the picture:', (error as Error)?.name ?? 'Error')
      try {
        this.toPicture()
      } catch {
        // Nothing more to do: the gen sends nothing.
      }
    }
  }

  private take(payload: string): void {
    const message = readRecorderMessage(payload)
    if (message === null) return
    if (message.k === 'hello') {
      const proven = this.identify(message.who)
      return this.begin(message.title, message.vw, message.vh, !proven)
    }
    if (message.k === 'over') return this.markOver(message.doc)
    if (this.hello === null || this.picture) return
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

  /**
   * WHO opens this gen, and may its copy be drawn (false: the picture, for good).
   *
   *   unknown              a hello without document, recorder or store: false.
   *   the document         its own sensitivity (replica-sticky.ts), kept for the
   *                        last REPLICA_DOCUMENTS_MAX documents: A -> B -> A, or
   *                        a page back from the back/forward cache, finds A's.
   *   a new recorder       (another `rec`) numbers its nodes anew: the old ids
   *                        name nothing (forgetIds), keys and values stay.
   *   its store is new     the page lost what it knew was secret (its world was
   *                        made again) while this Mac knows the document had
   *                        secrets: nothing proves the copy safe, false.
   */
  private identify(who: Identity | null): boolean {
    if (who === null) return false
    const known = this.documents.get(who.doc)
    const sticky = known ?? new StickySecrets()
    // Newest last; the oldest document is forgotten past the bound.
    this.documents.delete(who.doc)
    this.documents.set(who.doc, sticky)
    while (this.documents.size > REPLICA_DOCUMENTS_MAX) this.documents.delete(this.documents.keys().next().value as string)
    const fresh = who.doc !== this.doc || who.rec !== this.rec
    if (who.doc !== this.doc) this.controls.useDocument(sticky)
    if (fresh) sticky.forgetIds()
    this.doc = who.doc
    this.rec = who.rec
    // A document that ever showed a payment field stays the picture, whoever records it now.
    if (sticky.payment) return false
    return !(fresh && who.store === 'new' && !sticky.isEmpty())
  }

  /** Is this id's field masked on the copy (secret, or ever secret in this document)? For the intents' edits. */
  masked(id: number): boolean {
    return this.controls.masked(id)
  }

  /** A new gen; `picture`: it may not be drawn at all (identify), said so in its hello and nothing more sent. */
  private begin(title: string, vw: number, vh: number, picture = false): void {
    if (this.overNext !== null && this.overNext === this.doc) {
      this.overNext = null
      picture = true
    }
    this.cancelFlush?.()
    this.cancelFlush = null
    this.currentGen += 1
    this.hello = {
      t: 'rhello',
      v: 1,
      gen: this.currentGen,
      title: scrubSecrets(title, this.controls.secretValues()),
      vw,
      vh,
      ...(picture ? { picture: true as const } : {})
    }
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
    // A payment field in the document: picture-only, this event not sent (shared/replica-sanitize.ts · isPaymentField).
    if (this.controls.overflowed || this.controls.paymentSeen) return this.toPicture()
    // A field that became secret after the snapshot: the phone holds it in the clear (REPLICA_SECRET_CHECKPOINT_GAP_MS).
    if (this.controls.takeBecameSecret()) return this.turnedSecret()
    const text = JSON.stringify(this.tunnel(sanitizeRecordedEvent(event, this.controls.lookup, this.controls.stuck)))
    if (text.length + 2 > REPLICA_MUTATION_MAX) return this.toPicture()
    this.pending.push(text)
    if (this.cancelFlush === null) {
      this.cancelFlush = (this.options.schedule ?? defaultSchedule)(() => this.flush(), this.options.flushMs ?? REPLICA_FLUSH_MS)
    }
  }

  private snapshot(event: RecorderEvent): void {
    this.controls.update(event)
    // A payment field in the document: picture-only, this event not sent (shared/replica-sanitize.ts · isPaymentField).
    if (this.controls.overflowed || this.controls.paymentSeen) return this.toPicture()
    const events = [...(this.meta ? [this.meta] : []), sanitizeRecordedEvent(event, this.controls.lookup, this.controls.stuck)].map((one) => this.tunnel(one))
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

  /** One sanitized event with its resource URLs replaced by this gen's refs, and the document's secret values blanked (the backstop). */
  private tunnel(event: RecorderEvent): unknown {
    return scrubSecrets(tunnelEvent(event, this.options.salt ?? '', this.refs).event, this.controls.secretValues())
  }

  private record(message: ReplicaMutations): void {
    this.history.push(message)
    this.historyBytes += message.ops.length
    this.broadcastEach((encoding) => [this.batchIn(message, encoding)])
  }

  /** The picture now; a checkpoint once per gen and at most once per gap (REPLICA_SECRET_CHECKPOINT_GAP_MS). */
  private turnedSecret(): void {
    // For now, not for good: every path below leads to a checkpoint (asked now, later, or already), a fresh gen.
    this.toPicture(true)
    this.secretGen = this.currentGen
    if (this.checkpointAsked || this.secretAskLater !== null) return
    const now = (this.options.now ?? Date.now)()
    const wait = this.secretAskedAt + REPLICA_SECRET_CHECKPOINT_GAP_MS - now
    if (wait <= 0) return this.askSecretCheckpoint(now)
    this.secretAskLater = (this.options.schedule ?? defaultSchedule)(() => {
      this.secretAskLater = null
      // Only while the gen on screen is one a secret field turned into the picture: a new document needs no repair.
      if (this.secretGen === this.currentGen && this.picture && !this.checkpointAsked) this.askSecretCheckpoint((this.options.now ?? Date.now)())
    }, wait)
  }

  private askSecretCheckpoint(now: number): void {
    this.secretAskedAt = now
    this.checkpointAsked = true
    this.options.checkpoint()
  }

  /**
   * The recorder says nothing more of this document can be sent (too big, unsafe). For the document on screen
   * that is now; for another one whose hello is still held (the verify gate keeps it until the Mac's check) it is
   * remembered, and that document's hello is the picture (begin).
   */
  private markOver(doc: string | null): void {
    if (doc !== null && doc !== this.doc) {
      this.overNext = doc
      return
    }
    this.toPicture()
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

  /**
   * The gen sends nothing more. `pending`: only until the checkpoint a field
   * turning secret asked for (ReplicaHello · pending, the phone keeps its line);
   * otherwise for good, and the phone stops.
   */
  private toPicture(pending = false): void {
    if (this.hello === null || this.picture) return
    this.cancelFlush?.()
    this.cancelFlush = null
    this.hello = { ...this.hello, picture: true, ...(pending ? { pending: true as const } : {}) }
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
