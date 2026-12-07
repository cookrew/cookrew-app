export function partition(names: readonly string[], count: number, weights?: Record<string, number>, headStart?: readonly number[]): string[][]
export function pickShard(names: readonly string[], index: number, total: number, weights?: Record<string, number>, headStart?: readonly number[]): string[]
export function parseHeadStart(text: string, procs: number): number[]
export function runPattern(names: readonly string[]): string
export function parseResults(text: string): { passed: Record<string, number>; failed: string[] }
