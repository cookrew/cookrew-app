import { createPublicKey, verify } from 'node:crypto'
import { registryOrigin } from './registry-origin'

/**
 * A v2 CALL TOKEN AT THE DOOR — the identity-v2 sign-in, verified offline.
 *
 * cookrew.dev mints a ten-minute `call` token naming ONE door (`aud` is the
 * published `@handle/team`), one PERSON (`sub` is the username), one DEVICE
 * (`dev`) and, when a seat admitted them, the SEAT (`seat`). The format is
 * exactly what registry/src/v2-tokens.ts writes:
 * `${base64url(JSON claims)}.${base64url(ed25519 sig)}`, the signature over
 * the ASCII bytes of the body.
 *
 * WHY A SECOND VERIFIER AND NOT AN EDIT TO registry-token.ts. The v1 verifier
 * answers a different question — a handle and nothing else, from a key served
 * at a different path — and doors on the old path keep using it unchanged
 * through phase 6. Widening it would have made one function answer two wire
 * contracts, and the first thing to drift would have been which fields are
 * REQUIRED. `seat` in particular must be readable as "absent", never as
 * "wildcard": the whole 403 depends on that distinction.
 *
 * WHAT MAKES THIS DIFFERENT FROM v1, in three lines:
 *   · the key comes from `/v2/keys`, which publishes a REVOCATION LIST beside
 *     the JWK — the only thing an offline verifier can be told about a device
 *     or a session that was cut off after its token was minted;
 *   · the sub is a username, and it is never `acct-`-prefixed on the wire
 *     (that prefix is the DOOR's namespace, added when the caller is seated);
 *   · `scope` must be exactly 'call'; a session token at a door is a token
 *     being spent somewhere it was not minted for.
 *
 * Everything that is not the one accepted shape is null. Which check failed is
 * not something a stranger gets to learn, and the gate answers every null with
 * the same 401.
 */

/** What the door learns from a good token. */
export interface V2CallIdentity {
  /** The account, no `@`. THE PERSON — the identity the door seats. */
  username: string
  /** The device that asked. A fact about presence, never about permission. */
  dev: string
  /** The seat that admitted them, or null when none did. */
  seat: string | null
}

/** The claims a v2 call token may carry. */
export interface V2CallClaims {
  sub: string
  dev: string
  scope: 'call'
  exp: number
  jti: string
  aud: string
  seat?: string
}

/** What `/v2/keys` publishes: the public half and everything cut off. */
export interface V2KeyMaterial {
  jwk: Record<string, unknown>
  /** Device ids and session ids whose tokens are refused however well they verify. */
  revoked: readonly string[]
}

/** Where the key comes from. Injected so a test needs no registry. */
export interface V2KeySource {
  /** The current material, or null when the registry cannot give it. */
  fetch(): Promise<V2KeyMaterial | null>
}

/**
 * A DEVICE GRANT (registry/src/v2-device-grant.ts): this account verified this
 * device key within the last twelve hours, for every machine of the account.
 */
export interface V2Grant {
  readonly username: string
  readonly dev: string
  /** RFC 7638 thumbprint of the device key the grant was issued to. */
  readonly jkt: string
  readonly exp: number
  /** A watch's pass: it admits a watch's token only, never a device's. */
  readonly watch?: true
  /** Another machine of the account: admitted as a device here, until revoked. */
  readonly machine?: true
  /**
   * A trusted phone (owner 2026-11-16): admitted as a device here, until revoked.
   * `since` is when it was made one: a phone forgotten here stays out until it
   * joins the account again with a new phone's code.
   */
  readonly phone?: true
  readonly since?: number
  /** The sign-in it was minted under: its end ends what it let in. */
  readonly sid?: string
}

