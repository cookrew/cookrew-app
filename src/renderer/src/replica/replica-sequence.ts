/**
 * WHICH REPLICA MESSAGES THE PHONE DRAWS, AND IN WHAT ORDER (a pure step function).
 *
 * The Mac's order for one gen (main/replica/replica-session.ts): its hello,
 * every snapshot chunk, then the change batches recorded after that snapshot,
 * numbered from 1. A phone that joins or asks again (rresync) gets the gen from
 * its start the same way, hello first. So on this line:
 *
 *   - a hello of the current gen or a newer one starts the gen over: a snapshot
 *     follows, and until it is whole the last replica stays on screen;
 *   - a batch counts from the snapshot that has begun arriving: batches that
 *     come while its chunks still do are held, and applied once it is mounted;
 *     a chunk after the snapshot is mounted is a repeat (a resend starts with
 *     a hello);
 *   - after a mounted snapshot, batch `n + 1` follows batch `n`. A repeat is
 *     dropped. A gap asks for the gen again (rresync) and nothing after the gap
 *     is applied: the next thing that counts is the hello the Mac answers with;
 *   - anything of an older gen is ignored;
 *   - a snapshot's chunks are all of one encoding (shared/replica-wire.ts ·
 *     ReplicaEncoding): a chunk in another starts the snapshot over, like one
 *     with another count of parts. Steps carry the messages as they came;
 *     opening a compressed one is the applier's (replica-apply.ts).
 *
 * The replica gives up (back to the picture) when the page says it cannot be
 * copied (hello{picture}), when it is bigger than the wire allows, when more
 * batches wait behind an unfinished snapshot than a phone may be behind, or
 * when gaps keep coming with nothing applied between them.
 *
 * hello{picture, pending} is NOT the end: a field turned secret on the Mac and a
 * masked snapshot is coming as a newer gen. The copy is taken down at once
 * (`clear`: it holds that field in the clear), nothing more of that gen is
 * drawn, and the next gen is waited for like a first one (the run's mount wait
 * bounds it).
 */
import {
  REPLICA_QUEUE_MAX,
  REPLICA_SNAPSHOT_CHUNK,
  REPLICA_SNAPSHOT_MAX,
  orderedSnapshot,
  type ReplicaDown,
  type ReplicaHello,
  type ReplicaMutations,
  type ReplicaSnapshot,
  type ReplicaUp
} from '../../../shared/replica-wire'

/** Gaps in a row, with no batch applied between them, before the replica gives up. */
export const REPLICA_RESYNC_MAX = 3

/** The most chunks a snapshot inside REPLICA_SNAPSHOT_MAX can have. */
const PARTS_MAX = Math.ceil(REPLICA_SNAPSHOT_MAX / REPLICA_SNAPSHOT_CHUNK)

/** Why the card is the picture and not the replica. */
export type ReplicaReason =
  /** The Mac said this page cannot be copied faithfully (hello{picture}). */
  | 'page'
  /** Bigger than the wire carries, or too far behind. */
  | 'overflow'
  /** Gaps kept coming. */
  | 'unsteady'
  /** What came could not be drawn. */
  | 'broken'
  /** The replica line closed under a drawn copy. */
  | 'closed'
  /** The replica line failed or closed before a copy was drawn (the Mac's switch off, a refused socket). */
  | 'refused'
  /** No copy was drawn within REPLICA_MOUNT_MS (replica-run.ts): a card is never left empty. */
  | 'timeout'
  /** The only way to the Mac is the relay in the clear: a page's text does not go that way. */
  | 'unsealed'

export interface ReplicaSequence {
  readonly hello: ReplicaHello | null
  /** Chunks of the snapshot that has begun on this line, or null when none is coming. */
  readonly parts: readonly ReplicaSnapshot[] | null
  readonly bytes: number
  /** Batches that came while the snapshot was still coming. */
  readonly held: readonly ReplicaMutations[]
  /** A snapshot of `hello.gen` is mounted, and batches after it may be applied. */
  readonly mounted: boolean
  /** The last batch applied since that snapshot (0: none yet). */
  readonly last: number
  /** A gap was found: nothing counts until the next snapshot begins. */
  readonly stale: boolean
  readonly resyncs: number
  readonly ended: ReplicaReason | null
}

export type ReplicaStep =
  /** Every chunk of the snapshot, in part order, all of one encoding. */
  | { readonly kind: 'mount'; readonly hello: ReplicaHello; readonly chunks: readonly ReplicaSnapshot[] }
  | { readonly kind: 'apply'; readonly gen: number; readonly seq: number; readonly batch: ReplicaMutations }
  | { readonly kind: 'send'; readonly msg: ReplicaUp }
  | { readonly kind: 'fallback'; readonly reason: ReplicaReason }
  /** Take the copy down now and wait for the next gen (hello{picture, pending}). */
  | { readonly kind: 'clear' }

