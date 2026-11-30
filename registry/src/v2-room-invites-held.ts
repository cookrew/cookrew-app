import { createHash, randomBytes } from 'node:crypto'

/**
 * ROOM INVITES, AS THE ROOM STORE HOLDS THEM (src/shared/room-invites.ts is
 * the contract). Pure: the shape on disk, its parser and its bounds.
 *
 * HASHED AT REST. The store keeps sha256(token), never the token: the token
 * is said once, in the owner's 201, and a copy of the file opens no room.
 * Looking one up hashes what the caller holds and compares hashes.
 *
 * BOUNDED PER ROOM, so a room's record stays small however often its owner
 * mints: at most ROOM_INVITES_LIVE_MAX live ones (minting another drops the
 * oldest live one, which then answers as unknown), and the revoked and the
 * expired are kept ROOM_INVITE_KEEP_MS (so a link answers "revoked" or
 * "expired" for a week, not "unknown"), at most ROOM_INVITES_SPENT_MAX of
 * them, oldest dropped first. Nothing here names who minted or who used an
 * invite: the room's member list is where names live.
 */

export interface StoredInvite {
  /** sha256 of the token, base64url (43 characters). */
  readonly hash: string
  readonly createdAt: number
  readonly expiresAt: number
  /** When the owner took it back, or a change of owner did. */
  readonly revokedAt?: number
}

export const ROOM_INVITES_LIVE_MAX = 10
export const ROOM_INVITES_SPENT_MAX = 40
export const ROOM_INVITE_KEEP_MS = 7 * 24 * 60 * 60 * 1000
const HASH = /^[A-Za-z0-9_-]{43}$/

/** 32 random bytes, base64url: the token the link carries. */
export const mintInviteToken = (): string => randomBytes(32).toString('base64url')

export const hashInvite = (token: string): string => createHash('sha256').update(token).digest('base64url')

const isCount = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0

const parseInvite = (raw: unknown): StoredInvite | null => {
  if (typeof raw !== 'object' || raw === null) return null
  const r = raw as Record<string, unknown>
  if (typeof r.hash !== 'string' || !HASH.test(r.hash)) return null
  if (!isCount(r.createdAt) || !isCount(r.expiresAt) || r.expiresAt < r.createdAt) return null
  if (r.revokedAt !== undefined && !isCount(r.revokedAt)) return null
  return { hash: r.hash, createdAt: r.createdAt, expiresAt: r.expiresAt, ...(r.revokedAt === undefined ? {} : { revokedAt: r.revokedAt }) }
}

/**
 * A ROOM'S INVITES AS READ FROM DISK. Unlike the room's own fields, a bad
 * invite drops only itself, never the room: an invite that cannot be read is
 * one that admits nobody, which is the safe way for it to fail. Undefined when
 * there are none, so a room without invites is written as it always was.
 */
export function parseStoredInvites(raw: unknown, at: number): readonly StoredInvite[] | undefined {
  if (!Array.isArray(raw)) return undefined
  const seen = new Set<string>()
  const invites = raw.slice(0, ROOM_INVITES_LIVE_MAX + ROOM_INVITES_SPENT_MAX).flatMap((item) => {
    const invite = parseInvite(item)
    if (invite === null || seen.has(invite.hash)) return []
    seen.add(invite.hash)
    return [invite]
  })
  return boundInvites(invites, at)
}

export const isLive = (invite: StoredInvite, at: number): boolean => invite.revokedAt === undefined && at < invite.expiresAt

/** When an invite stopped working: revoked, or expired. */
const spentAt = (invite: StoredInvite): number => invite.revokedAt ?? invite.expiresAt

/**
 * THE BOUNDS, APPLIED: spent invites past their week go, then the oldest
 * spent ones beyond their cap, then the oldest live ones beyond theirs.
 * Undefined when nothing is left.
 */
export function boundInvites(invites: readonly StoredInvite[], at: number): readonly StoredInvite[] | undefined {
  const live = invites.filter((i) => isLive(i, at)).sort((a, b) => b.createdAt - a.createdAt).slice(0, ROOM_INVITES_LIVE_MAX)
  const spent = invites
    .filter((i) => !isLive(i, at) && at - spentAt(i) < ROOM_INVITE_KEEP_MS)
    .sort((a, b) => spentAt(b) - spentAt(a))
    .slice(0, ROOM_INVITES_SPENT_MAX)
  const kept = [...live, ...spent].sort((a, b) => a.createdAt - b.createdAt)
  return kept.length === 0 ? undefined : kept
}

/** Every live invite revoked at `at`: what a change of owner does (the new owner never held those tokens). */
export const revokeLive = (invites: readonly StoredInvite[] | undefined, at: number): readonly StoredInvite[] | undefined =>
  invites === undefined ? undefined : boundInvites(invites.map((i) => (isLive(i, at) ? { ...i, revokedAt: at } : i)), at)
