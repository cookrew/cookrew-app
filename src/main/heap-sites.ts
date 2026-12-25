/**
 * WHAT HOLDS THE HEAP, BY THE FUNCTION THAT ALLOCATED IT.
 *
 * The health readout says how large the heap is (residency.heapUsedBytes). It
 * cannot say whose it is, and nothing outside the process can: the daemon
 * refuses a debugger (daemon/no-inspector.ts), and a whole snapshot stops the
 * thread for seconds and doubles the heap while it is written. V8's sampling
 * heap profiler takes one allocation in every EVERY_BYTES with its stack, and
 * lets it go when the object is collected: what it holds at any moment is a
 * sample of what is alive, by where it was allocated.
 *
 * It runs from the first request on, so nothing allocated before that moment
 * is seen: ask once early, then again when the heap has grown. Like the CPU
 * profile (loop-profile.ts) it uses the in-process inspector session: no port
 * is opened, nothing can attach. The answer is function names, the line in
 * the bundle and kilobytes. No arguments, values or paths.
 */
import { Session } from 'node:inspector'

/** Rows per list: enough to name the heavy sites, small enough to read. */
export const HEAP_SITE_ROWS = 60
/** One allocation in this many bytes is sampled: a few hundred stacks a second at most. */
const EVERY_BYTES = 256 * 1024

export interface HeapSiteNode {
  readonly callFrame: { readonly functionName: string; readonly url: string; readonly lineNumber: number }
  /** Bytes alive that were allocated in this frame's own code, as the samples estimate them. */
  readonly selfSize: number
  readonly children?: readonly HeapSiteNode[]
}

export interface HeapSiteRow {
  /** The function, and where it stands: `name file:line`. */
  readonly fn: string
  readonly kb: number
}

export interface HeapSites {
  /** How long the sampling has run. Nothing allocated before it is in the lists. */
  readonly sampledForMs: number
  /** What the samples stand for: alive now, allocated since the sampling began. */
  readonly liveKb: number
  /** Alive, allocated in the function's own code. */
  readonly self: readonly HeapSiteRow[]
  /** Alive, allocated in the function and everything it called. */
  readonly total: readonly HeapSiteRow[]
}

const nameOf = (node: HeapSiteNode): string => {
  const { functionName, url, lineNumber } = node.callFrame
  const file = url.slice(url.lastIndexOf('/') + 1)
  const name = functionName === '' ? '(anonymous)' : functionName
  return file === '' ? name : `${name} ${file}:${lineNumber + 1}`
}

const top = (sizes: ReadonlyMap<string, number>, rows: number): HeapSiteRow[] =>
  [...sizes]
    .sort((a, b) => b[1] - a[1])
    .slice(0, rows)
    .map(([fn, bytes]) => ({ fn, kb: Math.round(bytes / 1024) }))

/** The sampling profile as two short lists. Pure: the profiler's own tree in, rows out. */
export function summarizeHeap(head: HeapSiteNode, sampledForMs: number, rows = HEAP_SITE_ROWS): HeapSites {
  const self = new Map<string, number>()
  const total = new Map<string, number>()
  let live = 0
  // A function on the path more than once (recursion) is counted once.
  const walk = (node: HeapSiteNode, path: readonly string[]): void => {
    const name = nameOf(node)
    const names = path.includes(name) ? path : [...path, name]
    const bytes = Math.max(0, node.selfSize)
    if (bytes > 0) {
      live += bytes
      self.set(name, (self.get(name) ?? 0) + bytes)
      for (const each of names) total.set(each, (total.get(each) ?? 0) + bytes)
    }
    for (const child of node.children ?? []) walk(child, names)
  }
  walk(head, [])
  return { sampledForMs: Math.max(0, Math.round(sampledForMs)), liveKb: Math.round(live / 1024), self: top(self, rows), total: top(total, rows) }
}

const post = <T>(session: Session, method: string, params: object = {}): Promise<T> =>
  new Promise<T>((resolve, reject) => {
    session.post(method, params, (error: Error | null, result?: unknown) => {
      if (error) reject(error)
      else resolve(result as T)
    })
  })

interface Sampling {
  readonly session: Session
  readonly since: number
}

let sampling: Promise<Sampling> | null = null

async function begin(now: () => number): Promise<Sampling> {
  const session = new Session()
  try {
    session.connect()
    await post(session, 'HeapProfiler.enable')
    await post(session, 'HeapProfiler.startSampling', { samplingInterval: EVERY_BYTES })
    return { session, since: now() }
  } catch (error) {
    try {
      session.disconnect()
    } catch {
      // Never connected: nothing to let go of.
    }
    throw error
  }
}

/**
 * The sites that hold what was allocated since the sampling began and is
 * alive now. The first ask begins the sampling and answers empty lists.
 */
export async function heapSites(now: () => number = Date.now): Promise<HeapSites> {
  if (sampling === null) {
    const begun = begin(now)
    sampling = begun
    // A process that cannot sample itself says so to this ask, and the next one tries again.
    begun.catch(() => {
      if (sampling === begun) sampling = null
    })
  }
  const { session, since } = await sampling
  const { profile } = await post<{ profile: { head: HeapSiteNode } }>(session, 'HeapProfiler.getSamplingProfile')
  return summarizeHeap(profile.head, now() - since)
}

/** End the sampling and say what it held. Null when none was running. */
export async function stopHeapSites(now: () => number = Date.now): Promise<HeapSites | null> {
  const running = sampling
  if (running === null) return null
  sampling = null
  const { session, since } = await running
  try {
    const { profile } = await post<{ profile: { head: HeapSiteNode } }>(session, 'HeapProfiler.stopSampling')
    return summarizeHeap(profile.head, now() - since)
  } finally {
    try {
      session.disconnect()
    } catch {
      // Already gone.
    }
  }
}