export interface ReplicaStepResult {
  readonly state: ReplicaSequence
  readonly steps: readonly ReplicaStep[]
}

export const REPLICA_START: ReplicaSequence = {
  hello: null,
  parts: null,
  bytes: 0,
  held: [],
  mounted: false,
  last: 0,
  stale: false,
  resyncs: 0,
  ended: null
}

const nothing = (state: ReplicaSequence): ReplicaStepResult => ({ state, steps: [] })

const end = (state: ReplicaSequence, reason: ReplicaReason): ReplicaStepResult => ({
  state: { ...state, ended: reason, parts: null, held: [], mounted: false },
  steps: [{ kind: 'fallback', reason }]
})

/** The state after the line said `msg`, and what to do about it. */
export function stepReplica(state: ReplicaSequence, msg: ReplicaDown): ReplicaStepResult {
  if (state.ended !== null) return nothing(state)
  if (msg.t === 'rhello') return onHello(state, msg)
  // A tile is not part of the gen's order: it paints beside the copy (replica-tiles.ts), never in sequence.
  if (msg.t === 'rtile') return nothing(state)
  if (state.hello === null || msg.gen !== state.hello.gen) return nothing(state)
  // A gen taken down for a field gone secret draws nothing more: only a newer gen's hello moves on.
  if (state.hello.picture === true) return nothing(state)
  return msg.t === 'rsnap' ? onSnapshot(state, msg) : onBatch(state, msg)
}

/** Ends the replica from outside (the line closed, the card closed). */
export function endReplica(state: ReplicaSequence, reason: ReplicaReason): ReplicaStepResult {
  return state.ended === null ? end(state, reason) : nothing(state)
}

function onHello(state: ReplicaSequence, hello: ReplicaHello): ReplicaStepResult {
  if (state.hello !== null && hello.gen < state.hello.gen) return nothing(state)
  if (hello.picture === true && hello.pending === true) return { state: { ...REPLICA_START, hello }, steps: [{ kind: 'clear' }] }
  if (hello.picture === true) return end(state, 'page')
  // The last replica stays drawn until this gen's snapshot replaces it; nothing is applied to it meanwhile.
  return nothing({ ...REPLICA_START, hello, resyncs: hello.gen === state.hello?.gen ? state.resyncs : 0 })
}

function onSnapshot(state: ReplicaSequence, chunk: ReplicaSnapshot): ReplicaStepResult {
  // A gen's snapshot is mounted once; the Mac sends it again only after a hello, so a chunk now is a repeat.
  if (state.mounted) return nothing(state)
  if (chunk.parts > PARTS_MAX) return end(state, 'overflow')
  // The first chunk of a snapshot starts a new count: what was held, or stale, belonged to the old one.
  const begun = state.parts === null || state.parts[0]?.parts !== chunk.parts || state.parts[0]?.enc !== chunk.enc
  const parts = begun ? [] : state.parts ?? []
  if (parts.some((had) => had.part === chunk.part)) return nothing(state)
  const bytes = (begun ? 0 : state.bytes) + chunk.data.length
  if (bytes > REPLICA_SNAPSHOT_MAX) return end(state, 'overflow')
  const next: ReplicaSequence = {
    ...state,
    parts: [...parts, chunk],
    bytes,
    held: begun ? [] : state.held,
    stale: false
  }
  const chunks = orderedSnapshot(next.parts ?? [], chunk.gen)
  if (chunks === null || state.hello === null) return nothing(next)
  const mounted: ReplicaSequence = { ...next, parts: null, bytes: 0, held: [], mounted: true, last: 0 }
  const mount: ReplicaStep = { kind: 'mount', hello: state.hello, chunks }
  return next.held.reduce<ReplicaStepResult>(
    (done, batch) => {
      const after = onBatch(done.state, batch)
      return { state: after.state, steps: [...done.steps, ...after.steps] }
    },
    { state: mounted, steps: [mount] }
  )
}

function onBatch(state: ReplicaSequence, batch: ReplicaMutations): ReplicaStepResult {
  if (state.parts !== null) {
    if (state.held.length >= REPLICA_QUEUE_MAX) return end(state, 'overflow')
    return nothing({ ...state, held: [...state.held, batch] })
  }
  // No snapshot to count from: before the first one began, or behind a gap.
  if (!state.mounted || state.stale) return nothing(state)
  if (batch.seq <= state.last) return nothing(state)
  if (batch.seq === state.last + 1) {
    return {
      state: { ...state, last: batch.seq, resyncs: 0 },
      steps: [{ kind: 'apply', gen: batch.gen, seq: batch.seq, batch }]
    }
  }
  const resyncs = state.resyncs + 1
  if (resyncs > REPLICA_RESYNC_MAX) return end(state, 'unsteady')
  return {
    state: { ...state, stale: true, resyncs },
    steps: [{ kind: 'send', msg: { t: 'rresync', gen: batch.gen, have: state.last } }]
  }
}
