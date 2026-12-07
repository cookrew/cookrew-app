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
 *     (`lresync`). An update is counted in the order when it is handed out to
 *     be drawn, not when drawing it finishes: opening gzip is async, so the
 *     next delta can arrive while the one before is still opening, and it is
 *     still the next in order. A whole list is the new base as soon as it is
 *     accepted, so the deltas after it queue behind it while it opens;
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
  /** The latest generation accepted for drawing, possibly still opening its first list. */
  acceptedGen(): number | null
  /** The update actually on screen (the last list mounted or delta applied), or null before the first list. */
  drawn(): { readonly gen: number; readonly seq: number } | null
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

/** A delta applies only on the update before it that actually landed: a list that failed to open is not one. */
export const deltaAppliesOn = (
  base: { readonly gen: number; readonly seq: number } | null,
  update: WholeUpdate
): boolean => base !== null && update.gen === base.gen && update.seq === base.seq + 1

/** Gaps within this window that give up: a line that keeps losing order is not drawn from. */
export const LAYOUT_GAP_WINDOW_MS = 10_000

export function createLayoutSequence(now: () => number = Date.now): LayoutSequence {
  let gen: number | null = null
  /** The gen and seq of the last update accepted to be drawn, whether or not it has been drawn yet. */
  let issuedGen: number | null = null
  let issuedSeq = 0
  let acceptedList: { gen: number; seq: number } | null = null
  /** The gen and seq of the last update actually drawn (a list mounted or a delta applied). */
  let drawnGen: number | null = null
  let drawnSeq = 0
  /** A gap since the last accepted list: its resync list has not been accepted yet. */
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
      if (issuedGen !== null && (a.gen < issuedGen || (a.gen === issuedGen && a.seq <= issuedSeq))) return NONE
      // Accepted now, not when it is drawn: the deltas after it are relative to it, and the draw chain keeps
      // their order, so they can follow while it still opens. Dropping them and then reading the next one as a
      // gap would ask for a list on every slow list.
      issuedGen = a.gen
      issuedSeq = a.seq
      acceptedList = { gen: a.gen, seq: a.seq }
      awaitingList = false
      return { kind: 'draw', update }
    }
    // An update whose draw is still opening has already taken its place in the order.
    if (issuedGen === null || a.gen !== issuedGen || awaitingList) return NONE
    if (a.seq <= issuedSeq) return NONE
    if (a.seq !== issuedSeq + 1) return gap(a.gen)
    issuedSeq = a.seq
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
      // An update of a gen already replaced (a new list was accepted while this one was opening) is nobody's
      // now: its failure must not ask the new gen to resync, nor count towards giving up.
      const current = issuedGen ?? gen
      if (current !== null && update.gen < current) return NONE
      if (acceptedList?.gen === update.gen && update.seq < acceptedList.seq) return NONE
      // A delta that followed a list that did not open cannot apply to the old one either; the resync that
      // list's failure asked for already covers it. (A list failing here still counts: that is the second gap.)
      if (awaitingList && update.kind === 'delta') return NONE
      return gap(update.gen)
    },
    mounted(at, seq) {
      gen = at
      drawnGen = at
      drawnSeq = seq
      // The list can be mounted after deltas that follow it were already accepted (they are queued behind
      // it): never move the order back to its seq.
      if (issuedGen === null || at > issuedGen || (at === issuedGen && seq > issuedSeq)) {
        issuedGen = at
        issuedSeq = seq
      }
      // A gap after this list was accepted must remain pending until a replacement is accepted.
      if (!awaitingList && acceptedList?.gen === at && seq >= acceptedList.seq) failures = 0
    },
    applied(seq) {
      // Acceptance owns the issued cursor; a completed draw may belong to an older generation.
      if (drawnGen !== null) drawnSeq = seq
      if (!awaitingList && acceptedList?.gen === drawnGen && seq >= acceptedList.seq) failures = 0
    },
    gen: () => gen,
    acceptedGen: () => issuedGen,
    drawn: () => (drawnGen === null ? null : { gen: drawnGen, seq: drawnSeq })
  }
}
