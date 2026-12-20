import {
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  randomUUID,
  sign,
  verify,
  type KeyObject
} from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { jwkThumbprint } from '../../src/shared/jwk-thumbprint'
import { MODEL_PASS_TTL_MS, type ModelPassClaims } from '../../src/shared/cloud'
import { OPS_PASS_AUDIENCE, OPS_PASS_SCOPE, OPS_PASS_TTL_MS, type OpsPassClaims } from '../../src/shared/ops'

/**
 * IDENTITY v2 — TOKENS.
 *
 * The same key and the same two-part format the registry already mints with
 * (`base64url(claims).base64url(ed25519 signature)`), read from the same file
 * beside the data. One key, so a door that already fetched the registry's
 * public half can verify a v2 token without learning anything new — and a
 * second key would have meant a second thing to rotate and a second way to be
 * wrong about which one signed what.
 *
 * A token is still a signed statement rather than a session row: a restart
 * logs nobody out. What IS remembered — a jti per device — exists only so a
 * revoked device's outstanding tokens can be refused, which is the one thing
 * a stateless token cannot do for itself.
 */

export type V2Scope = 'session' | 'call' | 'canvas' | 'grant' | 'watch-grant' | 'machine-grant' | 'phone-grant' | 'guest'

export interface V2Claims {
  sub: string
  dev: string
  scope: V2Scope
  exp: number
  jti: string
  /** The seat a call token was minted under, when the door is paid. */
  seat?: string
  /**
   * A call token names ONE door and a canvas token ONE desktop; a session
   * token names neither. Two shapes, because the two things being named are
   * different kinds of thing: `@handle/team` and a device id.
   */
  aud?: string
  /**
   * A device grant names the KEY it was issued to (RFC 7638 thumbprint), so a
   * machine can demand a fresh signature from that key and nothing else
   * (v2-device-grant.ts).
   */
  jkt?: string
  /** The sitting a device pass was minted under: its end (sign-out, a password change, "Not me") ends the pass. */
  sid?: string
  /**
   * When the phone a phone pass names was made a trusted phone (v2-accounts.ts ·
   * phonePassAt). A machine that forgot the phone refuses passes no newer than
   * the one it forgot, so a new phone's code is what brings it back.
   */
  since?: number
  /**
   * A SESSION OPENED BY THE CONSOLE'S PAGE (console-scope.ts): short, and good
   * for the console's few routes and nothing else. Absent on every other token.
   */
  via?: 'console'
  /**
   * A GUEST PASS ONLY (scope `guest`, mintGuestPass): the account that owns
   * the sandbox `dev` names, and the guest's OWN device (`gdev`, whose key
   * `jkt` names). `sub` is the guest. Absent on every other token.
   */
  owner?: string
  gdev?: string
}

/**
 * A RELAY PASS (v2-relay-pass.ts): the registry's word to ONE standalone relay
 * about who is at it, verified there offline by relay/src/pass.ts. The same
 * key and two-part format as every token here; its own claim shape, and a
 * scope no V2Scope names, so `verify` below refuses it in every scope it knows
 * and nothing that reads a V2Claims can be handed one by mistake.
 */
export interface V2RelayPassClaims {
  readonly sub: string
  readonly dev: string
  /** The asking device's name, as its owner sees it. */
  readonly dn: string
  readonly scope: 'relay'
  /** `relay:<node id>`: one relay. */
  readonly aud: string
  readonly role: 'line' | 'caller'
  /** The account's machines: the devices that hold a line. */
  readonly mach: readonly string[]
  /** The sitting it was minted under: ending that ends the pass (the published revoked list). */
  readonly sid: string
  readonly iat: number
  readonly exp: number
  readonly jti: string
  /** Which registry key signed it: the RFC 7638 thumbprint of the public half /v2/keys publishes. */
  readonly kid: string
}

const RELAY_AUDIENCE = /^relay:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/

