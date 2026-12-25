export interface Red { key: string; unit: string; file: string | null; names?: string[] }
export interface CiJob { id?: number; name: string; conclusion: string | null; steps?: readonly { name: string; conclusion?: string | null }[] }
export interface CiRun { id: number; sha: string; at: string; url: string }
export interface PlatformRead { ran: Set<string>; failed: Map<string, Red>; whole: boolean; judged: number }
export interface RunRead extends CiRun { platforms: Map<string, PlatformRead> }
export interface StandingRed extends Red {
  id: string
  platform: string
  /** The last run that had its unit run without it: the range starts at its commit. null: never seen green. */
  after: { sha: string; run: number } | null
  sha: string
  at: string
  /** The newest run it failed in. */
  failing: { run: number; sha: string; url: string }
  seen: 'new' | 'first seen'
}
export interface RedBook { red: Record<string, StandingRed>; green: Record<string, { sha: string; run: number }>; last?: number; judged?: number }
export function gh(path: string, options?: { log?: boolean; token?: string }): string
export function platformOf(job: string): string
export function readLog(log: string): { ran: Set<string>; failed: Red[] }
export function readRun(run: CiRun, jobs: readonly CiJob[], logOf: (job: CiJob) => string): RunRead
export function emptyBook(): RedBook
export function foldRun(book: RedBook, run: RunRead): { book: RedBook; fresh: StandingRed[] }
export function finishedRuns(repo: string, branch: string, count: number, after?: number, api?: (path: string) => string, of?: { workflow?: string; event?: string }): (CiRun & { status: string; conclusion: string | null })[]
export function fetchRun(repo: string, run: CiRun, api?: (path: string, options?: { log?: boolean }) => string): RunRead
