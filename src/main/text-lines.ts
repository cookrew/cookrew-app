/**
 * WHOLE LINES OUT OF TEXT THAT ARRIVES IN CHUNKS, in time linear in the text.
 *
 * Every reader of a line-delimited stream here did `buffer += chunk` and then
 * looked for a newline from the start of the buffer. A line longer than one
 * chunk was searched again from its first character each time a chunk
 * extended it, and the search first copied the pieces into one string: a 4 MB
 * frame arriving in 16 KB pieces moved 500 MB. Measured 2026-12-25 on the
 * registry's line (canvas-link.ts): 1.0% of the main thread in steady state
 * and 5.8% in the minute after a restart, all of it in that loop.
 *
 * Here a newline is looked for only in what just arrived, and the pieces of a
 * line that has not ended are joined once, when its newline comes.
 */

/**
 * A reader of chunks: hand it each one, and `onLine` is called in order for
 * every line the chunk completes, without its newline. An empty line is a
 * line. When `onLine` throws, the line it was given is spent and the rest of
 * that chunk is split on the next call, as the `buffer` loops did.
 */
/**
 * `textLines` for a line ANOTHER MACHINE wrote (a relay, the registry, a door): what `onLine` throws costs
 * that line and nothing else. A stream's `data` listener has nobody behind it, so an exception there is an
 * uncaught one, and an uncaught one ends the daemon and every agent's turn with it (process-guards.ts). One
 * frame a peer made wrong, by mistake or on purpose, must never be worth that. `onFault` hears of each, and
 * what it throws is dropped too: the report must not be what ends the process.
 */
/** A fault's kind for a log line: its code or its class, never its message, which can quote the peer. */
export const faultKind = (error: unknown): string =>
  error instanceof Error ? ((error as NodeJS.ErrnoException).code ?? error.name) : 'not an error'

export function peerLines(onLine: (line: string) => void, onFault: (error: unknown) => void): (chunk: string) => void {
  return textLines((line) => {
    try {
      onLine(line)
    } catch (error) {
      try {
        onFault(error)
      } catch {
        // Nothing to add.
      }
    }
  })
}

export function textLines(onLine: (line: string) => void): (chunk: string) => void {
  /** The pieces of the line that has not ended, oldest first. */
  let pieces: string[] = []
  /** The chunk being split and where its unsplit part begins; past its end between calls. */
  let text = ''
  let from = 0
  return (chunk) => {
    text = from < text.length ? text.slice(from) + chunk : chunk
    from = 0
    for (let at = text.indexOf('\n'); at >= 0; at = text.indexOf('\n', from)) {
      const tail = text.slice(from, at)
      const line = pieces.length === 0 ? tail : pieces.join('') + tail
      pieces = []
      from = at + 1
      onLine(line)
    }
    // Appended in place: a copy per chunk would be quadratic in the chunks of one long line.
    if (from < text.length) pieces.push(from === 0 ? text : text.slice(from))
    text = ''
    from = 0
  }
}
