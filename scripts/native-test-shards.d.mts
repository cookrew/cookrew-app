export function partition(names: readonly string[], count: number, weights?: Record<string, number>): string[][]
export function pickShard(names: readonly string[], index: number, total: number, weights?: Record<string, number>): string[]
export function runPattern(names: readonly string[]): string
export function parseResults(text: string): { passed: Record<string, number>; failed: string[] }
