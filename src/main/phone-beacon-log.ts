import { rmSync } from 'node:fs'
import { appendFile, mkdir, rename, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { PRIVATE_DIR_MODE, PRIVATE_FILE_MODE } from './atomic-file'
import { cookrewHome } from './cookrew-home'

/**
 * A PHONE PAGE'S VITALS, FOR WHOEVER READS THEM AFTER IT CRASHED (mobile-api.ts · /api/beacon). One
 * line every few seconds, and nothing in Cookrew reads it back. It was a fixed name in the shared
 * temp folder, where on Linux every account may read it, or plant a link for it to be written
 * through; it is in the state folder now, this account's alone, and small: past the size it becomes
 * `.1` and starts again.
 */
export const BEACON_MAX_BYTES = 1_000_000
const OLD_NAME = 'cookrew-phone-beacon.log'

export const phoneBeaconFile = (): string => path.join(cookrewHome(), 'logs', 'phone-beacon.log')

/** One line after another: two phones at once must not both turn the file over. */
let tail: Promise<void> = Promise.resolve()
/** A disk that refuses one refuses the next, seconds later: said once a run. */
let said = false

/** Settles once the line is written or given up; the daemon's thread never waits on the disk for it. */
export function appendPhoneBeacon(line: string, file: string = phoneBeaconFile()): Promise<void> {
  tail = tail.then(() => write(line, file)).catch((error: NodeJS.ErrnoException) => {
    if (said) return
    said = true
    console.error(`[cookrew] a phone's vitals could not be written (${error.code ?? 'unknown'})`)
  })
  return tail
}

async function write(line: string, file: string): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true, mode: PRIVATE_DIR_MODE })
  const size = await stat(file).then((facts) => facts.size, () => 0)
  if (size > BEACON_MAX_BYTES) await rename(file, `${file}.1`)
  await appendFile(file, line, { mode: PRIVATE_FILE_MODE })
}

/** Takes away what an older version left in the temp folder. A link there goes, never what it names; another account's file stays. */
export function removeOldPhoneBeacon(dir: string = tmpdir()): void {
  try {
    rmSync(path.join(dir, OLD_NAME), { force: true })
  } catch {
    // Not ours to take away.
  }
}