/**
 * A MODEL PASS (Cookrew Cloud, src/shared/cloud.ts · ModelPassClaims): a
 * device's key at the official model gateway. Same key and format again; its
 * own claim shape and a scope no V2Scope names, exactly as a relay pass, so
 * `verify` refuses it in every scope and only `verifyModelPass` reads it.
 * Its iat and exp are whole SECONDS, as the contract says; every other pass
 * here counts milliseconds. Its kid names the key as a relay pass's does.
 */
export const MODEL_PASS_SCOPE = 'models'
export const MODEL_PASS_AUDIENCE = 'cookrew-models'
const MODEL_PASS_KEYS = ['aud', 'dev', 'exp', 'iat', 'jti', 'kid', 'scope', 'sub']

/**
 * What a verifier is asking for. A bare scope is the whole question for a
 * session; a canvas token has to be checked against the desktop it was minted
 * FOR, or one desktop's token opens another.
 */
export interface V2Expected {
  scope: V2Scope
  aud?: string
  /**
   * THE SEAT THIS TOKEN WAS MINTED FOR, when there is one.
   *
   * A door verifies the signature offline and learns the account from `sub`;
   * `seat` is what lets it say WHICH fact admitted this person, so an owner
   * ending a seat and a caller holding a ten-minute token are traceable to
   * each other. Absent for the owner of the door and for a team that charges
   * nothing — neither is admitted by a seat, so neither may claim one.
   */
  seat?: string
}

export interface Minted {
  token: string
  exp: number
  jti: string
}

/** Thirty days: a session follows a person across a month of ordinary use. */
export const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000
/**
 * A CONSOLE SESSION'S TOKEN LIVES FIFTEEN MINUTES. The console is a page on
 * its own origin and keeps its token where a script can read it (no cookie
 * crosses to the API host), so a token that was read is one that stops
 * working soon; the page renews it with its device key, which a script can
 * use but cannot carry off (v2-renew.ts). The sign-in itself lives as long as
 * any other: this is the lifetime of one token, not of the session.
 */
export const CONSOLE_SESSION_TTL_MS = 15 * 60 * 1000
/** Ten minutes: a call token is carried to one door and spent. */
export const CALL_TTL_MS = 10 * 60 * 1000
/** Ten minutes: a canvas token is carried to one desktop and spent, the same way. */
export const CANVAS_TTL_MS = 10 * 60 * 1000
/** Twelve hours: one verification enters every machine of the account for this long (owner, 2026-11-09). */
export const GRANT_TTL_MS = 12 * 60 * 60 * 1000
/** Ten minutes: a guest asks again for each visit, so a removed guest is out within one (v2-guests.ts). */
export const GUEST_PASS_TTL_MS = 10 * 60 * 1000
const THUMBPRINT = /^[A-Za-z0-9_-]{43}$/
const USERNAME = /^[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])?$/

