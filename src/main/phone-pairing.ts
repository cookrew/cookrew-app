// A PHONE, PAIRED WITH THE CODE THIS MAC SHOWED (shared/phone-pair.ts says the ceremony).
//
// The New device dialog mints the account's code for a phone (account-ipc.ts · mintPhoneInvite)
// and arms it here, as the watch's code is armed (watch-pairing.ts · arm). The phone joins the
// account with that code and then claims this Mac through the relay. Nothing the claim gets is a
// way in: the Mac's answer is a fresh key and a nonce, and the connect code leaves only in a box
// sealed to the phone's key, after the owner said on THIS Mac that both screens show the same words
// and the registry kept the phone (account-v2.ts · answerPhone).
//
// Every step is asked by the device the relay named, the same one each time. The relay names it
// and a caller cannot (relay-device.ts), and the keep at the registry is refused for any device but
// the phone that joined with this Mac's code — so the box is made for that phone or for nobody.
//
// One code, one claim, one phone at a time, as for the watch.

import type http from 'node:http'
import { readJson, respondJson } from './mobile-http'
import {
  commitHolds,
  newX25519,
  PHONE_PAIR_NONCE_BYTES,
  PHONE_PAIR_PATHS,
  phonePairWords,
  plainPairCode,
  randomBytesOf,
  readClaimBody,
  sealHandoff,
  fromB64u,
  toB64u,
  type Bytes,
  type ClaimRefusal,
  type PhoneBox,
  type PhoneClaimAnswer,
  type PhoneHandoff,
  type PhoneResult,
  type X25519Pair
} from '../shared/phone-pair'
import { timingSafeEqual } from 'node:crypto'

export const PHONE_CODE_GUESSES = 5
export const PHONE_FAILS_BEFORE_PAUSE = 20
export const PHONE_FAIL_WINDOW_MS = 60 * 1000
export const PHONE_PAUSE_MS = 60 * 1000
/** A claim the owner has not answered in this long is let go: the registry removes a phone nobody kept after five minutes (v2-accounts.ts · PHONE_KEEP_WINDOW_MS). */
export const PHONE_CLAIM_MS = 5 * 60 * 1000
/** Devices whose failures are counted: a bound on a map any caller on the account can grow. */
const COUNTED_MAX = 64
/** A made box, or a refusal, waits this long for the phone to fetch it. */
export const PHONE_RESULT_MS = 2 * 60 * 1000

/** `sealed`: the box is made and held back until the registry has kept the phone; `ready`: it is served. */
type Stage = 'claimed' | 'shown' | 'refused' | 'sealed' | 'ready'

interface Claim {
  readonly deviceId: string
  /** The relay's name for the device, so the owner sees who claimed. */
  readonly name: string | null
  readonly phone: Bytes
  readonly commit: Bytes
  readonly mac: X25519Pair
  readonly nonce: Bytes
  readonly at: number
  readonly stage: Stage
  readonly secret?: Bytes
  readonly words?: readonly string[]
  readonly box?: PhoneBox
  readonly settledAt?: number
}

export interface WaitingPhoneWords {
  readonly deviceId: string
  readonly name: string | null
  readonly words: readonly string[]
}

const same = (a: string, b: string): boolean => {
  const left = Buffer.from(a)
  const right = Buffer.from(b)
  return left.length === right.length && timingSafeEqual(left, right)
}

export class PhonePairing {
  private readonly now: () => number
  private live: { code: string; expiresAt: number; guesses: number } | null = null
  private claim: Claim | null = null
  /**
   * Wrong codes counted per device the relay named, and the pause per device: one device on the account
   * (or a lying relay naming one) can burn a code with wrong guesses, never pause everyone's pairing.
   */
  private fails = new Map<string, { at: readonly number[]; pausedUntil: number }>()

  constructor(options: { readonly now?: () => number } = {}) {
    this.now = options.now ?? Date.now
  }

  /** The code the dialog shows, on offer to one phone until the registry's own end for it. A new one replaces any claim not yet answered. */
  arm(code: string, expiresAt: number): void {
    this.live = { code: plainPairCode(code), expiresAt, guesses: 0 }
    if (this.claim !== null && this.claim.stage !== 'ready') this.claim = null
  }

  /** A code is on offer here: all a phone learns before it claims, so it asks the right machine. */
  armed(): boolean {
    return this.live !== null && this.live.expiresAt > this.now()
  }

