import { Transform } from 'node:stream'

/**
 * HOW LONG A TRANSFER MAY STAND STILL, at either end of it (ftp-client.ts,
 * ftp-server.ts). A sealed session ends itself 90 s after its far end went
 * silent, but a machine that lives and moves nothing more ended nothing: the
 * person waited, and the far machine held its file open. Longer than those
 * 90 s, so it cuts nothing the session would have carried on; on a line of
 * 22 KB/s with three transfers at once, bytes came every 2.8 s at the longest.
 */
export const FTP_STILL_MS = 120_000
/**
 * A SENDER sees bytes leave, not arrive: about 2 MB of them stand on the way
 * (this machine's own buffers, the seal's window), and while those drain
 * nothing more is taken: 320 s with three sends at once on that line. So it
 * waits this many times as long, the client with a file it puts and the server
 * with one it is asked for; the end that receives has the plain clock.
 */
export const SENDER_TIMES = 5

export class StoodStill extends Error {
  constructor(ms: number) {
    super(`Nothing moved for ${Math.round(ms / 1000)} s; the transfer was given up and nothing was kept.`)
  }
}

export interface TransferClock {
  start(): void
  /** Bytes moved. */
  tick(): void
  /** Bytes through this are bytes that moved. */
  moved(): Transform
  /** Rejects with StoodStill, and never settles otherwise. */
  readonly stopped: Promise<never>
  end(): void
}

export function transferClock(ms: number): TransferClock {
  let stop: (error: Error) => void = () => undefined
  const stopped = new Promise<never>((_, reject) => (stop = reject))
  stopped.catch(() => undefined)
  let timer: NodeJS.Timeout | null = null
  const tick = (): void => void timer?.refresh()
  return {
    start: () => void (timer ??= setTimeout(() => stop(new StoodStill(ms)), ms)),
    tick,
    moved: () => new Transform({ transform: (chunk: Buffer, _encoding, done) => (tick(), done(null, chunk)) }),
    stopped,
    end: () => {
      if (timer) clearTimeout(timer)
      timer = null
    }
  }
}