const AUDIENCE = /^@[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])?\/[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/
/** A canvas token's audience is a device id, which is a uuid and nothing else. */
const DEVICE_AUDIENCE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

const audienceFits = (scope: V2Scope, aud: unknown): boolean => {
  if (scope === 'call') return typeof aud === 'string' && AUDIENCE.test(aud)
  if (scope === 'canvas') return typeof aud === 'string' && DEVICE_AUDIENCE.test(aud)
  if (scope === 'grant' || scope === 'guest') return aud === undefined
  return true
}

/** A guest pass names whose sandbox, which one, and which of the guest's keys, or it is not one. */
const guestShaped = (claims: V2Claims): boolean =>
  typeof claims.owner === 'string' &&
  USERNAME.test(claims.owner) &&
  claims.owner !== claims.sub &&
  DEVICE_AUDIENCE.test(claims.dev) &&
  typeof claims.gdev === 'string' &&
  DEVICE_AUDIENCE.test(claims.gdev) &&
  typeof claims.jkt === 'string' &&
  THUMBPRINT.test(claims.jkt) &&
  typeof claims.sid === 'string' &&
  claims.sid !== ''

export interface V2TokensOptions {
  /**
   * Ids whose tokens are refused however well they verify — device ids and
   * session ids alike. Both, because this is the ONLY revocation channel a
   * door verifying offline can see: it has our published list and nothing
   * else. A password change ends other sittings by putting their session ids
   * here, which stops their tokens without detaching the phone they were on.
   */
  revoked?: () => ReadonlySet<string>
  /** Model-pass jtis taken back (v2-cloud-passes.ts): their own list, published at /v2/keys/models and never on /v2/keys. */
  modelRevoked?: () => ReadonlySet<string>
  now?: () => number
}

export class V2Tokens {
  private readonly keyFile: string
  private readonly revoked: () => ReadonlySet<string>
  private readonly modelRevoked: () => ReadonlySet<string>
  private readonly now: () => number
  private keys: { publicKey: KeyObject; privateKey: KeyObject } | null = null

  constructor(base: string, options: V2TokensOptions = {}) {
    mkdirSync(base, { recursive: true })
    // THE SAME FILE identity.ts writes. Same name, same JWK format, so
    // whichever of the two is asked first mints it and the other reads it.
    this.keyFile = path.join(base, 'token-key.jwk')
    this.revoked = options.revoked ?? (() => new Set<string>())
    this.modelRevoked = options.modelRevoked ?? (() => new Set<string>())
    this.now = options.now ?? Date.now
  }

  /** `expAt` caps the token at the sitting's thirtieth day (v2-session-age.ts · tokenExpiry). */
  mintSession(sub: string, dev: string, jti: string = randomUUID(), expAt?: number, via?: 'console'): Minted {
    const exp = Math.min(this.now() + (via === 'console' ? CONSOLE_SESSION_TTL_MS : SESSION_TTL_MS), expAt ?? Infinity)
    return { token: this.mint({ sub, dev, scope: 'session', exp, jti, ...(via === undefined ? {} : { via }) }), exp, jti }
  }

  /**
   * A CALL TOKEN — for the phases that put a person at somebody else's door.
   * Minted here in phase 1 so the audience rule lives with the format rather
   * than being invented again later beside the gate that needs it.
   */
  mintCallToken(sub: string, dev: string, aud: string, seat?: string): Minted {
    if (!AUDIENCE.test(aud)) throw new Error(`"${aud}" is not a door — a call token names @handle/team`)
    const exp = this.now() + CALL_TTL_MS
    const jti = randomUUID()
    return {
      token: this.mint({ sub, dev, scope: 'call', exp, jti, aud, ...(seat === undefined ? {} : { seat }) }),
      exp,
      jti
    }
  }

  /**
   * A CANVAS TOKEN — what a signed-in phone or browser carried to the owner's
   * OWN desktop. It names the desktop it may open (`aud`) and the device
   * asking (`dev`), so the desktop can verify it offline against /v2/keys and
   * still know which of the account's devices is at the door.
   *
   * NOTHING MINTS ONE ANY MORE. Reach v2.1 retired the `?open=&key=&device=`
   * admission and the route behind it, and a phone is now admitted at the Mac
   * by the pairing token it already holds. The minter stays for exactly as
   * long as the MAC's verifier does (src/main/canvas-token.ts): the two are
   * one wire format described in two places, and tests/admission.test.ts is
   * the only thing that can tell whether the descriptions still agree. Both
   * halves go together when the Mac's ceremony does.
   */
  mintCanvasToken(sub: string, dev: string, aud: string): Minted {
    if (!DEVICE_AUDIENCE.test(aud)) throw new Error('a canvas token names one desktop, by its device id')
    const exp = this.now() + CANVAS_TTL_MS
    const jti = randomUUID()
    return { token: this.mint({ sub, dev, scope: 'canvas', exp, jti, aud }), exp, jti }
  }

  /**
   * A DEVICE GRANT — one verification, every machine of the account, twelve
   * hours, for ONE device key (v2-device-grant.ts). Machines verify it offline
   * against /v2/keys and the revoked list, and demand a fresh signature from
   * the key it names.
   */
  /**
   * A WATCH'S PASS: the same shape as a grant, in its own scope. A machine that
   * knows it admits a watch with a watch's token; one older than it reads no
   * pass at all, so a watch's pass can never become a full device token there.
   */
  mintWatchGrant(sub: string, dev: string, jkt: string, sid: string): Minted {
    if (!THUMBPRINT.test(jkt)) throw new Error('a grant names its device key by an RFC 7638 thumbprint')
    const exp = this.now() + GRANT_TTL_MS
    const jti = randomUUID()
    return { token: this.mint({ sub, dev, scope: 'watch-grant', exp, jti, jkt, sid }), exp, jti }
  }

  /** A MACHINE'S PASS into the account's other machines: its own scope, read by nothing older than it. */
  mintMachineGrant(sub: string, dev: string, jkt: string, sid: string): Minted {
    if (!THUMBPRINT.test(jkt)) throw new Error('a grant names its device key by an RFC 7638 thumbprint')
    const exp = this.now() + GRANT_TTL_MS
    const jti = randomUUID()
    return { token: this.mint({ sub, dev, scope: 'machine-grant', exp, jti, jkt, sid }), exp, jti }
  }

  /**
   * A TRUSTED PHONE'S PASS (owner 2026-11-16): the same shape as a grant, in its
   * own scope, naming when the phone was trusted. A machine that knows it admits
   * the phone until it is revoked; one older than it reads no pass at all.
   */
  mintPhoneGrant(sub: string, dev: string, jkt: string, sid: string, since: number): Minted {
    if (!THUMBPRINT.test(jkt)) throw new Error('a grant names its device key by an RFC 7638 thumbprint')
    if (!Number.isFinite(since)) throw new Error('a phone pass names when the phone was trusted')
    const exp = this.now() + GRANT_TTL_MS
    const jti = randomUUID()
    return { token: this.mint({ sub, dev, scope: 'phone-grant', exp, jti, jkt, sid, since }), exp, jti }
  }

  mintGrant(sub: string, dev: string, jkt: string, sid: string): Minted {
    if (!THUMBPRINT.test(jkt)) throw new Error('a grant names its device key by an RFC 7638 thumbprint')
    const exp = this.now() + GRANT_TTL_MS
    const jti = randomUUID()
    return { token: this.mint({ sub, dev, scope: 'grant', exp, jti, jkt, sid }), exp, jti }
  }

  /**
   * A GUEST PASS (S6): guest `sub` may enter ONE sandbox, `dev` of `owner`,
   * for ten minutes, from the guest's own device `gdev` and its key `jkt`,
   * under the guest's sitting `sid`. Its own scope, so no verifier of an
   * owner's pass reads it — every one of them asks for its scope exactly,
   * here and on the machines (src/main/v2-call-token.ts). The sandbox checks
   * it offline against /v2/keys, as a machine checks a device pass, and asks
   * the guest's key to sign its challenge.
   */
  mintGuestPass(sub: string, owner: string, dev: string, gdev: string, jkt: string, sid: string): Minted {
    if (!THUMBPRINT.test(jkt)) throw new Error('a guest pass names the guest’s device key by an RFC 7638 thumbprint')
    const exp = this.now() + GUEST_PASS_TTL_MS
    const jti = randomUUID()
    return { token: this.mint({ sub, dev, scope: 'guest', exp, jti, jkt, sid, owner, gdev }), exp, jti }
  }

  /**
   * A MODEL PASS for device `dev` of user `sub`, for MODEL_PASS_TTL_MS. Which
   * pass is the device's live one, and revoking the one before, is
   * v2-cloud-passes.ts's to keep; this only signs.
   */
  mintModelPass(sub: string, dev: string): { token: string; claims: ModelPassClaims } {
    if (!USERNAME.test(sub) || !DEVICE_AUDIENCE.test(dev)) throw new Error('a model pass names a user and one of its devices')
    const at = this.now()
    const claims: ModelPassClaims = {
      scope: MODEL_PASS_SCOPE,
      aud: MODEL_PASS_AUDIENCE,
      sub,
      dev,
      jti: randomUUID(),
      iat: Math.floor(at / 1000),
      exp: Math.floor((at + MODEL_PASS_TTL_MS) / 1000),
      // The same name a relay pass gives this key: no change to /v2/keys is needed to find it.
      kid: this.relayKeyId()
    }
    return { token: this.mint(claims), claims }
  }

  /**
   * AN OPS PASS (src/shared/ops.ts): what the registry shows the model gateway
   * when its own ops owner opens the panel. Minted only by the panel's page,
   * server-side, for the signed-in operator; two minutes of life, its own
   * scope and audience, no device. No verifier here reads it: a scope no
   * V2Scope names, so `verify` refuses it everywhere.
   */
  mintOpsPass(sub: string): string {
    if (!USERNAME.test(sub)) throw new Error('an ops pass names a username')
    const iat = Math.floor(this.now() / 1000)
    const claims: OpsPassClaims = {
      scope: OPS_PASS_SCOPE,
      aud: OPS_PASS_AUDIENCE,
      sub,
      jti: randomUUID(),
      iat,
      exp: iat + OPS_PASS_TTL_MS / 1000,
      kid: this.relayKeyId()
    }
    return this.mint(claims)
  }

  /**
   * A model pass's claims, or null — as the gateway reads one. Exactly the
   * contract's eight claims and no other, the one scope and audience, this
   * key's kid, whole seconds and at most a day of life, live by the clock, and
   * neither its jti (the model list) nor its device (the account list) taken
   * back. A token of any other kind is null here, however well it is signed.
   */
  verifyModelPass(token: unknown): ModelPassClaims | null {
    const claims = this.signedClaims(token)
    if (claims === null) return null
    if (Object.keys(claims).sort().join(',') !== MODEL_PASS_KEYS.join(',')) return null
    const { scope, aud, sub, dev, jti, iat, exp, kid } = claims
    if (scope !== MODEL_PASS_SCOPE || aud !== MODEL_PASS_AUDIENCE || kid !== this.relayKeyId()) return null
    if (typeof sub !== 'string' || !USERNAME.test(sub) || typeof dev !== 'string' || !DEVICE_AUDIENCE.test(dev)) return null
    if (typeof jti !== 'string' || jti === '' || !Number.isInteger(iat) || !Number.isInteger(exp)) return null
    const [from, until] = [iat as number, exp as number]
    if (until <= from || until - from > MODEL_PASS_TTL_MS / 1000 || until * 1000 < this.now()) return null
    if (this.modelRevoked().has(jti) || this.revoked().has(dev)) return null
    return claims as unknown as ModelPassClaims
  }

  /** The body of a token this key signed, as an object, or null. Nothing in it is checked yet. */
  private signedClaims(token: unknown): Record<string, unknown> | null {
    if (typeof token !== 'string') return null
    try {
      const [body, signature, ...rest] = token.split('.')
      if (!body || !signature || rest.length > 0) return null
      if (!verify(null, Buffer.from(body, 'utf8'), this.pair().publicKey, Buffer.from(signature, 'base64url'))) return null
      const raw: unknown = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'))
      return typeof raw === 'object' && raw !== null && !Array.isArray(raw) ? (raw as Record<string, unknown>) : null
    } catch {
      return null
    }
  }

  /**
   * Claims, or null. Null for malformed, mis-signed, expired, out-of-scope and
   * revoked alike: a caller must not be able to tell those apart and act
   * differently on the difference.
   */
  verify(token: unknown, expect: V2Scope | V2Expected): V2Claims | null {
    if (typeof token !== 'string') return null
    const want: V2Expected = typeof expect === 'string' ? { scope: expect } : expect
    try {
      const [body, signature, ...rest] = token.split('.')
      if (!body || !signature || rest.length > 0) return null
      if (!verify(null, Buffer.from(body, 'utf8'), this.pair().publicKey, Buffer.from(signature, 'base64url'))) {
        return null
      }
      const claims = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as V2Claims
      if (typeof claims.sub !== 'string' || claims.sub === '') return null
      if (typeof claims.dev !== 'string' || claims.dev === '') return null
      if (typeof claims.jti !== 'string' || claims.jti === '') return null
      if (typeof claims.exp !== 'number' || claims.exp < this.now()) return null
      if (claims.scope !== want.scope) return null
      if (!audienceFits(claims.scope, claims.aud)) return null
      if (claims.scope === 'grant' && (typeof claims.jkt !== 'string' || !THUMBPRINT.test(claims.jkt))) return null
      // A token minted for another audience is not this one's, however well
      // it verifies: one desktop's open must never open the next.
      if (want.aud !== undefined && claims.aud !== want.aud) return null
      // A seat claim is an id or it is not there; anything else is a token
      // somebody shaped by hand and a door must not read it as a seat.
      if (claims.seat !== undefined && (typeof claims.seat !== 'string' || claims.seat === '')) return null
      // Only a session says where it was opened, and only one place is ever said.
      if (claims.via !== undefined && (claims.via !== 'console' || claims.scope !== 'session')) return null
      // A guest's fields are a guest pass's alone, and a guest pass has all of them.
      if (claims.scope === 'guest' ? !guestShaped(claims) : claims.owner !== undefined || claims.gdev !== undefined) return null
      const revoked = this.revoked()
      if (revoked.has(claims.dev) || revoked.has(claims.jti)) return null
      // The guest's device and sitting are published like any other: either ending ends the pass.
      if (claims.scope === 'guest' && (revoked.has(claims.gdev ?? '') || revoked.has(claims.sid ?? ''))) return null
      return claims
    } catch {
      return null
    }
  }

  /** The public half, for a door that verifies offline. */
  publicKeyJwk(): Record<string, unknown> {
    return this.pair().publicKey.export({ format: 'jwk' }) as Record<string, unknown>
  }

  /**
   * THE KEY'S NAME IN A RELAY PASS: the RFC 7638 thumbprint of the public half.
   * /v2/keys publishes that half with no `kid`, and a relay knows such a key by
   * its thumbprint (relay/src/keys.ts · kidOf), so this name needs no change
   * to the keys document to be found.
   */
  relayKeyId(): string {
    const id = jwkThumbprint(this.publicKeyJwk())
    if (id === null) throw new Error('the token key cannot be named by a thumbprint')
    return id
  }

  /**
   * SIGN A RELAY PASS whose claims v2-relay-pass.ts built. Checked again here,
   * at the one place that holds the key, so no caller can sign a pass in
   * another scope, for no relay, under another key's name, or already spent.
   */
  mintRelayPass(claims: V2RelayPassClaims): string {
    if (claims.scope !== 'relay') throw new Error('a relay pass is in the relay scope')
    if (!RELAY_AUDIENCE.test(claims.aud)) throw new Error('a relay pass names one relay: relay:<node id>')
    if (claims.kid !== this.relayKeyId()) throw new Error('a relay pass names the key that signs it')
    if (!(Number.isFinite(claims.iat) && Number.isFinite(claims.exp) && claims.exp > claims.iat)) {
      throw new Error('a relay pass ends after it begins')
    }
    return this.mint(claims)
  }

  private mint(claims: V2Claims | V2RelayPassClaims | ModelPassClaims | OpsPassClaims): string {
    const body = Buffer.from(JSON.stringify(claims), 'utf8').toString('base64url')
    const signature = sign(null, Buffer.from(body, 'utf8'), this.pair().privateKey)
    return `${body}.${signature.toString('base64url')}`
  }

  private pair(): { publicKey: KeyObject; privateKey: KeyObject } {
    if (this.keys) return this.keys
    if (existsSync(this.keyFile)) {
      const jwk = JSON.parse(readFileSync(this.keyFile, 'utf8')) as Record<string, unknown>
      const privateKey = createPrivateKey({ key: jwk as never, format: 'jwk' })
      this.keys = { privateKey, publicKey: createPublicKey(privateKey) }
      return this.keys
    }
    const pair = generateKeyPairSync('ed25519')
    writeFileSync(this.keyFile, JSON.stringify(pair.privateKey.export({ format: 'jwk' })), { mode: 0o600 })
    this.keys = pair
    return pair
  }
}
