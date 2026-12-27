import { Transform } from 'node:stream'

/**
 * THE MOST ONE FILE MAY HOLD OVER THE FTP DOOR, whichever way it goes: what the
 * server takes of an upload (ftp-server.ts), and what is taken of a far machine's
 * file (ftp-door.ts · fetch), which may go on sending for ever.
 */
export const FTP_FILE_MAX = 4 * 1024 * 1024 * 1024

export class TooBig extends Error {
  constructor(max: number) {
    super(`Over the ${Math.round(max / 1024 / 1024)} MB cap; nothing was kept.`)
  }
}

/** Counts a file's bytes and stops it past `max`. */
export function capped(max: number): Transform {
  let seen = 0
  return new Transform({
    transform(chunk: Buffer, _enc, done) {
      seen += chunk.length
      if (seen > max) done(new TooBig(max))
      else done(null, chunk)
    }
  })
}
