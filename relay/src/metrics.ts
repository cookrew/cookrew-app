import type { PassRefusal, PassRole, PassVerdict } from './pass'

/**
 * WHAT THE OPERATOR READS ON LOOPBACK (:9790/metrics): counts only. No name,
 * no account, no pass is ever kept here — the reason a pass was refused, and
 * how many times, is the most this file knows about anybody.
 */

export interface PassSnapshot {
  readonly accepted: Readonly<Record<PassRole, number>>
  readonly refused: Readonly<Partial<Record<PassRefusal, number>>>
  /** How old the newest accepted pass was when it was shown (now − iat). */
  readonly lastAcceptedAgeMs: number | null
  readonly lastAcceptedAt: number | null
}

export interface PassCounters {
  count(role: PassRole, verdict: PassVerdict, now: number): void
  snapshot(): PassSnapshot
}

export function createPassCounters(): PassCounters {
  let state: PassSnapshot = { accepted: { line: 0, caller: 0 }, refused: {}, lastAcceptedAgeMs: null, lastAcceptedAt: null }
  return {
    count: (role, verdict, now) => {
      state = verdict.ok
        ? {
            ...state,
            accepted: { ...state.accepted, [role]: state.accepted[role] + 1 },
            lastAcceptedAgeMs: now - verdict.claims.iat,
            lastAcceptedAt: now
          }
        : { ...state, refused: { ...state.refused, [verdict.reason]: (state.refused[verdict.reason] ?? 0) + 1 } }
    },
    snapshot: () => state
  }
}

export interface TlsState {
  readonly loadedAt: number
  readonly notAfter: string | null
  /** Reloads that failed and kept the pair before them. */
  readonly reloads: number
  readonly lastReloadError: string | null
}
