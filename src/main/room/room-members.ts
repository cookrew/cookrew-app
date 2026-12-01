import type { RoomMember } from '../../shared/room'

/**
 * WHO IS IN THE ROOM (S6): the owner, and the guests the owner listed at the
 * registry for this sandbox device (`sandbox.guests` on its device row).
 *
 * A pass lives ten minutes and the owner can take a guest off the list in one,
 * so the pass is not the answer to "still a guest?". The list is:
 *
 *   · read again when it is older than 30 s and a guest asks for anything;
 *   · read again when a pass this room has not seen before arrives (a new jti);
 *   · shown (GET api/room) from a copy at most 60 s old.
 *
 * HOW LONG A REMOVED MEMBER IS STILL LET IN HERE (the cache's bounds; the
 * relay in front refuses them on their next request, at once, because the
 * registry holds the list):
 *   · a change needs a list read in the last 2 s, then a successful registry
 *     check started after the body was received, with no cache fallback;
 *   · a new pass re-reads it (at most every 2 s): at most ~2 s;
 *   · a read on a pass already seen: at most 30 s;
 *   · an open stream: closed on removal or 30 s after the last successful list read.
 *
 * FAIL CLOSED. A list that could not be read for longer than 30 s admits no
 * guest at all: silence from the registry is not a guest list. The owner is
 * never refused for it. Every time the list is read, a guest no longer on it
 * is told to `onRemoved`, which ends that guest's open streams at once.
 */

export interface RoomMembersDeps {
  /** The account's username: the owner. Null while signed out. */
  readonly owner: () => string | null
  /** The guest list on this device's registry row; null when it cannot be read just now. */
  readonly guests: (signal: AbortSignal) => Promise<readonly string[] | null>
  readonly now?: () => number
}

export type MemberStanding = 'in' | 'out' | 'unknown'

export interface RoomMembers {
  /** Owner first, then the guests, from a list at most 60 s old. */
  members(): Promise<readonly RoomMember[]>
  /**
   * Is this person a guest right now? Re-read past 30 s, or for a pass not seen
   * before; with `fresh` (a member about to change something), past 2 s.
   */
  admits(username: string, jti: string, options?: { readonly fresh?: boolean }): Promise<boolean>
  /**
   * The same question with the third answer said: 'in', 'out' (the list was
   * read and does not hold them), or 'unknown' (no list fresh enough to say,
   * because cookrew.dev did not answer). Only 'in' lets anyone in.
   */
  admission(username: string, jti: string, options?: { readonly fresh?: boolean }): Promise<MemberStanding>
  /** How many reads of the list have started so far: taken when a change's body arrives (confirmWrite's `after`). */
  readMark(): number
  /**
   * A change's check: answered from a read that STARTED after `after` was
   * taken (readMark, when its body arrived) — one already done, or one in
   * flight, shared — else a new one. Never from an older read or the cache.
   */
  confirmWrite(username: string, after: number): Promise<MemberStanding>
  /** Recheck the current write window synchronously at the point of append. */
  writeStanding(username: string): MemberStanding
  /** The last successful list's deadline, or null if not on a fresh list. */
  freshUntil(username: string): number | null
  /** Told the usernames that left the list each time it is read. */
  onRemoved(listener: (gone: readonly string[]) => void): () => void
  /** Read the list now (a stream's clock calls this). */
  refresh(): Promise<void>
}

export const MEMBERS_SHOW_MS = 60_000
export const MEMBERS_CHECK_MS = 30_000
/** A read that has not answered by now is no list: a room must not hang on cookrew.dev. */
export const MEMBERS_DEADLINE_MS = 3_000
/** However many new passes arrive, the list is read at most this often. */
const MEMBERS_MIN_MS = 2_000
/** Passes remembered, to know a new one: far past a room's guests × an hour of passes. */
const JTIS_MAX = 2048