  private failed(deviceId: string, reason: ClaimRefusal): { ok: false; reason: ClaimRefusal } {
    const now = this.now()
    const held = this.fails.get(deviceId)
    const at = [...(held?.at ?? []).filter((when) => now - when < PHONE_FAIL_WINDOW_MS), now]
    const paused = at.length >= PHONE_FAILS_BEFORE_PAUSE
    if (!held && this.fails.size >= COUNTED_MAX) this.fails.delete(this.fails.keys().next().value as string)
    this.fails.set(deviceId, { at: paused ? [] : at, pausedUntil: paused ? now + PHONE_PAUSE_MS : (held?.pausedUntil ?? 0) })
    return { ok: false, reason }
  }

  private current(): Claim | null {
    const claim = this.claim
    if (claim === null) return null
    const now = this.now()
    const settled = claim.settledAt !== undefined && now - claim.settledAt > PHONE_RESULT_MS
    if (settled || now - claim.at > PHONE_CLAIM_MS) {
      this.claim = null
      return null
    }
    return claim
  }

  async claimWith(deviceId: string | null, body: unknown, machine: string, name: string | null = null): Promise<PhoneClaimAnswer | { ok: false; reason: ClaimRefusal }> {
    // Only through the relay, which names the device: a phone pairs to the account, and the account is what the relay knows.
    if (deviceId === null) return { ok: false, reason: 'no-device' }
    if (this.now() < (this.fails.get(deviceId)?.pausedUntil ?? 0)) return { ok: false, reason: 'paused' }
    const read = readClaimBody(body)
    // Neither a malformed body nor a claim with no code on offer is a guess: they cost nobody a pause.
    if (read === null) return { ok: false, reason: 'malformed' }
    const live = this.live
    if (live === null) return { ok: false, reason: 'no-code' }
    if (live.expiresAt <= this.now()) {
      this.live = null
      return { ok: false, reason: 'expired' }
    }
    if (!same(plainPairCode(read.code), live.code)) {
      const guesses = live.guesses + 1
      if (guesses >= PHONE_CODE_GUESSES) {
        this.live = null
        return this.failed(deviceId, 'burned')
      }
      this.live = { ...live, guesses }
      return this.failed(deviceId, 'wrong')
    }
    // Single use: whoever claims first holds it, and the words are what tell the owner who that was.
    this.live = null
    const mac = await newX25519()
    const nonce = randomBytesOf(PHONE_PAIR_NONCE_BYTES)
    this.claim = { deviceId, name, phone: read.pub, commit: read.commit, mac, nonce, at: this.now(), stage: 'claimed' }
    return { ok: true, mac: toB64u(mac.pub), nonce: toB64u(nonce), machine }
  }

  /** The phone shows its secret now that it has seen the Mac's key; the words are made, and shown here. */
  async reveal(deviceId: string | null, secret: unknown): Promise<boolean> {
    const claim = this.current()
    const r = fromB64u(secret)
    if (claim === null || deviceId === null || claim.deviceId !== deviceId || claim.stage !== 'claimed' || r === null) return false
    if (!(await commitHolds(claim.commit, claim.phone, r))) {
      // A secret that does not open the commitment is somebody else's: the claim goes, and the phone starts again.
      this.claim = null
      return false
    }
    const words = (await phonePairWords({ phone: claim.phone, mac: claim.mac.pub, nonce: claim.nonce, secret: r })).words
    this.claim = { ...claim, stage: 'shown', secret: r, words }
    return true
  }

  /** The phone waiting for the owner's word, with the words this Mac shows. */
  waiting(): WaitingPhoneWords | null {
    const claim = this.current()
    return claim !== null && claim.stage === 'shown' && claim.words ? { deviceId: claim.deviceId, name: claim.name, words: claim.words } : null
  }

  /** "Not the same", or the keep refused: nothing is served, and the phone is told. */
  refuse(deviceId: string): void {
    const claim = this.current()
    if (claim === null || claim.deviceId !== deviceId || (claim.stage !== 'shown' && claim.stage !== 'sealed')) return
    this.claim = { ...claim, stage: 'refused', box: undefined, settledAt: this.now() }
  }

  /**
   * "Same words": the box is made first and held back. Only once it exists does the caller keep the
   * phone at the registry, and only once that is done is the box served (publish): a phone is never
   * kept with nothing to show for it, and never served a box it was not kept for.
   */
  async seal(deviceId: string, handoff: PhoneHandoff): Promise<boolean> {
    const claim = this.current()
    if (claim === null || claim.deviceId !== deviceId || claim.stage !== 'shown' || claim.secret === undefined) return false
    const box = await sealHandoff(claim.mac.privateKey, { phone: claim.phone, mac: claim.mac.pub, nonce: claim.nonce, secret: claim.secret }, handoff)
    if (box === null) {
      this.claim = { ...claim, stage: 'refused', settledAt: this.now() }
      return false
    }
    this.claim = { ...claim, stage: 'sealed', box }
    return true
  }

