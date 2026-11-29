/**
 * HOW MUCH AT ONCE. At most `total` model calls in flight across everyone and
 * `perUser` for one user; past either, the call is refused at once (no queue):
 * rate_limited for the user's own bound, busy for everyone's. And a budget of
 * request bytes held in memory at once, across all bodies being read.
 */

export type Entered = { readonly ok: true; leave(): void } | { readonly ok: false; readonly code: 'rate_limited' | 'busy' }

export interface Admission {
  enter(user: string): Entered
}

export function createAdmission(total: number, perUser: number): Admission {
  let inFlight = 0
  const byUser = new Map<string, number>()
  return {
    enter: (user) => {
      const mine = byUser.get(user) ?? 0
      if (mine >= perUser) return { ok: false, code: 'rate_limited' }
      if (inFlight >= total) return { ok: false, code: 'busy' }
      inFlight += 1
      byUser.set(user, mine + 1)
      let left = false
      return {
        ok: true,
        leave: () => {
          if (left) return
          left = true
          inFlight -= 1
          const now = (byUser.get(user) ?? 1) - 1
          if (now <= 0) byUser.delete(user)
          else byUser.set(user, now)
        }
      }
    }
  }
}

export interface ByteBudget {
  /** Hold `bytes` more; false (and nothing held) when that would pass the budget. */
  take(bytes: number): boolean
  give(bytes: number): void
}

export function createByteBudget(max: number): ByteBudget {
  let held = 0
  return {
    take: (bytes) => {
      if (held + bytes > max) return false
      held += bytes
      return true
    },
    give: (bytes) => {
      held = Math.max(0, held - bytes)
    }
  }
}