export interface V2CallTokenVerifier {
  /** The caller, or null. `aud` is THIS door's published name. */
  verify(token: string, aud: string): Promise<V2CallIdentity | null>
  /** A device grant, or null: signature, scope, expiry and the revoked list. */
  grant(token: string): Promise<V2Grant | null>
  /** A verified guest pass, null for refusal, or 'unreachable' when keys could not be read. */
  guest?(token: string): Promise<V2GuestClaims | null | 'unreachable'>
  /**
   * Ask the registry now, whatever the cache says, and answer whether it gave
   * anything. TRUE means the revoked list below is current as of this moment;
   * FALSE means the registry could not be reached and nothing was learned.
   *
   * It exists because the OTHER reader of the revoked list is not a door and
   * has no traffic of its own: admission on the LAN has to be withdrawn on a
   * clock, not when a stranger next happens to call a served crew.
   */
  refresh(): Promise<boolean>
}

/** A cookrew.dev username — the only sub a v2 call token may carry. */
export const V2_USERNAME = /^[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])?$/
/** The audience a call token names: `@handle/team`, as the registry checks it. */
export const V2_AUDIENCE =
  /^@[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])?\/[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/
/** How long fetched material is trusted before it is asked for again. */
export const V2_KEY_TTL_MS = 60 * 60 * 1000

/**
 * The registry this door verifies against. Overridable for a test deployment.
 *
 * One reading, in registry-origin.ts: a door that trusted a different registry
 * from the one the account signs in at would refuse every honest caller.
 */
export function v2RegistryOrigin(): string {
  return registryOrigin()
}

function isEd25519Jwk(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null) return false
  const jwk = value as Record<string, unknown>
  return jwk.kty === 'OKP' && jwk.crv === 'Ed25519' && typeof jwk.x === 'string'
}

/** `GET /v2/keys` — the JWK and the revoked list, in one answer. */
export function v2KeysOverHttp(origin: string): V2KeySource {
  return {
    fetch: async () => {
      const answer = await fetch(new URL('/v2/keys', origin), {
        signal: AbortSignal.timeout(5000)
      })
      if (!answer.ok) return null
      const body = (await answer.json()) as { jwk?: unknown; revoked?: unknown }
      if (!isEd25519Jwk(body.jwk)) return null
      // A malformed revoked list reads as EMPTY, not as a refusal to serve.
      // The alternative — treating an unreadable list as "trust nothing" —
      // takes every honest caller down with one bad deploy of the registry.
      const revoked = Array.isArray(body.revoked)
        ? body.revoked.filter((id): id is string => typeof id === 'string')
        : []
      return { jwk: body.jwk, revoked }
    }
  }
}

/** The signature holds under this key: the body is cookrew.dev's own words. */
export function v2SignatureHolds(token: string, jwk: Record<string, unknown>): boolean {
  const parts = token.split('.')
  if (parts.length !== 2 || parts[0].length === 0 || parts[1].length === 0) return false
  if (!isEd25519Jwk(jwk)) return false
  try {
    return verify(
      null,
      Buffer.from(parts[0], 'utf8'),
      createPublicKey({ key: jwk as never, format: 'jwk' }),
      Buffer.from(parts[1], 'base64url')
    )
  } catch {
    return false
  }
}

/** The claims, if the body is the one shape and they are good for this door now. */
export function v2CallClaimsFor(token: string, aud: string, now: number): V2CallClaims | null {
  const [body] = token.split('.')
  if (!body) return null
  let parsed: unknown
  try {
    parsed = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'))
  } catch {
    return null
  }
  if (typeof parsed !== 'object' || parsed === null) return null
  const claims = parsed as Record<string, unknown>
  if (claims.scope !== 'call') return null
  if (typeof claims.exp !== 'number' || !Number.isFinite(claims.exp) || claims.exp <= now) {
    return null
  }
  if (typeof claims.aud !== 'string' || !V2_AUDIENCE.test(claims.aud) || claims.aud !== aud) {
    return null
  }
  if (typeof claims.sub !== 'string' || !V2_USERNAME.test(claims.sub)) return null
  if (typeof claims.dev !== 'string' || claims.dev.length === 0) return null
  if (typeof claims.jti !== 'string' || claims.jti.length === 0) return null
  // A SEAT IS AN ID OR IT IS NOT THERE. Anything else is a token somebody
  // shaped by hand, and a door must not read it as a seat — nor may it read
  // absence as one, which is what the 403 in served-endpoints.ts turns on.
  if (claims.seat !== undefined && (typeof claims.seat !== 'string' || claims.seat === '')) {
    return null
  }
  return {
    sub: claims.sub,
    dev: claims.dev,
    scope: 'call',
    exp: claims.exp,
    jti: claims.jti,
    aud: claims.aud,
    ...(claims.seat === undefined ? {} : { seat: claims.seat as string })
  }
}

