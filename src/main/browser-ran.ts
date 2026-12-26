/**
 * WHICH BROWSER PROFILES RAN SINCE THEIR CACHES WERE LAST PURGED.
 *
 * A start purges the regenerable half of a profile (browser-storage-gc.ts) while no browser of
 * its own runs, and it did so for every browser card of every workspace: 614 cards on the
 * owner's machine, 1,174 directories listed cold, 0.4 s of a start that had not answered
 * anything yet (measured 2026-12-26) — to find, nearly always, nothing. A profile grows that
 * half only while its Chrome runs, and the Chromes of one run are a handful of the cards.
 *
 * So a profile is written down BEFORE a Chrome is started on it: an empty file named after its
 * card, in one directory. A start purges the profiles named there and forgets them. Every
 * profile is still looked at when the directory is new (the first start with this book: what
 * ran before it was never written down) and once a week after, so a mark that could not be
 * written is a cache that waits a week, not one that is kept for good.
 */
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { purgeRegenerableProfileData } from './browser-storage-gc'

/** The directory of marks, under the app's user data. */
export const RAN_DIR = 'browser-ran'
/** In the same directory: when every profile was last looked at. No card is named so. */
export const WHOLE_SWEEP_STAMP = '.whole'
export const WHOLE_SWEEP_EVERY_MS = 7 * 24 * 60 * 60 * 1000

/** A card's id as a file name of its own: nothing that names another directory, nothing hidden. */
const MARK = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/

/**
 * Write down that this card's profile is about to get a Chrome. Never throws: a start of a
 * browser is not refused over its mark. False when the mark could not be written.
 */
export function noteProfileRan(ranDir: string, browserId: string, log: (message: string) => void = (message) => console.error(message)): boolean {
  if (!MARK.test(browserId)) return false
  try {
    mkdirSync(ranDir, { recursive: true })
    writeFileSync(path.join(ranDir, browserId), '')
    return true
  } catch (error) {
    log(`A browser profile's use could not be written down: ${error instanceof Error ? error.message : String(error)}`)
    return false
  }
}

export interface PurgePlan {
  /** Every owned profile is looked at: the book is new, or a week has passed. */
  readonly whole: boolean
  /** The cards whose profiles this start purges. */
  readonly ids: readonly string[]
  /** The marks as they were read: what `purgeDone` forgets. */
  readonly marks: readonly string[]
}

/** The marks in the directory, or null when there is no directory to read. */
function marksIn(ranDir: string): string[] | null {
  try {
    return readdirSync(ranDir).filter((name) => MARK.test(name))
  } catch {
    return null
  }
}

/** When every profile was last looked at (the stamp's own words), or null when that was never stamped. */
function wholeSweepAt(ranDir: string): number | null {
  try {
    const at = Number(readFileSync(path.join(ranDir, WHOLE_SWEEP_STAMP), 'utf8').trim())
    return Number.isFinite(at) && at > 0 ? at : null
  } catch {
    return null
  }
}

/**
 * Which profiles this start purges: the owned ones that ran, or every owned one when the whole
 * look is due. A stamp from the future (a clock set back) is no stamp.
 */
export function planPurge(ranDir: string, owned: Iterable<string>, now: number = Date.now()): PurgePlan {
  const ownedIds = [...new Set(owned)]
  const marks = marksIn(ranDir)
  const sweptAt = wholeSweepAt(ranDir)
  const whole = marks === null || sweptAt === null || sweptAt > now || now - sweptAt >= WHOLE_SWEEP_EVERY_MS
  if (whole) return { whole, ids: ownedIds, marks: marks ?? [] }
  const ran = new Set(marks)
  return { whole, ids: ownedIds.filter((id) => ran.has(id)), marks: marks ?? [] }
}

/**
 * The purge of `plan` is over: its marks are forgotten, and a whole look is stamped. Only the
 * marks the plan read go, so one written since stays for the next start. Never throws.
 */
export function purgeDone(ranDir: string, plan: PurgePlan, now: number = Date.now()): void {
  try {
    mkdirSync(ranDir, { recursive: true })
    for (const mark of plan.marks) rmSync(path.join(ranDir, mark), { force: true })
    if (plan.whole) writeFileSync(path.join(ranDir, WHOLE_SWEEP_STAMP), String(now))
  } catch (error) {
    console.error('The browser profiles that ran could not be forgotten:', error)
  }
}

export interface RanPurge {
  /** Bytes the purge freed. */
  readonly freed: number
  /** Profiles looked at. */
  readonly looked: number
  readonly whole: boolean
}

/**
 * A start's purge, whole: the profiles the book names (planPurge) lose their regenerable half,
 * then the book forgets them. For the moment no browser of this app runs: see
 * purgeRegenerableProfileData.
 */
export function purgeProfilesThatRan(input: { ranDir: string; profileRoot: string; owned: Iterable<string>; now?: number }): RanPurge {
  const now = input.now ?? Date.now()
  const plan = planPurge(input.ranDir, input.owned, now)
  const freed = plan.ids.reduce((sum, id) => sum + purgeRegenerableProfileData(path.join(input.profileRoot, id)), 0)
  purgeDone(input.ranDir, plan, now)
  return { freed, looked: plan.ids.length, whole: plan.whole }
}
