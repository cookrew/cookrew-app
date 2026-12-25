export interface ReleaseRun {
  headBranch?: string | null
  status: string
  conclusion?: string | null
  attempt?: number
}
export interface ReleaseJob {
  name: string
  conclusion: string | null
  steps?: readonly unknown[]
}
export interface ShipFacts {
  building: ReleaseRun | null
  lastStarved: boolean
  tags: readonly string[]
  unreleased: number
  devVersion: string
  tipAgeMs: number
}
export interface ShipPlan {
  act: 'wait' | 'rerun' | 'idle' | 'hold' | 'adopt' | 'cut'
  why: string
  version?: string
}
export const RERUNS_MOST: number
export const SHIPS: readonly string[]
export const HAND_CUT_GRACE_MS: number
export function newestTag(tags: readonly string[]): string | null
export function nextVersion(tags: readonly string[]): string
export function buildingRelease(runs: readonly ReleaseRun[]): ReleaseRun | null
export function starved(run: ReleaseRun, jobs: readonly ReleaseJob[]): boolean
export function starvedEachTry(run: ReleaseRun, tries: readonly (readonly ReleaseJob[])[]): boolean
export function decide(facts: ShipFacts): ShipPlan