/** A grant's claims, if the body is one and it is good now. */
export function v2GrantClaimsFor(token: string, now: number): (V2Grant & { jti: string; sid: string }) | null {
  return grantClaimsIn(token, now, 'grant')
}

/** A watch's pass (registry v2-tokens.ts · mintWatchGrant): a grant in its own scope, marked so. */
export function v2WatchGrantClaimsFor(token: string, now: number): (V2Grant & { jti: string; sid: string }) | null {
  const claims = grantClaimsIn(token, now, 'watch-grant')
  return claims === null ? null : { ...claims, watch: true }
}

/** A machine's pass (registry v2-tokens.ts · mintMachineGrant), marked so. */
export function v2MachineGrantClaimsFor(token: string, now: number): (V2Grant & { jti: string; sid: string }) | null {
  const claims = grantClaimsIn(token, now, 'machine-grant')
  return claims === null ? null : { ...claims, machine: true }
}

/** A trusted phone's pass (registry v2-tokens.ts · mintPhoneGrant), marked so, with when it was trusted. */
export function v2PhoneGrantClaimsFor(token: string, now: number): (V2Grant & { jti: string; sid: string; since: number }) | null {
  const claims = grantClaimsIn(token, now, 'phone-grant')
  // A phone pass that does not say when the phone was trusted is not one.
  return claims === null || claims.since === undefined ? null : { ...claims, phone: true, since: claims.since }
}

/** Any pass this Mac reads, in whichever scope it came. */
export function v2AnyGrantClaimsFor(token: string, now: number): (V2Grant & { jti: string; sid: string }) | null {
  return v2GrantClaimsFor(token, now) ?? v2WatchGrantClaimsFor(token, now) ?? v2MachineGrantClaimsFor(token, now) ?? v2PhoneGrantClaimsFor(token, now)
}

function grantClaimsIn(token: string, now: number, scope: 'grant' | 'watch-grant' | 'machine-grant' | 'phone-grant'): (V2Grant & { jti: string; sid: string }) | null {
  const [body] = token.split('.')
  if (!body) return null
  let claims: Record<string, unknown>
  try {
    const parsed: unknown = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'))
    if (typeof parsed !== 'object' || parsed === null) return null
    claims = parsed as Record<string, unknown>
  } catch {
    return null
  }
  if (claims.scope !== scope || claims.aud !== undefined) return null
  if (typeof claims.exp !== 'number' || !Number.isFinite(claims.exp) || claims.exp <= now) return null
  if (typeof claims.sub !== 'string' || !V2_USERNAME.test(claims.sub)) return null
  if (typeof claims.dev !== 'string' || claims.dev.length === 0) return null
  if (typeof claims.jti !== 'string' || claims.jti.length === 0) return null
  if (typeof claims.jkt !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(claims.jkt)) return null
  // The sitting it was minted under: its end ends the pass.
  if (typeof claims.sid !== 'string' || claims.sid.length === 0) return null
  // When a phone was trusted (a phone pass only reads it): a finite moment, or absent.
  const since = typeof claims.since === 'number' && Number.isFinite(claims.since) && claims.since >= 0 ? claims.since : undefined
  return { username: claims.sub, dev: claims.dev, jkt: claims.jkt, exp: claims.exp, jti: claims.jti, sid: claims.sid, ...(since === undefined ? {} : { since }) }
}

/**
 * A GUEST'S PASS INTO ONE SANDBOX ROOM (S6, registry `POST /v2/guest-pass`):
 * another account's person (`sub`), on their device (`gdev`, key `jkt`), let
 * into the room of `owner`'s sandbox device `dev` for ten minutes. Its own
 * scope, never read by `v2AnyGrantClaimsFor`: a guest pass is no device's pass
 * on any route but the room's (main/room/guest-gate.ts).
 */
