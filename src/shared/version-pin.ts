/**
 * VERSION PINS (marketplace §10) — the data contract, published ahead of the
 * rail visual so Fresco, Magpie and the M1 installer all build against one
 * shape. Nothing here renders; the marker is Fresco's.
 *
 * The invariant the whole feature rests on: exporting or calling an agent never
 * mutates its original session. Every import and every remote call forks a copy
 * of the transcript, and that fork is a VERSION — v1, v2, … — pinned at the
 * transcript point it was cut from.
 *
 * A pin is a THIRD marker class on the rail, beside turn diamonds and
 * compact/rewind checkpoints. It extends the rail's grammar and never forks it:
 * pins live in the same anchor space as ticks, so the existing strict-eval
 * gates (including F6's marker↔focused-tag Y-alignment) apply to them
 * unchanged.
 *
 * WHY THE STORED FORM IS A LINE AND THE RENDERED FORM IS A FRACTION.
 * `scrollLine` is Forge's monotonic coordinate — tmux history_size at the
 * moment the pin was cut. A fraction is that line measured against the CURRENT
 * history size, so it moves up the rail as the session grows, exactly like a
 * tick for the same content. Storing the fraction instead would freeze a pin at
 * the ratio it had when cut and slide it off its own transcript point after the
 * next turn. Pins are permanent, named and addressable; a pin that drifts is a
 * pin that lies.
 */

/** Persisted form. */
export interface VersionPinRecord {
  /** 1-based, monotonic, never reused. V1, V2, … */
  version: number
  /**
   * THE PIN'S IDENTITY — a content address of what this version IS (S1c / R31).
   *
   * The version NUMBER is a label the author reads; it is not identity, because
   * `nextVersion` is `highest + 1` over LOCAL records, so two machines offline
   * both cut "V2" with different content and a session pinned to "V2" then means
   * two different things. The content address cannot collide that way: a session
   * pins THIS, so it is never ambiguous about the bytes it runs, and two offline
   * "V2"s become a DETECTABLE collision at sync (two labels, two ids) rather than
   * a silent substitution nobody can see.
   *
   * Optional, and this file computes none of it: the hash is of the pinned
   * content, which lives in main (the transcript / manifest), and `version-pin`
   * is renderer-imported and stays free of `node:crypto`. A record without it is
   * a legacy pin from before S1c; the comparisons below fall back to the number,
   * which is exactly the ambiguous behaviour S1c replaces — so absence is
   * tolerated, never preferred.
   */
  pinId?: string
  /**
   * The checkpoint IDENTITY (T-number) the pin was cut at. This is what the
   * pin means; where it lands is derived from the rows actually drawn.
   */
  atIndex: number
  /**
   * The checkpoint's MESSAGE UUID — the identity that survives compaction
   * renumbering (checkpoint-session-alignment). A /compact rotates the
   * session file and the rail renumbers from T1 while the ledger's indices
   * continue, so `atIndex` alone can come to name a different turn than the
   * one the pin was cut at. The uuid cannot: both the trace and the ledger
   * carry it for the same turn. When present it is THE anchor; `atIndex`
   * remains the display/legacy key. Absent on pins cut before this field
   * existed — the startup re-key (main/pin-rekey.ts) backfills what the
   * ledger can still resolve.
   */
  atUuid?: string
  /**
   * tmux history_size at cut time. Kept because it is what a JUMP needs — it
   * is NOT the rail anchor. Anchoring on it was the v1 bug: line space and
   * render space have different denominators and drift apart.
   */
  scrollLine: number
  /** Wall clock of the cut. */
  cutAt: number
  /** Content address of the manifest published from this pin, when published. */
  manifestId?: string
}

/** A row as the rail actually lays it out — identity plus array order. */
export interface RailRow {
  index: number
  /**
   * The row's trace identity (its block's message uuid), when known. Pins
   * with an `atUuid` anchor on THIS, not on `index` — the index is a display
   * ordinal that a /compact renumbers out from under a stored pin.
   */
  id?: string
}

/**
 * The next version to cut. Past the HIGHEST, not the count: versions are
 * addressable identity, so a deleted pin must never hand its number to a later
 * cut — that would alias two different transcripts under one name.
 */
export function nextVersion(records: readonly VersionPinRecord[]): number {
  let highest = 0
  for (const r of records) if (r.version > highest) highest = r.version
  return highest + 1
}

export interface CutOptions {
  /** The checkpoint identity being pinned — what the pin MEANS. */
  atIndex: number
  /** The checkpoint's message uuid — the compaction-proof anchor (see
   *  VersionPinRecord.atUuid). Omitted when the cutter has no uuid to give. */
  atUuid?: string
  /** Transcript coordinate for jumps; not the rail anchor (R17). */
  scrollLine: number
  cutAt: number
  manifestId?: string
  /** The content address of this version (S1c). Computed by main, stored here. */
  pinId?: string
}

/**
 * Cut a version. Returns a NEW record and leaves the pin list alone — the whole
 * §10 invariant is that producing a version never writes back into what it was
 * produced from, and a cut that appended in place would be the first violation.
 * An unpublished cut omits `manifestId` rather than storing null, so "was this
 * published" is a presence question with one answer.
 */
export function cutVersionPin(
  records: readonly VersionPinRecord[],
  options: CutOptions
): VersionPinRecord {
  return {
    version: nextVersion(records),
    atIndex: options.atIndex,
    ...(options.atUuid !== undefined ? { atUuid: options.atUuid } : {}),
    scrollLine: options.scrollLine,
    cutAt: options.cutAt,
    ...(options.manifestId !== undefined ? { manifestId: options.manifestId } : {}),
    ...(options.pinId !== undefined ? { pinId: options.pinId } : {})
  }
}

