/**
 * WHAT THE REPLICA LINE HAS COST THIS PHONE (owner 2026-12-02: the phone used
 * 2.22 GB of a 2 GB plan in two days, and the owner could not see where it
 * went).
 *
 * Every message off the socket — the hello, snapshot chunks, changes and tiles
 * — is counted by the length of the text that travelled (JSON and base64 are
 * ASCII, so that is about its bytes). The running total is reported to the
 * badge AT MOST ONCE EVERY REPLICA_TRAFFIC_MS, so a tile storm never re-renders
 * the card per message; the first message is shown at once rather than 500 ms
 * late.
 *
 * The total starts at zero for each run (a card opened, or its line dialled
 * again): it is a cost per card open, not a phone-lifetime total.
 */
export const REPLICA_TRAFFIC_MS = 500

export interface TrafficMeter {
  /** One message arrived with this many characters of text. */
  add(bytes: number): void
  /** Every character counted so far. */
  total(): number
  /** Stop a report that is still waiting. */
  dispose(): void
}

export interface TrafficMeterOptions {
  readonly report: (bytes: number) => void
  readonly everyMs?: number
  readonly now?: () => number
  readonly schedule?: (run: () => void, ms: number) => () => void
}

const defaultSchedule = (run: () => void, ms: number): (() => void) => {
  const timer = setTimeout(run, ms)
  return () => clearTimeout(timer)
}

export function createTrafficMeter(options: TrafficMeterOptions): TrafficMeter {
  const every = options.everyMs ?? REPLICA_TRAFFIC_MS
  const now = options.now ?? Date.now
  const schedule = options.schedule ?? defaultSchedule
  let total = 0
  let shown = -1
  let last = Number.NEGATIVE_INFINITY
  let cancel: (() => void) | null = null

  const flush = (): void => {
    cancel = null
    last = now()
    if (total === shown) return
    shown = total
    options.report(total)
  }

  return {
    add: (bytes) => {
      if (!Number.isFinite(bytes) || bytes <= 0) return
      total += bytes
      // A report is already waiting: this message joins it.
      if (cancel !== null) return
      const wait = last + every - now()
      if (wait <= 0) return flush()
      cancel = schedule(flush, wait)
    },
    total: () => total,
    dispose: () => {
      cancel?.()
      cancel = null
    }
  }
}
