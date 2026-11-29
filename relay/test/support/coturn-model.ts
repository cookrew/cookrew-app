import { createHmac } from 'node:crypto'

/**
 * coturn 4.6.0, AS FAR AS A use-auth-secret SERVER DECIDES WHO GETS AN
 * ALLOCATION: transcribed from its own source, so a test can hold what the
 * relay issues to what coturn will actually do with it. Read at the 4.6.0 tag:
 *
 *   src/apps/relay/userdb.c
 *     get_rest_api_timestamp      the expiry: the digits before the ':' (or,
 *                                 when the part before it is not all digits,
 *                                 the number after it), read with atol
 *     get_real_username           what quotas are counted under: the part
 *                                 after the ':' when the part before it is
 *                                 all digits — NOT the whole username
 *     get_user_key                refuses a timestamp that is before now;
 *                                 the key is base64(HMAC-SHA1(secret, username))
 *     check_new_allocation_quota  total-quota first, then user-quota per real
 *                                 username (the first allocation of a name is
 *                                 never refused by user-quota)
 *   src/apps/relay/netengine.c
 *     allocate_bps                with bps-capacity set, each allocation
 *                                 RESERVES max-bps from it; the last one gets
 *                                 what is left; after that 486
 *   src/server/ns_turn_server.c
 *     check_stun_auth             the key is derived once per client 5-tuple
 *                                 (hmackey_set) and reused: a REFRESH is not
 *                                 checked against the expiry again
 *
 * This is a model, not coturn: no STUN is spoken. What it pins is the part
 * of coturn's behaviour the relay's credentials and config are written for.
 */

export interface CoturnLimits {
  readonly secret: string
  readonly userQuota: number
  readonly totalQuota: number
  readonly maxBps: number
  /** 0: no capacity, as coturn's default. */
  readonly bpsCapacity: number
}

export type Allocated = { readonly ok: true; readonly bps: number } | { readonly ok: false; readonly code: 401 | 437 | 486; readonly reason: string }

/** C's atol: optional blanks and sign, then digits; 0 when there are none. */
const atol = (text: string): number => {
  const found = /^\s*([+-]?\d+)/.exec(text)
  return found === null ? 0 : Number(found[1])
}

const allDigits = (text: string): boolean => /^[0-9]*$/.test(text)

/** userdb.c · get_rest_api_timestamp, separator ':'. */
export function restTimestamp(username: string): number {
  const at = username.indexOf(':')
  if (at < 0) return atol(username)
  if (at === 0) return atol(username.slice(1))
  return allDigits(username.slice(0, at)) ? atol(username.slice(0, at)) : atol(username.slice(at + 1))
}

/** userdb.c · get_real_username, separator ':'. */
export function realUsername(username: string): string {
  const at = username.indexOf(':')
  if (at < 0) return username
  if (at === 0) return username.slice(1)
  return allDigits(username.slice(0, at)) ? username.slice(at + 1) : username.slice(0, at)
}

/** coturn 4.6.0's `config: Record<string, string>` reader, for the lines the model needs. */
export function limitsFromConfig(text: string): CoturnLimits {
  const setting = (key: string): string | null => new RegExp(`^${key}=(.*)$`, 'm').exec(text)?.[1] ?? null
  const number = (key: string): number => Number(setting(key) ?? '0')
  const secret = setting('static-auth-secret')
  if (secret === null) throw new Error('the config has no static-auth-secret')
  return { secret, userQuota: number('user-quota'), totalQuota: number('total-quota'), maxBps: number('max-bps'), bpsCapacity: number('bps-capacity') }
}

interface Session {
  readonly username: string
  readonly real: string
  readonly bps: number
}

export interface CoturnModel {
  /** An ALLOCATE from a new client 5-tuple, at `nowS` (unix seconds). */
  allocate(tuple: string, username: string, credential: string, nowS: number): Allocated
  /** A REFRESH on an allocation that exists: the key derived at ALLOCATE is reused. */
  refresh(tuple: string): boolean
  release(tuple: string): void
  /** Allocations counted under each real username. */
  counts(): ReadonlyMap<string, number>
}

export function createCoturnModel(limits: CoturnLimits): CoturnModel {
  const sessions = new Map<string, Session>()
  let perUser = new Map<string, number>()
  let total = 0
  let reserved = 0

  const keyFor = (username: string): string => createHmac('sha1', limits.secret).update(username, 'utf8').digest('base64')

  /** netengine.c · allocate_bps(bps, 1). */
  const reserve = (bps: number): number => {
    if (bps <= 0) return 0
    if (limits.bpsCapacity === 0) {
      reserved += bps
      return bps
    }
    if (reserved >= limits.bpsCapacity) return 0
    const left = limits.bpsCapacity - reserved
    const given = left <= bps ? left : bps
    reserved += given
    return given
  }

  /** userdb.c · check_new_allocation_quota. */
  const takeQuota = (real: string): boolean => {
    if (limits.totalQuota > 0 && total >= limits.totalQuota) return false
    const held = perUser.get(real)
    if (held === undefined) {
      perUser = new Map(perUser).set(real, 1)
      total += 1
      return true
    }
    if (limits.userQuota > 0 && held >= limits.userQuota) return false
    perUser = new Map(perUser).set(real, held + 1)
    total += 1
    return true
  }

  const giveQuota = (real: string): void => {
    const held = perUser.get(real) ?? 0
    const next = new Map(perUser)
    if (held <= 1) next.delete(real)
    else next.set(real, held - 1)
    perUser = next
    total = Math.max(0, total - 1)
  }

  return {
    allocate: (tuple, username, credential, nowS) => {
      if (sessions.has(tuple)) return { ok: false, code: 437, reason: 'Allocation mismatch' }
      // get_user_key: an expired timestamp is refused before any HMAC is computed.
      if (restTimestamp(username) < nowS) return { ok: false, code: 401, reason: 'expired' }
      if (keyFor(username) !== credential) return { ok: false, code: 401, reason: 'integrity' }
      const real = realUsername(username)
      if (!takeQuota(real)) return { ok: false, code: 486, reason: 'Allocation Quota Reached' }
      const bps = reserve(limits.maxBps)
      if (limits.maxBps > 0 && bps === 0) {
        giveQuota(real)
        return { ok: false, code: 486, reason: 'Allocation Bandwidth Quota Reached' }
      }
      sessions.set(tuple, { username, real, bps })
      return { ok: true, bps }
    },
    refresh: (tuple) => sessions.has(tuple),
    release: (tuple) => {
      const session = sessions.get(tuple)
      if (session === undefined) return
      sessions.delete(tuple)
      giveQuota(session.real)
      reserved = Math.max(0, reserved - session.bps)
    },
    counts: () => perUser
  }
}
