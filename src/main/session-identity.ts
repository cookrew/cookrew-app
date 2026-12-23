import { safeSegment } from './session-sandbox'

/**
 * WHO A SESSION IS, AND WHERE ITS LEDGER LIVES.
 *
 * Two things that look like bookkeeping and are not. The key decides whether a
 * returning caller finds their work or silently gets a new session; the ledger
 * path decides whether a stranger's turns land in the owner's history.
 */

/**
 * A session's identity — keyed by ACCOUNT, not credential-sub (R31).
 *
 * The distinction is correctness, not tidiness. A credential-sub is
 * per-enrolment: the same person arriving from a second device, or after a key
 * rotation, is a different `sub` — and would silently have been given a fresh
 * session and lost their work. An account survives both.
 *
 * THE ORDINAL IS REQUIRED, and the demo's own table is why: ana-1 on V1 and
 * ana-2 on V2 at the same time. So the question the instantiator asks is never
 * "does a session exist for this account" but "is there an OPEN one", and a
 * closed session's ordinal is never reused — a reused ordinal would resurrect a
 * dead session's sandbox path.
 */
export interface SessionIdentity {
  sessionId: string
  /** URL segment. Joins the workspace slug namespace, so it cannot shadow. */
  slug: string
  /** What the owner reads in the Sessions table. */
  workspaceName: string
}

export function sessionIdentity(
  serviceId: string,
  accountId: string,
  ordinal: number
): SessionIdentity {
  const account = safeSegment(accountId)
  const service = safeSegment(serviceId)
  const sessionId = `${service}-${account}-${ordinal}`
  return {
    sessionId,
    // The svc/ prefix keeps every served session in one namespace so it can
    // never collide with a workspace the owner named themselves — the owner's
    // own slugs are derived from names and never carry it.
    slug: `svc-${sessionId}`,
    workspaceName: `${accountId} · ${ordinal}`
  }
}

/**
 * The next ordinal for an account, given the ordinals already used.
 *
 * Highest + 1 over EVERY session ever minted for this account, open or closed —
 * not the count of open ones. Counting open sessions would hand a returning
 * caller the ordinal of one that has ended, and END destroys sandboxes: the new
 * session would be minted onto a path that was just deleted, or worse, onto one
 * whose deletion is still in flight.
 */
export function nextOrdinal(usedOrdinals: readonly number[]): number {
  let highest = 0
  for (const n of usedOrdinals) if (n > highest) highest = n
  return highest + 1
}

