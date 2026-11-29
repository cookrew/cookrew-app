import { silentLog, type Log } from './log'
import type { OpenApi } from './openapi'
import { periodStart } from './reset'

/**
 * ALL USERS TOGETHER, PER DAY. Every `intervalMs` the gateway sums what each
 * sub-key with its tag has spent in the upstream's current day
 * (usedQuotaCostCredit). At or past `cap`, new requests are refused until
 * the upstream's daily reset: a sum taken before the reset no longer counts
 * once it has passed, so the pause lifts on the hour, not on the next poll.
 * A poll that fails keeps the last sum.
 */

export interface GlobalCapOptions {
  readonly api: OpenApi
  readonly tag: string
  readonly cap: number
  readonly utcOffsetHours: number
  readonly resetHour: number
  readonly intervalMs: number
  readonly now?: () => number
  readonly log?: Log
}

export interface GlobalCapStatus {
  readonly usedCredit: number
  readonly cap: number
  readonly paused: boolean
  readonly sampledAt: number | null
}

export interface GlobalCap {
  paused(): boolean
  poll(): Promise<void>
  start(): void
  stop(): void
  status(): GlobalCapStatus
}

export function createGlobalCap(options: GlobalCapOptions): GlobalCap {
  const now = options.now ?? Date.now
  const log = options.log ?? silentLog
  let sample: { readonly sum: number; readonly at: number } | null = null
  let timer: NodeJS.Timeout | null = null

  const today = (): number => {
    const at = now()
    return sample !== null && sample.at >= periodStart(at, options.utcOffsetHours, options.resetHour) ? sample.sum : 0
  }
  const paused = (): boolean => today() >= options.cap

  const poll = async (): Promise<void> => {
    try {
      const keys = await options.api.list(options.tag)
      const was = paused()
      const sum = keys.reduce((total, key) => total + key.usedCredit, 0)
      sample = { sum, at: now() }
      if (paused() !== was) log({ ev: paused() ? 'global_paused' : 'global_resumed', credits: sum, count: keys.length })
    } catch {
      log({ ev: 'global_poll_failed', note: 'keeping the last sum' })
    }
  }

  return {
    paused,
    poll,
    start: () => {
      if (timer !== null) return
      void poll()
      timer = setInterval(() => void poll(), options.intervalMs)
      timer.unref()
    },
    stop: () => {
      if (timer !== null) clearInterval(timer)
      timer = null
    },
    status: () => ({ usedCredit: today(), cap: options.cap, paused: paused(), sampledAt: sample?.at ?? null })
  }
}
