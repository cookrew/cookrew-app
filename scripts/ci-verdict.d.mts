type Job = { name: string; status: string; conclusion: string | null }
export function ciVerdict(jobs: readonly Job[]): { verdict: 'green' | 'red' | 'pending' | 'incomplete'; failed: string[]; missing?: string[] }
export function pickRun<T extends { conclusion: string | null; created_at: string }>(runs: readonly T[]): T | null
export function earlyFailure(jobs: unknown[]): boolean
export function treeTwins<T extends { id: number; status: string; conclusion: string | null; head_commit?: { tree_id?: string } | null }>(runs: readonly T[], tree: string | null, self?: number): T[]
