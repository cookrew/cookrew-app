import { Readable, pipeline } from 'node:stream'
import { createGunzip } from 'node:zlib'

/**
 * ANOTHER MACHINE'S ANSWER, PLAIN AGAIN (machine-road.ts). The road asks for answers compressed, because
 * they cross the relay, and hands them on as if they had never been: nobody above it reads an encoding.
 * The app's own half of the same rule is core/console/inflate.go, with the same bounds.
 *
 * THAT MACHINE MAY BE HOSTILE (a sandbox, a computer somebody else sits at), and a short answer can
 * inflate to a very long one. So it is inflated a piece at a time as it is read, never in one go, and
 * what comes out is counted: past the bound, or when it does not inflate at all, that one answer
 * fails for its reader, and the road stands.
 */

/** The most one answer may inflate to. The largest there is, a workspace's document, is a megabyte or two. */
export const INFLATED_MAX = 64 * 1024 * 1024
/** The most one event of a stream may inflate to: the stream itself has no end to count to. */
export const INFLATED_EVENT_MAX = 32 * 1024 * 1024

export class InflatedTooLongError extends Error {
  constructor() {
    super('That machine’s answer is too long.')
    this.name = 'InflatedTooLongError'
  }
}

const NEWLINE = 0x0a

/** Counts what an answer inflates to, and throws once it is too much. */
function countAnswer(most: number): (piece: Uint8Array) => void {
  let left = most
  return (piece) => {
    left -= piece.byteLength
    if (left < 0) throw new InflatedTooLongError()
  }
}

/** The same for an event stream: each event has the bound to itself. An empty line ends one. */
function countEvents(most: number): (piece: Uint8Array) => void {
  let event = 0
  let lineAt = 0
  return (piece) => {
    for (let from = 0; from < piece.byteLength; ) {
      const end = piece.indexOf(NEWLINE, from)
      event += (end < 0 ? piece.byteLength : end + 1) - from
      if (event > most) throw new InflatedTooLongError()
      if (end < 0) return
      if (event - lineAt === 1) event = 0
      lineAt = event
      from = end + 1
    }
  }
}

/** What an answer's body inflates to, read as fast as it is asked for and no faster. */
export function inflatedBody(
  body: ReadableStream<Uint8Array>,
  events: boolean,
  most = events ? INFLATED_EVENT_MAX : INFLATED_MAX
): ReadableStream<Uint8Array> {
  const count = events ? countEvents(most) : countAnswer(most)
  const gunzip = createGunzip()
  // An end that comes too early, a cut line and bytes that are no gzip all reach the reader below;
  // letting go of `gunzip` lets go of the sealed body.
  pipeline(Readable.fromWeb(body as Parameters<typeof Readable.fromWeb>[0]), gunzip, () => undefined)
  const pieces = gunzip[Symbol.asyncIterator]() as AsyncIterator<Buffer>
  return new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        try {
          const next = await pieces.next()
          if (next.done === true) return controller.close()
          count(next.value)
          controller.enqueue(next.value)
        } catch (error) {
          gunzip.destroy()
          controller.error(error)
        }
      },
      cancel: () => void gunzip.destroy()
    },
    { highWaterMark: 0 }
  )
}
