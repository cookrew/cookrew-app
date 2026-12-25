import { closeSync, fstatSync, openSync, readSync } from 'node:fs'

/**
 * A FILE GROWING WITHOUT BOUND, READ BY LINES WITHOUT ONE STRING OF ALL OF IT.
 *
 * Node refuses a string past about 512 MB (buffer · MAX_STRING_LENGTH): a
 * transcript or a ledger read with `readFileSync(file, 'utf8').split('\n')`
 * throws ERR_STRING_TOO_LONG past that, and a reader that then keeps nothing
 * reads the whole file again on its next call. Spans of bytes cut at their
 * last newline never build one string of the whole file (session-sync.ts ·
 * feedSpans is the same idea, for a parser fed as bytes arrive).
 */

export const FILE_LINE_SPAN_BYTES = 32 * 1024 * 1024
const NEWLINE = 0x0a

/**
 * Every line of the bytes [0, size) that `read(start, end)` gives (at most
 * `span` bytes a call), exactly as `text.split('\n')` gives them: a file that
 * ends in a newline ends in one empty line.
 */
export function eachLineOf(
  read: (start: number, end: number) => Buffer,
  size: number,
  line: (text: string) => void,
  span = FILE_LINE_SPAN_BYTES
): void {
  let at = 0
  let carry = Buffer.alloc(0)
  while (at < size) {
    const piece = read(at, Math.min(at + span, size))
    if (piece.length === 0) break
    at += piece.length
    const data = carry.length === 0 ? piece : Buffer.concat([carry, piece])
    const boundary = data.lastIndexOf(NEWLINE)
    if (boundary === -1) {
      // A line longer than a span so far: held as bytes until its newline (or the end).
      carry = Buffer.from(data)
      continue
    }
    for (const text of data.toString('utf8', 0, boundary).split('\n')) line(text)
    // A copy: a view would keep the whole span alive behind a few bytes.
    carry = Buffer.from(data.subarray(boundary + 1))
  }
  line(carry.toString('utf8'))
}

/** The file's lines, a span at a time; the same as `readFileSync(file, 'utf8').split('\n')`. */
export function readFileLines(file: string, span = FILE_LINE_SPAN_BYTES): string[] {
  const fd = openSync(file, 'r')
  try {
    const size = fstatSync(fd).size
    const lines: string[] = []
    eachLineOf(
      (start, end) => {
        const buffer = Buffer.allocUnsafe(end - start)
        let got = 0
        while (got < buffer.length) {
          const n = readSync(fd, buffer, got, buffer.length - got, start + got)
          if (n === 0) break
          got += n
        }
        return got === buffer.length ? buffer : buffer.subarray(0, got)
      },
      size,
      (text) => lines.push(text),
      span
    )
    return lines
  } finally {
    closeSync(fd)
  }
}