export interface V2GuestClaims {
  readonly username: string
  readonly owner: string
  /** The sandbox device the room is on. */
  readonly dev: string
  /** The guest's own device. */
  readonly gdev: string
  readonly jkt: string
  readonly sid: string
  readonly exp: number
  readonly jti: string
}

/** A guest pass's claims, if the body is exactly one and it is good now. Signature not checked here. */
export function v2GuestClaimsFor(token: string, now: number): V2GuestClaims | null {
  const [body] = token.split('.')
  if (!body) return null
  let claims: Record<string, unknown>
  try {
    const parsed: unknown = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'))
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null
    claims = parsed as Record<string, unknown>
  } catch {
    return null
  }
  if (claims.scope !== 'guest' || claims.aud !== undefined) return null
  if (typeof claims.exp !== 'number' || !Number.isFinite(claims.exp) || claims.exp <= now) return null
  if (typeof claims.sub !== 'string' || !V2_USERNAME.test(claims.sub)) return null
  if (typeof claims.owner !== 'string' || !V2_USERNAME.test(claims.owner)) return null
  // A person is never their own guest: the owner's room is theirs by their pairing.
  if (claims.sub === claims.owner) return null
  for (const id of [claims.dev, claims.gdev, claims.jti, claims.sid]) {
    if (typeof id !== 'string' || id.length === 0 || id.length > 128) return null
  }
  if (typeof claims.jkt !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(claims.jkt)) return null
  return {
    username: claims.sub,
    owner: claims.owner,
    dev: claims.dev as string,
    gdev: claims.gdev as string,
    jkt: claims.jkt,
    sid: claims.sid as string,
    exp: claims.exp,
    jti: claims.jti as string
  }
}

const guestCut = (claims: V2GuestClaims, revoked: readonly string[]): boolean =>
  [claims.dev, claims.jti, claims.gdev, claims.sid].some((id) => revoked.includes(id))

/** The pure check for a guest pass: cookrew.dev's signature, the claims, and none of dev/jti/gdev/sid cut off. */
export function verifyV2GuestPass(token: string, material: V2KeyMaterial, now: number): V2GuestClaims | null {
  if (!v2SignatureHolds(token, material.jwk)) return null
  const claims = v2GuestClaimsFor(token, now)
  return claims === null || guestCut(claims, material.revoked) ? null : claims
}

/** The pure check for a grant: cookrew.dev's signature, the claims, and not cut off. */
export function verifyV2Grant(token: string, material: V2KeyMaterial, now: number): V2Grant | null {
  if (!v2SignatureHolds(token, material.jwk)) return null
  // A device's pass, a watch's, a machine's or a phone's: the revoked list ends each.
  const claims = v2AnyGrantClaimsFor(token, now)
  if (claims === null) return null
  const cut = [claims.dev, claims.jti, claims.sid]
  if (cut.some((id) => material.revoked.includes(id))) return null
  return {
    username: claims.username,
    dev: claims.dev,
    jkt: claims.jkt,
    exp: claims.exp,
    sid: claims.sid,
    ...(claims.watch ? { watch: true as const } : {}),
    ...(claims.machine ? { machine: true as const } : {}),
    ...(claims.phone ? { phone: true as const, since: claims.since } : {})
  }
}

/** Was this token cut off? Device id and session id are both listed. */
export function v2Revoked(claims: V2CallClaims, revoked: readonly string[]): boolean {
  return revoked.includes(claims.dev) || revoked.includes(claims.jti)
}

/** The pure check: signature under `material.jwk`, then the claims, for `aud`. */
export function verifyV2CallToken(
  token: string,
  material: V2KeyMaterial,
  aud: string,
  now: number
): V2CallIdentity | null {
  if (!v2SignatureHolds(token, material.jwk)) return null
  const claims = v2CallClaimsFor(token, aud, now)
  if (claims === null || v2Revoked(claims, material.revoked)) return null
  return { username: claims.sub, dev: claims.dev, seat: claims.seat ?? null }
}

