import { readFileSync, writeFileSync } from 'node:fs'

/**
 * HOW OFTEN THE STORAGE SWEEP RUNS: at most once a day, not once a launch.
 *
 * The sweep reads every store end to end (~1.2 GB on 2026-12-10). It was
 * scheduled 30 s after every launch, and preview updates relaunch the app many
 * times an hour, so the disk walk and its CPU came back with every update —
 * one of the loads behind that day's storm. Leaked files are not urgent: they
 * already sit a 30-day grace period before they are even candidates.
 *
 * The stamp is written when a sweep STARTS, so a sweep cut short by a relaunch
 * still counts; a missing or unreadable stamp means due.
 */
export const SWEEP_EVERY_MS = 24 * 60 * 60 * 1000

export interface SweepCadenceDeps {
  read?: (file: string) => string
  write?: (file: string, text: string) => void
}

/** True when no sweep has started within `everyMs` (a future stamp is treated as due). */
export function sweepDue(stampFile: string, now: number, everyMs = SWEEP_EVERY_MS, deps: SweepCadenceDeps = {}): boolean {
  let last: number
  try {
    last = Number((deps.read ?? ((file) => readFileSync(file, 'utf8')))(stampFile).trim())
  } catch {
    return true
  }
  if (!Number.isFinite(last) || last > now) return true
  return now - last >= everyMs
}

/** Record that a sweep started now. A failed write only means the next launch sweeps again. */
export function markSweepStarted(stampFile: string, now: number, deps: SweepCadenceDeps = {}): void {
  try {
    ;(deps.write ?? ((file, text) => writeFileSync(file, text)))(stampFile, `${now}\n`)
  } catch (error) {
    console.error('storage sweep: could not record its start:', error)
  }
}
