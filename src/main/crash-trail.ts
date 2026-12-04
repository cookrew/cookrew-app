import { appendFileSync, closeSync, fstatSync, openSync, readSync } from 'node:fs'
import path from 'node:path'
import { cookrewHome } from './cookrew-home'
import { PRIVATE_FILE_MODE, writeFileAtomic } from './atomic-file'
import { CRASH_DIR } from '../shared/crash-report'
import {
  TRAIL_DIR,
  TRAIL_ENTRIES,
  TRAIL_FILES,
  isTrailEvent,
  readTrail,
  trailBreadcrumbs,
  trailLine,
  type TrailBreadcrumb,
  type TrailSource
} from '../shared/crash-trail'

/**
 * THE DAEMON'S LAST STEPS, on disk (shared/crash-trail.ts says what a step may
 * hold and where it goes).
 *
 * A step is appended the moment it is counted (usage.ts · add → note): one
 * write(2) of one line, no buffer, so an uncaughtException, a SIGKILL or the
 * machine's own OOM a moment later still leaves it in daemon.jsonl — which is
 * how the MyGo app puts the daemon's steps in the report of a daemon that died
 * too hard to write one (native/core/crash · DaemonExit). Each run starts the
 * file empty; it is cut back to its newest TRAIL_ENTRIES whenever it holds
 * twice that, so it never grows past a few kB.
 *
 * Never a served session or a sandbox (they write no reports either), never a
 * throw: a step that could not be written is a step lost.
 */

/** A trail is read this far from its end at most: it is cut back long before. */
const READ_MAX = 256 * 1024

export const trailFile = (base: string, source: TrailSource): string => path.join(base, CRASH_DIR, TRAIL_DIR, TRAIL_FILES[source])

/** The end of a file as text ('' if there is none); a line cut at the front is passed over by readTrail. */
const readTail = (file: string): string => {
  let fd: number | undefined
  try {
    fd = openSync(file, 'r')
    const size = fstatSync(fd).size
    const length = Math.min(size, READ_MAX)
    const buffer = Buffer.alloc(length)
    readSync(fd, buffer, 0, length, size - length)
    return buffer.toString('utf8')
  } catch {
    return ''
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
}

export interface CrashTrailDeps {
  readonly base?: string
  readonly env?: Readonly<Record<string, string | undefined>>
  readonly now?: () => number
}

export interface CrashTrail {
  /** One of the daemon's steps (a usage event's name); any other name is not taken. */
  readonly note: (event: string) => void
  /** Both processes' steps before now, as a report carries them. */
  readonly breadcrumbs: () => TrailBreadcrumb[]
}

export function createCrashTrail(deps: CrashTrailDeps = {}): CrashTrail {
  const env = deps.env ?? process.env
  const now = deps.now ?? Date.now
  const base = deps.base ?? cookrewHome(env as NodeJS.ProcessEnv)
  const sandboxed = env.COOKREW_SERVED === '1' || (env.COOKREW_SESSION ?? '') !== ''
  const file = trailFile(base, 'daemon')
  let lines = 0

  const cutBack = (): void => {
    const kept = readTrail(readTail(file), 'daemon').slice(-TRAIL_ENTRIES)
    writeFileAtomic(file, kept.map(trailLine).join(''))
    lines = kept.length
  }

  const note = (event: string): void => {
    if (sandboxed || !isTrailEvent('daemon', event)) return
    try {
      appendFileSync(file, trailLine({ t: now(), e: event }), { mode: PRIVATE_FILE_MODE })
      lines += 1
      if (lines >= TRAIL_ENTRIES * 2) cutBack()
    } catch {
      // A step that could not be written is a step lost, never a fault.
    }
  }

  const breadcrumbs = (): TrailBreadcrumb[] =>
    sandboxed ? [] : trailBreadcrumbs({ daemon: readTail(file), app: readTail(trailFile(base, 'app')) }, now())

  if (!sandboxed) {
    try {
      // This run's steps only: a last run's are not what led to this run's crash.
      writeFileAtomic(file, '')
    } catch {
      // No folder to write in: no trail, and the reports say so by carrying none.
    }
  }

  return { note, breadcrumbs }
}
