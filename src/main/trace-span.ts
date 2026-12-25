// HOW MANY BYTES OF ITS FILE THE LAST BLOCK SPANS (trace.ts, stream-finality.ts).
//
// Split from trace.ts: the sums the reader carries beside the parser, and
// their ceiling. A kept document carries the running sum and the count of
// lines it runs on (kept-documents.ts), so this file is in the digest a
// document is trusted by (scripts/turn-parsers-digest.mjs): after a change
// here no daemon goes on from a sum made the old way.

/**
 * The finality read's ceiling. Past this the answer is "unknown", which reads
 * as OPEN — the conservative direction stream-finality.ts has always taken.
 *
 * 8 MiB is roughly forty times the largest single exchange measured on the
 * owner's machine and still one bounded read; a turn whose own records run
 * longer than that is a turn nobody can settle cheaply, and freezing a card
 * on a "still working" is far cheaper than a multi-megabyte read per poll.
 */
export const TAIL_BLOCK_SPAN_CAP = 8 * 1024 * 1024

/**
 * The LAST block's own byte span: its opening line, to EOF.
 *
 * SUMMED BACKWARDS, over one exchange's lines only. A forward prefix over the
 * whole file would be exact for every block and costs 1.5 s on a 142 MB
 * transcript (measured 2026-09-07) — a price every ingest would pay for an
 * answer only the tail ever needs. This is O(the tail exchange).
 *
 * The sum is a LOWER-BOUND-SAFE approximation of the span: blank lines are
 * dropped before this parser sees them (readLines pushes only non-empty
 * lines), so a transcript with blank lines inside its last exchange yields a
 * span slightly SHORT of the truth. stream-finality.ts adds its own backoff
 * for that, and a window that opens mid-record simply drops its torn first
 * line the way every window here already does.
 */
/**
 * tailBlockSpan without the lines: the bytes of the complete lines from the
 * last block's opener on, carried across appends as a running sum.
 *
 * `before` lines were fed earlier and `held` is their sum; `fresh` were just
 * fed. Openers only move forward, so the last one is either the opener `held`
 * was summed from (an append inside the open exchange: add the fresh lines)
 * or one inside `fresh` (sum the fresh lines from it). Past
 * TAIL_BLOCK_SPAN_CAP the exact figure stops mattering — the finality read
 * declines anything that large — so the sum stops there, as tailBlockSpan's
 * does.
 */
export function tailLineBytesAfter(
  blockLines: readonly number[],
  before: number,
  fresh: readonly string[],
  held: number | undefined
): number | undefined {
  const opener = blockLines[blockLines.length - 1]
  if (opener === undefined || opener < 0) return undefined
  const start = opener >= before ? opener - before : 0
  let span = opener >= before ? 0 : held
  if (span === undefined || start > fresh.length) return undefined
  for (let at = start; at < fresh.length && span <= TAIL_BLOCK_SPAN_CAP; at += 1) {
    span += Buffer.byteLength(fresh[at]) + 1
  }
  return span
}

export function tailBlockSpan(
  lines: readonly string[],
  blockLines: readonly number[],
  remainderBytes: number
): number | undefined {
  const from = blockLines[blockLines.length - 1]
  if (from === undefined || from < 0 || from >= lines.length) return undefined
  let span = remainderBytes
  for (let at = lines.length - 1; at >= from; at -= 1) {
    span += Buffer.byteLength(lines[at]) + 1
    // BOUNDED: a runaway exchange stops costing arithmetic the moment it is
    // past anything the finality read would agree to open.
    if (span > TAIL_BLOCK_SPAN_CAP) return span
  }
  return span
}
