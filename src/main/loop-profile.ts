/**
 * WHERE THE MAIN THREAD'S TIME GOES, BY FUNCTION.
 *
 * loop-health.ts says how busy the loop is and which named loop held it. It
 * cannot say which function did, and nothing outside the process can either:
 * the daemon refuses a debugger (daemon/no-inspector.ts), and a native sample
 * shows only that JavaScript ran. This takes a CPU profile from inside, with
 * the in-process inspector session (no port is opened, nothing can attach),
 * for a few seconds on request, and answers with a summary: function names,
 * the line in the bundle, and milliseconds. No arguments, values or paths.
 */
import { Session } from 'node:inspector'

/** The longest profile one request may take. */
export const LOOP_PROFILE_MAX_MS = 10_000
export const LOOP_PROFILE_DEFAULT_MS = 5_000
/** Rows per list: enough to name the heavy functions, small enough to read. */
export const LOOP_PROFILE_ROWS = 60
const SAMPLE_EVERY_US = 1_000

export interface CpuProfileNode {
  readonly id: number
  readonly callFrame: { readonly functionName: string; readonly url: string; readonly lineNumber: number }
  readonly children?: readonly number[]
}

export interface CpuProfile {
  readonly nodes: readonly CpuProfileNode[]
  readonly samples?: readonly number[]
  readonly timeDeltas?: readonly number[]
}

export interface LoopProfileRow {
  /** The function, and where it stands: `name file:line`. */
  readonly fn: string
  readonly ms: number
}

export interface LoopProfile {
  readonly sampledMs: number
  /** Time in the function's own code. */
  readonly self: readonly LoopProfileRow[]
  /** Time in the function and everything it called. */
  readonly total: readonly LoopProfileRow[]
}

const nameOf = (node: CpuProfileNode): string => {
  const { functionName, url, lineNumber } = node.callFrame
  const file = url.slice(url.lastIndexOf('/') + 1)
  const name = functionName === '' ? '(anonymous)' : functionName
  return file === '' ? name : `${name} ${file}:${lineNumber + 1}`
}

const top = (times: ReadonlyMap<string, number>, rows: number): LoopProfileRow[] =>
  [...times]
    .sort((a, b) => b[1] - a[1])
    .slice(0, rows)
    .map(([fn, us]) => ({ fn, ms: Math.round(us / 100) / 10 }))

/** The profile as two short lists. Pure: the profiler's own JSON in, rows out. */
export function summarizeProfile(profile: CpuProfile, rows = LOOP_PROFILE_ROWS): LoopProfile {
  const ownUs = new Map<number, number>()
  const samples = profile.samples ?? []
  const deltas = profile.timeDeltas ?? []
  let sampledUs = 0
  samples.forEach((id, i) => {
    const us = Math.max(0, deltas[i] ?? 0)
    sampledUs += us
    ownUs.set(id, (ownUs.get(id) ?? 0) + us)
  })
  const byId = new Map(profile.nodes.map((node) => [node.id, node]))
  const called = new Set(profile.nodes.flatMap((node) => node.children ?? []))
  const self = new Map<string, number>()
  const total = new Map<string, number>()
  // A function on the path more than once (recursion) is counted once.
  const walk = (node: CpuProfileNode, path: readonly string[]): void => {
    const name = nameOf(node)
    const names = path.includes(name) ? path : [...path, name]
    const us = ownUs.get(node.id) ?? 0
    if (us > 0) {
      self.set(name, (self.get(name) ?? 0) + us)
      for (const each of names) total.set(each, (total.get(each) ?? 0) + us)
    }
    for (const id of node.children ?? []) {
      const child = byId.get(id)
      if (child) walk(child, names)
    }
  }
  for (const node of profile.nodes) if (!called.has(node.id)) walk(node, [])
  return { sampledMs: Math.round(sampledUs / 1000), self: top(self, rows), total: top(total, rows) }
}

/** How long a request may profile for: its own number, within the bounds. */
export function profileMsOf(asked: string | null): number {
  const ms = Number(asked)
  if (!Number.isFinite(ms) || ms <= 0) return LOOP_PROFILE_DEFAULT_MS
  return Math.min(LOOP_PROFILE_MAX_MS, Math.max(100, Math.round(ms)))
}

let running = false

/** Profile this thread for `ms`. Null while another profile runs: one at a time. */
export async function profileLoop(ms: number): Promise<LoopProfile | null> {
  if (running) return null
  running = true
  const session = new Session()
  const post = <T>(method: string, params?: object): Promise<T> =>
    new Promise<T>((resolve, reject) => {
      session.post(method, params ?? {}, (error: Error | null, result?: unknown) => {
        if (error) reject(error)
        else resolve(result as T)
      })
    })
  try {
    session.connect()
    await post('Profiler.enable')
    await post('Profiler.setSamplingInterval', { interval: SAMPLE_EVERY_US })
    await post('Profiler.start')
    await new Promise<void>((resolve) => setTimeout(resolve, ms))
    const { profile } = await post<{ profile: CpuProfile }>('Profiler.stop')
    return summarizeProfile(profile)
  } finally {
    try {
      session.disconnect()
    } catch {
      // Never connected: nothing to let go of.
    }
    running = false
  }
}
