/**
 * WHICH AGENT'S LEDGER THIS PROCESS JUST WROTE.
 *
 * TurnStore.loadAll answers for every agent there ever was, and used to stat
 * three files for each one on every call to learn that nothing had moved. Every
 * writer of those files is in this process (scrape-history.ts, turn-annotations.ts,
 * TurnStore.remove), so they say so here, and a reader looks again at only the
 * agents named since it last looked. A write by anyone else (a repair tool) is
 * named by ledger-watch.ts, and found by the reader's own periodic walk if not.
 *
 * By agent, not by directory: two stores over different directories at most
 * look once more than they had to.
 */
let writes = 0
const lastWrite = new Map<string, number>()

/** Say it AFTER the bytes moved, and on a failure too: a failed write may have landed in part. */
export function noteLedgerWrite(safeId: string): void {
  writes += 1
  lastWrite.set(safeId, writes)
}

/** The count of writes so far: what a reader remembers it has seen. */
export function ledgerWrites(): number {
  return writes
}

/** The agents written since a reader saw `seen`. */
export function ledgersWrittenSince(seen: number): string[] {
  if (seen >= writes) return []
  return [...lastWrite].flatMap(([id, at]) => (at > seen ? [id] : []))
}
