/**
 * WHERE THE BOOT WENT, read from inside.
 *
 * From its first line to the first turn of its event loop the daemon is ONE synchronous stretch:
 * the module bodies, then the ready handler, which awaits nothing. The loop's own readings
 * (loop-health.ts) begin with the loop, so that stretch was in none of them. A boot that held the
 * thread for seconds, walking one shared folder through every browser profile's links, read on
 * GET /api/health as a 0.55 s hold: the tail after the first turn, the same at every boot, while
 * the seconds before it were seen only by sampling the process from outside as it started.
 *
 * So the boot says where it is as it goes. `mark` is called when a step of it has just ended; the
 * first turn of the loop closes the stretch, with the CPU time the process had used by then, which
 * tells a boot that worked from one that waited for a core on a busy machine. Times are
 * milliseconds since the process started, so the first mark includes the runtime's own start and
 * the reading of the bundle.
 */
import { performance } from 'node:perf_hooks'

export interface BootMark {
  /** The step that had just ended. */
  name: string
  /** Milliseconds since the process started. */
  atMs: number
}

export interface BootTimeline {
  /** The steps, in the order they ended. */
  marks: BootMark[]
  /** The loop's first turn, and the CPU time the process had used by then. Null until it turns. */
  firstTurn: { atMs: number; cpuMs: number } | null
}

export interface BootTimelineDeps {
  /** Milliseconds since the process started; performance.now by default. */
  now?: () => number
  /** CPU time the process has used so far, in milliseconds; process.cpuUsage by default. */
  cpuMs?: () => number
}

export interface BootTimelineRecorder {
  /** A step of the boot has just ended. Ignored once the loop has turned: what comes later is not the boot. */
  mark(name: string): void
  /** The loop has turned. Only the first call counts. */
  turned(): void
  read(): BootTimeline
}

const processCpuMs = (): number => {
  const { user, system } = process.cpuUsage()
  return (user + system) / 1000
}

export function createBootTimeline(deps: BootTimelineDeps = {}): BootTimelineRecorder {
  const now = deps.now ?? (() => performance.now())
  const cpuMs = deps.cpuMs ?? processCpuMs
  let marks: readonly BootMark[] = []
  let firstTurn: BootTimeline['firstTurn'] = null
  return {
    mark(name) {
      if (firstTurn !== null) return
      marks = [...marks, { name, atMs: Math.round(now()) }]
    },
    turned() {
      if (firstTurn !== null) return
      firstTurn = { atMs: Math.round(now()), cpuMs: Math.round(cpuMs()) }
    },
    read: () => ({ marks: marks.map((mark) => ({ ...mark })), firstTurn: firstTurn === null ? null : { ...firstTurn } })
  }
}