export function createRoomMembers(deps: RoomMembersDeps): RoomMembers {
  const now = deps.now ?? Date.now
  let held: { guests: readonly string[]; at: number; seq: number } | null = null
  let tried = 0
  let reading: Promise<boolean> | null = null
  /** Reads started so far; the one in flight, if any, is number `started`. */
  let started = 0
  let jtis: ReadonlySet<string> = new Set()
  let listeners: readonly ((gone: readonly string[]) => void)[] = []

  const read = (): Promise<boolean> => {
    if (reading !== null) return reading
    tried = now()
    started += 1
    const seq = started
    // The registry may take its time; after MEMBERS_DEADLINE_MS the answer is "no list" (fail closed).
    const abort = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    const deadline = new Promise<null>((resolve) => {
      timer = setTimeout(() => {
        resolve(null)
        abort.abort()
      }, MEMBERS_DEADLINE_MS)
      timer.unref?.()
    })
    reading = Promise.race([Promise.resolve().then(() => deps.guests(abort.signal)).catch(() => null), deadline])
      .then((guests) => {
        if (guests === null) return false
        const before = held?.guests ?? []
        held = { guests: [...new Set(guests)], at: now(), seq }
        const gone = before.filter((one) => !held?.guests.includes(one))
        if (gone.length > 0) for (const listener of listeners) listener(gone)
        return true
      })
      .finally(() => {
        clearTimeout(timer)
        reading = null
      })
    return reading
  }

  /** The list, if it is fresh enough to say who may come in; else null (fail closed). */
  const current = (within = MEMBERS_SHOW_MS): readonly string[] | null => (held !== null && now() - held.at <= within ? held.guests : null)

  const standing = (username: string, within: number): MemberStanding => {
    const guests = current(within)
    if (guests === null) return 'unknown'
    const owner = deps.owner()
    return owner !== null && username !== owner && guests.includes(username) ? 'in' : 'out'
  }

  const admission = async (username: string, jti: string, options?: { readonly fresh?: boolean }): Promise<MemberStanding> => {
    // A pass this room has not seen before: the list is read again for it.
    const unseen = !jtis.has(jti)
    if (unseen) jtis = new Set([...[...jtis].slice(-(JTIS_MAX - 1)), jti])
    // A change (`fresh`) is decided on a list read in the last 2 s, and nothing older: a failed read is no fallback.
    // Anything else on the 30 s window: a list only just too old to admit is read again here.
    const window = options?.fresh === true ? MEMBERS_MIN_MS : MEMBERS_CHECK_MS
    const old = held === null || now() - held.at > window
    if ((old || unseen) && now() - tried >= MEMBERS_MIN_MS) await read()
    else if (reading !== null) await reading
    return standing(username, window)
  }

  return {
    members: async () => {
      if (held === null || now() - held.at > MEMBERS_SHOW_MS) await read()
      const owner = deps.owner()
      const guests = held?.guests ?? []
      return [...(owner ? [{ username: owner, role: 'owner' as const }] : []), ...guests.filter((one) => one !== owner).map((username) => ({ username, role: 'guest' as const }))]
    },
    admits: async (username, jti, options) => (await admission(username, jti, options)) === 'in',
    admission: (username, jti, options) => admission(username, jti, options),
    readMark: () => started,
    confirmWrite: async (username, after) => {
      // A read that started after the body arrived answers for it: done already, or in flight (shared).
      if (held !== null && held.seq > after) return standing(username, MEMBERS_MIN_MS)
      if (reading !== null && started > after) return (await reading) ? standing(username, MEMBERS_MIN_MS) : 'unknown'
      // One that started before it does not: let it finish, then ask again.
      if (reading !== null) await reading
      return (await read()) ? standing(username, MEMBERS_MIN_MS) : 'unknown'
    },
    writeStanding: (username) => standing(username, MEMBERS_MIN_MS),
    freshUntil: (username) => (held !== null && standing(username, MEMBERS_CHECK_MS) === 'in' ? held.at + MEMBERS_CHECK_MS : null),
    onRemoved: (listener) => {
      listeners = [...listeners, listener]
      return () => {
        listeners = listeners.filter((one) => one !== listener)
      }
    },
    refresh: async () => { await read() }
  }
}