/**
 * The verifier a door holds: one cached answer, refreshed after an hour, and
 * refetched ONCE on a signature failure OR a revoked hit.
 *
 * Both refetch for the same reason — the cached copy may simply be OLD. A
 * rotated key would refuse every honest caller until the hour was up; a
 * revocation list an hour behind would refuse a device the owner UN-revoked,
 * or (worse in the other direction) a stale list is the only window in which a
 * cut-off device still works, so shortening it costs one request. A token that
 * fails on its CLAIMS does not refetch: the key was fine and the token was not.
 */
export function createV2CallTokenVerifier(options: {
  keys: V2KeySource
  now?: () => number
  ttlMs?: number
  /**
   * Handed the revoked list every time a fetch SUCCEEDS, and never otherwise.
   *
   * The list is fetched for the doors; it is also the only thing that can tell
   * a Mac that a phone it opens for on its own Wi-Fi was cut off at the
   * registry. One fetch, two readers — a second poll of the same route would
   * be a second answer to drift out of step with this one.
   */
  onRevoked?: (revoked: readonly string[]) => void
}): V2CallTokenVerifier {
  const now = options.now ?? ((): number => Date.now())
  const ttl = options.ttlMs ?? V2_KEY_TTL_MS
  let cached: { material: V2KeyMaterial; at: number } | null = null

  /**
   * A reader that throws is its own problem. The door's job is to answer the
   * caller standing in front of it, and a Mac that cannot write its admitted
   * file must not also stop verifying tokens.
   */
  const tell = (revoked: readonly string[]): void => {
    if (!options.onRevoked) return
    try {
      options.onRevoked(revoked)
    } catch (error) {
      console.error('The revoked list reached nobody:', error)
    }
  }

  const material = async (force: boolean): Promise<V2KeyMaterial | null> => {
    if (!force && cached !== null && now() - cached.at < ttl) return cached.material
    try {
      const fetched = await options.keys.fetch()
      cached = fetched === null ? null : { material: fetched, at: now() }
      // ONLY ON A REAL ANSWER. A registry that could not be reached has said
      // nothing, and silence must not reach a consumer that FORGETS things:
      // handing it [] would be handing it "revoke nobody", which is a claim
      // the registry never made.
      if (fetched !== null) tell(fetched.revoked)
      return fetched
    } catch {
      cached = null
      return null
    }
  }

  return {
    verify: async (token, aud) => {
      if (typeof token !== 'string' || token.length === 0) return null
      if (!V2_AUDIENCE.test(aud)) return null
      const first = await material(false)
      const stale =
        first === null ||
        !v2SignatureHolds(token, first.jwk) ||
        // A revoked hit on a CACHED list is the second reason to look again.
        (() => {
          const claims = v2CallClaimsFor(token, aud, now())
          return claims !== null && v2Revoked(claims, first.revoked)
        })()
      const current = stale ? await material(true) : first
      if (current === null) return null
      return verifyV2CallToken(token, current, aud, now())
    },
    grant: async (token) => {
      if (typeof token !== 'string' || token.length === 0 || token.length > 4096) return null
      const first = await material(false)
      // The same two reasons to look again as a call token: an old key, or a
      // cached revoked list that may be behind — whichever kind of pass it is.
      const claims = v2AnyGrantClaimsFor(token, now())
      const stale =
        first === null ||
        !v2SignatureHolds(token, first.jwk) ||
        (claims !== null && [claims.dev, claims.jti, claims.sid].some((id) => first.revoked.includes(id)))
      const current = stale ? await material(true) : first
      return current === null ? null : verifyV2Grant(token, current, now())
    },
    guest: async (token) => {
      if (typeof token !== 'string' || token.length === 0 || token.length > 4096) return null
      const first = await material(false)
      // The same two reasons to look again: an old key, or a cached revoked list that may be behind.
      const claims = v2GuestClaimsFor(token, now())
      const stale = first === null || !v2SignatureHolds(token, first.jwk) || (claims !== null && guestCut(claims, first.revoked))
      const checked = stale ? await material(true) : first
      // The guest door previously refreshed once more for diagnostics. If
      // that refresh succeeds, use its keys to check the *same* pass.
      const current = checked ?? await material(true)
      return current === null ? 'unreachable' : verifyV2GuestPass(token, current, now())
    },
    refresh: async () => (await material(true)) !== null
  }
}
