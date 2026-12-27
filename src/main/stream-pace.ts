/**
 * WHAT A STREAM SAYS OF A CARD, PACED: at most once a second a card while only
 * something ticks, at once when something changed. What ticks and what is a
 * change is each kind's own (activity-wire.ts, card-route-wire.ts). The last
 * thing said always goes out, so a card never rests on an older one.
 */

/** How long a card's ticking waits: the status it shows counts seconds. */
export const STREAM_TICK_MS = 1_000

export interface StreamPace<T> {
  push(said: T): void
  close(): void
}

const same = (a: unknown, b: unknown): boolean => a === b || JSON.stringify(a ?? null) === JSON.stringify(b ?? null)

/** Does any field but those in `ticks` differ? A field nobody has named is a change, one added later included. */
export function differs(before: object | null | undefined, now: object | null | undefined, ticks: ReadonlySet<string>): boolean {
  const was = (before ?? {}) as Record<string, unknown>
  const is = (now ?? {}) as Record<string, unknown>
  return [...new Set([...Object.keys(was), ...Object.keys(is)])].some((key) => !ticks.has(key) && !same(was[key], is[key]))
}

export function createStreamPace<T extends { readonly terminalId: string }>(
  send: (said: T) => void,
  changed: (before: T, now: T) => boolean,
  tickMs: number = STREAM_TICK_MS
): StreamPace<T> {
  interface Told {
    readonly last: T
    readonly at: number
    readonly next: T | null
    readonly timer: ReturnType<typeof setTimeout> | null
  }
  const told = new Map<string, Told>()
  const tell = (said: T): void => {
    const timer = told.get(said.terminalId)?.timer
    if (timer) clearTimeout(timer)
    told.set(said.terminalId, { last: said, at: performance.now(), next: null, timer: null })
    send(said)
  }
  return {
    push: (said) => {
      const before = told.get(said.terminalId)
      const wait = before === undefined ? 0 : before.at + tickMs - performance.now()
      if (before === undefined || wait <= 0 || changed(before.last, said)) {
        tell(said)
        return
      }
      const timer =
        before.timer ??
        setTimeout(() => {
          const next = told.get(said.terminalId)?.next
          if (next) tell(next)
        }, wait)
      told.set(said.terminalId, { ...before, next: said, timer })
    },
    close: () => {
      for (const { timer } of told.values()) if (timer) clearTimeout(timer)
      told.clear()
    }
  }
}
