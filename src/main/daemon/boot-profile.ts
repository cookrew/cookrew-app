/**
 * A PROFILE OF ONE START, WHEN IT IS ASKED FOR.
 *
 * The boot's timeline (boot-timeline.ts) says how long each step of a start took, and the
 * readout's loops which child processes it waited for. Neither says which FUNCTION the time
 * went to, and loop-profile.ts can be asked only once the machine answers, which is after
 * the start and after the first requests of a window that was waiting for it. A native
 * sample of the process shows that JavaScript ran, and no name.
 *
 * A file named `boot-profile` in Cookrew's home asks for the next start to be profiled. The
 * in-process profiler (no port is opened, nothing can attach: daemon/no-inspector.ts) runs
 * from before the main process loads, for the seconds the file names (5 when it names none,
 * 20 at most), and the profiler's own JSON is written beside it as `boot-profile.cpuprofile`:
 * function names and lines of the bundle, no argument and no value. The asking file is
 * removed before the profiler starts, so one file is one start, and a start that fails is
 * not profiled again.
 *
 * THE PROFILE IS UNDER ITS NAME ONLY ONCE IT IS WHOLE (atomic-file.ts): whoever asked waits
 * for the file to be there and reads it then. Written straight under its name it was there,
 * and empty, from the moment it was made until its body was down: 2026-12-26 this file's
 * own test read it in that time on a Windows runner, and found no JSON.
 */
import { readFileSync, rmSync } from 'node:fs'
import { Session } from 'node:inspector'
import path from 'node:path'
import { writeFileAtomicAsync } from '../atomic-file'

export const BOOT_PROFILE_ASK = 'boot-profile'
export const BOOT_PROFILE_OUT = 'boot-profile.cpuprofile'
export const BOOT_PROFILE_DEFAULT_S = 5
export const BOOT_PROFILE_MAX_S = 20
const SAMPLE_EVERY_US = 1_000

/** How long the asking file wants: its number within the bounds, 5 for anything else; null when no file asks. */
export function bootProfileSeconds(asked: string | null): number | null {
  if (asked === null) return null
  const seconds = Number(asked.trim())
  if (!Number.isFinite(seconds) || seconds <= 0) return BOOT_PROFILE_DEFAULT_S
  return Math.min(BOOT_PROFILE_MAX_S, Math.max(1, Math.round(seconds)))
}

/** The part of the inspector session a profile needs. */
export interface ProfilerSession {
  connect(): void
  disconnect(): void
  post(method: string, params: object, done: (error: Error | null, result?: unknown) => void): void
}

export interface BootProfileDeps {
  /** Cookrew's home (cookrew-home.ts): where the asking file is looked for and the profile written. */
  readonly home: string
  /** The asking file's words, or null when it is not there. */
  readonly read?: (file: string) => string | null
  readonly remove?: (file: string) => void
  readonly write?: (file: string, body: string) => Promise<void>
  readonly session?: () => ProfilerSession
  /** Runs `stop` once the seconds are over. */
  readonly later?: (stop: () => void, ms: number) => void
  readonly log?: (message: string) => void
}

const readOrNull = (file: string): string | null => {
  try {
    return readFileSync(file, 'utf8')
  } catch {
    return null
  }
}

const laterUnref = (stop: () => void, ms: number): void => {
  setTimeout(stop, ms).unref()
}

const post = (session: ProfilerSession, method: string, params: object = {}): Promise<unknown> =>
  new Promise((resolve, reject) => {
    session.post(method, params, (error, result) => (error ? reject(error) : resolve(result)))
  })

/**
 * Starts the profile when the home asks for one, and resolves once it runs: awaited before
 * the main process is loaded, so the load is in it. False when nothing asked or the profiler
 * could not start; a start is never refused over its profile.
 */
export async function profileBootIfAsked(deps: BootProfileDeps): Promise<boolean> {
  const ask = path.join(deps.home, BOOT_PROFILE_ASK)
  const seconds = bootProfileSeconds((deps.read ?? readOrNull)(ask))
  if (seconds === null) return false
  const log = deps.log ?? ((message: string) => console.error(message))
  const session = (deps.session ?? (() => new Session() as unknown as ProfilerSession))()
  try {
    ;(deps.remove ?? ((file: string) => rmSync(file, { force: true })))(ask)
    session.connect()
    await post(session, 'Profiler.enable')
    await post(session, 'Profiler.setSamplingInterval', { interval: SAMPLE_EVERY_US })
    await post(session, 'Profiler.start')
  } catch (error) {
    log(`[cookrewd] the boot profile could not start: ${error instanceof Error ? error.message : String(error)}`)
    return false
  }
  const out = path.join(deps.home, BOOT_PROFILE_OUT)
  const write = deps.write ?? writeFileAtomicAsync
  const stop = (): void => {
    void post(session, 'Profiler.stop')
      .then((result) => write(out, JSON.stringify((result as { profile?: unknown }).profile ?? null)))
      .catch((error: unknown) => log(`[cookrewd] the boot profile was not written: ${error instanceof Error ? error.message : String(error)}`))
      .finally(() => {
        try {
          session.disconnect()
        } catch {
          // Already let go of.
        }
      })
  }
  ;(deps.later ?? laterUnref)(stop, seconds * 1000)
  return true
}
