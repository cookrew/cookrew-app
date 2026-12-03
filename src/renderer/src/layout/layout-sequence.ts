/**
 * WHICH LAYOUT UPDATES THE PHONE DRAWS, AND IN WHAT ORDER (pure; layout-run.ts opens and applies them).
 *
 * The Mac's order for one gen (a document): a whole list, then deltas numbered
 * on from it (seq + 1 each). On this line:
 *
 *   - an update arrives in parts; parts of one (kind, gen, seq) are put
 *     together, all of one encoding; a part of another update while one is
 *     still coming drops the unfinished one (a delta lost that way is a gap);
 *   - a list of the current gen or a newer one is drawn whenever it is whole,
 *     and the count goes on from its seq; a list of an older gen is ignored;
 *   - a delta applies only on a list of its own gen, and only as seq + 1; a
 *     repeat is dropped; a gap asks the Mac for the whole list again
 *     (`lresync`) and nothing is applied until that list comes;
 *   - a second gap (or a delta that did not fit) with nothing applied between
 *     them gives up: the card is the picture ('unsteady').
 */
import { LAYOUT_PARTS_MAX, type LayoutUpdate } from '../../../shared/layout-wire'

/** A whole update, as it travelled (the run opens gzip and reads the JSON). */
export interface WholeUpdate {
  readonly kind: 'list' | 'delta'
  readonly gen: number
  readonly seq: number
  readonly echo: number
  readonly parts: readonly string[]
  readonly enc?: 'gzip'
}

export type SequenceStep =
  | { readonly kind: 'draw'; readonly update: WholeUpdate }
  | { readonly kind: 'resync'; readonly gen: number }
  | { readonly kind: 'unsteady' }
  | { readonly kind: 'none' }

export interface LayoutSequence {
  take(part: LayoutUpdate): SequenceStep
  /** The list or delta that was drawn did not fit (bad JSON, a delta that does not apply): as a gap. */
  failed(update: WholeUpdate): SequenceStep
  /** A list of `gen` at `seq` is on screen. */
  mounted(gen: number, seq: number): void
  /** A delta was applied. */
  applied(seq: number): void
  /** The gen on screen, or null before the first list. */
  gen(): number | null
}

interface Assembly {
  readonly kind: 'list' | 'delta'
  readonly gen: number
  readonly seq: number
  readonly echo: number
  readonly enc: 'gzip' | undefined
  readonly parts: (string | undefined)[]
  got: number
}

const NONE: SequenceStep = { kind: 'none' }

/** Gaps within this window that give up: a line that keeps losing order is not drawn from. */
export const LAYOUT_GAP_WINDOW_MS = 10_000

export function createLayoutSequence(now: () => number = Date.now): LayoutSequence {
  let gen: number | null = null
  let lastSeq = 0
  /** Waiting for a whole list: before the first, and after a resync. */
  let awaitingList = true
  /** A gap since the last delta applied: the next one gives up. */
  let failures = 0
  let gaps: number[] = []
  let assembly: Assembly | null = null

  function gap(at: number): SequenceStep {
    failures += 1
    const t = now()
    gaps = [...gaps.filter((when) => t - when < LAYOUT_GAP_WINDOW_MS), t]
    awaitingList = true
    assembly = null
    if (failures >= 2 || gaps.length >= 3) return { kind: 'unsteady' }
    return { kind: 'resync', gen: at }
  }

  function whole(a: Assembly): SequenceStep {
    const update: WholeUpdate = { kind: a.kind, gen: a.gen, seq: a.seq, echo: a.echo, parts: a.parts as string[], ...(a.enc ? { enc: a.enc } : {}) }
    if (a.kind === 'list') {
      if (gen !== null && a.gen < gen) return NONE
      return { kind: 'draw', update }
    }
    if (gen === null || a.gen !== gen || awaitingList) return NONE
    if (a.seq <= lastSeq) return NONE
    if (a.seq !== lastSeq + 1) return gap(a.gen)
    return { kind: 'draw', update }
  }

  return {
    take(part) {
      if (part.parts > LAYOUT_PARTS_MAX) return NONE
      if (gen !== null && part.gen < gen) return NONE
      const same = assembly !== null && assembly.kind === part.kind && assembly.gen === part.gen && assembly.seq === part.seq
      if (!same || (assembly !== null && (assembly.enc !== part.enc || assembly.parts.length !== part.parts))) {
        const dropped = assembly
        assembly = { kind: part.kind, gen: part.gen, seq: part.seq, echo: part.echo, enc: part.enc, parts: new Array<string | undefined>(part.parts).fill(undefined), got: 0 }
        // An unfinished delta of the gen on screen that will never be whole: a gap.
        if (dropped !== null && dropped.kind === 'delta' && dropped.gen === gen && !awaitingList && part.kind === 'delta') {
          const step = gap(dropped.gen)
          return step
        }
      }
      const a = assembly as Assembly
      if (a.parts[part.part] !== undefined) return NONE
      a.parts[part.part] = part.data
      a.got += 1
      if (a.got < a.parts.length) return NONE
      assembly = null
      return whole(a)
    },
    failed(update) {
      if (update.kind === 'list' && gen !== null && update.gen < gen) return NONE
      return gap(update.gen)
    },
    mounted(at, seq) {
      gen = at
      lastSeq = seq
      awaitingList = false
      // A list drawn mends the order; only gaps close together (the window) give up.
      failures = 0
    },
    applied(seq) {
      lastSeq = seq
      failures = 0
    },
    gen: () => gen
  }
}
