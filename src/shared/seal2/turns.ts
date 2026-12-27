import type { Frame2 } from './frames'

/**
 * WHOSE TURN IT IS ON A LINE THAT IS FULL (pace.ts), in bytes: start-time fair queueing.
 *
 * What a stream has to send waits here, in its own order. Each stream's next piece
 * stands behind the bytes the stream has had, and one that was away starts where
 * the line is now. So a stream that asks for less than an equal share (a small
 * answer, a live picture's frames) goes with the next piece or two, and one that
 * wants all there is gets what the others leave, never less than an equal share:
 * none starves, and no line stands idle while something waits.
 */
export interface Turns {
  /** A stream's DATA or END: behind what it already has waiting. */
  add(frame: StreamFrame): void
  /** The next frame to seal; undefined when nothing waits. */
  next(): StreamFrame | undefined
  /** Bytes that stream has waiting. */
  waiting(stream: number): number
  empty(): boolean
  /** The stream ended another way: what it had waiting is not sent. */
  drop(stream: number): void
  clear(): void
}

export type StreamFrame = Extract<Frame2, { kind: 'data' | 'end' }>

interface Line {
  readonly frames: StreamFrame[]
  bytes: number
  /** Where its next piece stands. */
  from: number
}

const sizeOf = (frame: StreamFrame): number => (frame.kind === 'data' ? frame.data.length : 0)

export function createTurns(): Turns {
  const lines = new Map<number, Line>()
  /** Streams with nothing waiting, still ahead of the line for what they had. */
  const had = new Map<number, number>()
  let now = 0

  return {
    add(frame) {
      const line = lines.get(frame.stream) ?? { frames: [], bytes: 0, from: Math.max(now, had.get(frame.stream) ?? 0) }
      line.frames.push(frame)
      line.bytes += sizeOf(frame)
      lines.set(frame.stream, line)
    },
    next() {
      let first: readonly [number, Line] | undefined
      for (const entry of lines) if (first === undefined || entry[1].from < first[1].from) first = entry
      if (first === undefined) return undefined
      const [stream, line] = first
      const frame = line.frames.shift() as StreamFrame
      now = line.from
      line.bytes -= sizeOf(frame)
      line.from += sizeOf(frame)
      if (line.frames.length > 0) return frame
      lines.delete(stream)
      for (const [id, from] of had) if (from <= now) had.delete(id)
      if (frame.kind === 'data') had.set(stream, line.from)
      return frame
    },
    waiting: (stream) => lines.get(stream)?.bytes ?? 0,
    empty: () => lines.size === 0,
    drop(stream) {
      lines.delete(stream)
      had.delete(stream)
    },
    clear() {
      lines.clear()
      had.clear()
    }
  }
}