  /** The registry kept the phone: its box is served. */
  publish(deviceId: string): boolean {
    const claim = this.current()
    if (claim === null || claim.deviceId !== deviceId || claim.stage !== 'sealed' || !claim.box) return false
    this.claim = { ...claim, stage: 'ready', settledAt: this.now() }
    return true
  }

  /** Seal and serve at once, for tests and for a caller with nothing to do between. */
  async release(deviceId: string, handoff: PhoneHandoff): Promise<boolean> {
    return (await this.seal(deviceId, handoff)) && this.publish(deviceId)
  }

  /** What the phone asking learns: only the device that claimed, and only its own answer. */
  result(deviceId: string | null): PhoneResult | null {
    const claim = this.current()
    if (claim === null || deviceId === null || claim.deviceId !== deviceId) return null
    if (claim.stage === 'refused') return { state: 'refused' }
    if (claim.stage === 'ready' && claim.box) return { state: 'ready', box: claim.box }
    return { state: 'waiting' }
  }

  /** The dialog was closed: the code goes, and a claim nobody answered; a box already served stays for the phone to fetch. */
  clear(): void {
    this.live = null
    if (this.claim !== null && this.claim.stage !== 'ready') this.claim = null
  }
}

/**
 * A module seam, as setWatchHost is: main lends the pairing and this Mac's account device id once
 * accounts exist, and the mobile server asks for them at each request.
 */
let host: { readonly pairing: PhonePairing; readonly machine: () => string | null } | null = null

export function setPhonePairHost(next: { readonly pairing: PhonePairing; readonly machine: () => string | null } | null): void {
  host = next
}

export const phonePairHost = (): { readonly pairing: PhonePairing | null; readonly machine: () => string | null } => ({
  pairing: host?.pairing ?? null,
  machine: () => host?.machine() ?? null
})

export interface PhonePairRequest {
  readonly request: http.IncomingMessage
  readonly response: http.ServerResponse
  readonly method: string
  readonly path: string
  /** Named by the relay (relay-device.ts), never by the caller; null off the relay. */
  readonly deviceId: string | null
  readonly deviceName?: string | null
  readonly pairing: PhonePairing | null
  /** This Mac's account device id; null with no account, when no phone can pair by code. */
  readonly machine: () => string | null
}

/** A code, a key and a commitment, or a secret: far below anything worth streaming. */
const BODY_MAX = 2 * 1024

/** The four phone routes; false for anything else. */
export async function handlePhonePairRoutes(ctx: PhonePairRequest): Promise<boolean> {
  const { method, path, response } = ctx
  if (method !== 'POST' || !(Object.values(PHONE_PAIR_PATHS) as string[]).includes(path)) return false
  const pairing = ctx.pairing
  const machine = ctx.machine()
  // Off the relay nothing here answers: not even whether a code is on offer.
  if (pairing === null || machine === null || ctx.deviceId === null) {
    respondJson(response, 404, { ok: false, reason: 'no-code' })
    return true
  }
  if (path === PHONE_PAIR_PATHS.armed) {
    respondJson(response, 200, { armed: pairing.armed(), machine })
    return true
  }
  let body: Record<string, unknown> = {}
  try {
    body = (await readJson<Record<string, unknown>>(ctx.request, BODY_MAX)) ?? {}
  } catch {
    respondJson(response, 400, { ok: false, reason: 'malformed' })
    return true
  }
  if (path === PHONE_PAIR_PATHS.claim) {
    const answer = await pairing.claimWith(ctx.deviceId, body, machine, ctx.deviceName ?? null)
    respondJson(response, answer.ok ? 200 : answer.reason === 'paused' ? 429 : 403, answer)
    return true
  }
  if (path === PHONE_PAIR_PATHS.reveal) {
    const shown = await pairing.reveal(ctx.deviceId, body.secret)
    respondJson(response, shown ? 200 : 403, shown ? { ok: true } : { ok: false, reason: 'no-claim' })
    return true
  }
  const result = pairing.result(ctx.deviceId)
  respondJson(response, result === null ? 404 : 200, result ?? { ok: false, reason: 'no-claim' })
  return true
}
