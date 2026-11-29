import type { Ledger } from './ledger'
import { silentLog, type Log } from './log'
import type { OpenApi } from './openapi'
import { periodStart } from './reset'
import { userOf } from './sub-keys'

/**
 * THE UPSTREAM'S OWN COUNT, as a cross-check on the ledger. Every
 * `intervalMs` the tagged sub-keys' spend today (usedQuotaCostCredit) is
 * summed per user and in all, and handed to the ledger, which only ever
 * raises its numbers by it (and logs the drift). In the first GRACE_MS after
 * the reset the upstream may still report yesterday, so it is not believed
 * then. A poll that fails leaves the ledger as it is.
 */

export const GRACE_MS = 15 * 60 * 1000

export interface CrossCheckOptions {
  readonly api: OpenApi
  readonly tag: string
  readonly ledger: Pick<Ledger, 'observe'>
  readonly utcOffsetHours: number
  readonly resetHour: number
  readonly intervalMs: number
  readonly now?: () => number
  readonly log?: Log
}

export interface CrossCheck {
  poll(): Promise<void>
  start(): void
  stop(): void
}

export function createCrossCheck(options: CrossCheckOptions): CrossCheck {
  const now = options.now ?? Date.now
  const log = options.log ?? silentLog
  let timer: NodeJS.Timeout | null = null

  const poll = async (): Promise<void> => {
    try {
      const keys = await options.api.list(options.tag)
      const at = now()
      if (at - periodStart(at, options.utcOffsetHours, options.resetHour) < GRACE_MS) return
      const perUser = keys.reduce((users, key) => {
        const user = userOf(key.description)
        return user === null ? users : new Map([...users, [user, (users.get(user) ?? 0) + key.usedCredit]])
      }, new Map<string, number>())
      options.ledger.observe(perUser, keys.reduce((total, key) => total + key.usedCredit, 0))
    } catch {
      log({ ev: 'cross_check_failed', note: 'the ledger stands as it is' })
    }
  }

  return {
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
    }
  }
}
