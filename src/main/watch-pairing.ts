// THE WATCH'S OWN CREDENTIAL.
//
// An Apple Watch is the device most likely to be left on a bench, and the
// pairing token opens every terminal on this Mac. So a watch never holds it:
// it holds a token of its own that opens only what the wrist needs
// (watch-routes.ts · watchRouteAllowed), and forgetting the watch ends that
// token and nothing else. What it does open is still real: it speaks to the
// agents, and they act. It reaches no shell, no raw keys and no workspace, but
// it is not a read-only token. On a plain-HTTP address (the LAN, like a phone
// there) the watch signs with it and does not send it (watch-signed.ts); what
// is asked and answered still crosses that network in the clear, and a watch
// built before that still sends the token itself.
//
// It is claimed with six digits, because six digits is what a wrist can type.
// That is safe only because the code is short-lived (five minutes), single
// use, burned after five wrong guesses, and every failed claim from anyone
// counts toward a pause: a million-space code cannot be walked at these rates.
//
// A watch away from home has no address to type and no way in but the account.
// So the join code that lets it into the account is also what claims it here:
// the Mac arms the code it had minted (arm), and the watch brings the same eight
// characters down the relay. Same rules, longer life: the registry's ten minutes.
//
// One watch at a time: a new claim replaces the old token.

import { createCipheriv, createHmac, createPublicKey, diffieHellman, generateKeyPairSync, randomBytes, randomInt, timingSafeEqual } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'
import { cookrewHome } from './cookrew-home'

export const WATCH_CODE_TTL_MS = 5 * 60 * 1000
export const WATCH_CODE_GUESSES = 5
/** Failed claims from anyone, inside the window, that pause claiming for everyone. */
export const WATCH_FAILS_BEFORE_PAUSE = 20
export const WATCH_FAIL_WINDOW_MS = 60 * 1000
export const WATCH_PAUSE_MS = 60 * 1000
/** How long a traded-away token is still taken once the new one has been used. */
export const WATCH_PREVIOUS_GRACE_MS = 60 * 1000

export type WatchClaim =
  | { readonly ok: true; readonly token: string }
  | { readonly ok: false; readonly reason: 'no-code' | 'wrong' | 'expired' | 'burned' | 'paused' }

export interface WatchPairingOptions {
  /** Where the token lives; absent, ~/.cookrew/watch-token. */
  readonly file?: string
  readonly now?: () => number
  /** The watch was forgotten: let go of what else is held for it (its seal keys and their marks). */
  readonly forgotten?: () => void
}

interface LiveCode {
  readonly code: string
  readonly expiresAt: number
  readonly guesses: number
}

const same = (a: string, b: string): boolean => {
  const left = Buffer.from(a)
  const right = Buffer.from(b)
  return left.length === right.length && timingSafeEqual(left, right)
}

/**
 * What a Mac says to prove it holds a watch's token, without sending it. A watch
 * that roams remembers a plain-HTTP address that may be somebody else's machine
 * on the next network, so it asks this first and carries its token only to an
 * address that answers right. Byte for byte with the watch (Session.swift).
 */
export const watchProof = (token: string, nonce: string): string =>
  createHmac('sha256', token).update(`cookrew-watch-hello/1 ${nonce}`).digest('base64url')

/**
 * The same, for the address the watch asked at: a proof given for one address is none for another, and the Mac
 * gives it only for an address that is its own now (watch-routes.ts · handleWatchHello). So a machine that has the
 * Mac's old address cannot answer with a proof it got from the Mac. The first form stays for a watch from before.
 */
export const watchProofAt = (token: string, nonce: string, host: string): string =>
  createHmac('sha256', token).update(`cookrew-watch-hello/2 ${nonce} ${host}`).digest('base64url')

/**
 * THE MAC'S ADDRESSES, FOR THE WATCH ALONE. A watch keeps an address it is told, over restarts and networks, so
 * it takes one from nobody but the Mac it was paired with: the list is encrypted and authenticated (AES-256-GCM)
 * under a key made of the pairing's address key and the watch's own nonce. The address key is a secret of its own:
 * it comes with the token, and no request ever carries it, as every one carries the token. So nobody who saw a
 * request can write a list, change one or play an old one back, and whoever asks learns nothing. iv, text and tag
 * in one, as CryptoKit reads them; byte for byte with the watch (Session.swift · openAddresses).
 */
export function sealAddresses(addressKey: string, nonce: string, bases: readonly unknown[], iv: Buffer = randomBytes(12)): string {
  return sealUnder(createHmac('sha256', addressKey).update(`cookrew-watch-addresses/1 ${nonce}`).digest(), bases, iv)
}

function sealUnder(key: Buffer, value: unknown, iv: Buffer = randomBytes(12)): string {
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  const text = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()])
  return Buffer.concat([iv, text, cipher.getAuthTag()]).toString('base64url')
}

/**
 * THE CLAIM'S SECRETS, FOR THE WATCH THAT ASKED. The token and the address key crossed the network in the clear
 * once, at the pairing, and whoever listened then had both. A watch now sends a key made for this one claim, and
 * they come back sealed to it (X25519, AES-256-GCM). Against a listener; somebody who stands between at that very
 * moment can still put a key of their own there, which only comparing words would show. Null: that is no key.
 */
export function claimSealer(watchKey: string): ((secrets: { token: string; addressKey: string | null }) => { ek: string; secrets: string }) | null {
  try {
    const theirs = createPublicKey({ key: { kty: 'OKP', crv: 'X25519', x: watchKey }, format: 'jwk' })
    const ours = generateKeyPairSync('x25519')
    const ek = String(ours.publicKey.export({ format: 'jwk' }).x)
    const shared = diffieHellman({ privateKey: ours.privateKey, publicKey: theirs })
    const key = createHmac('sha256', shared).update(`cookrew-watch-claim/1 ${watchKey} ${ek}`).digest()
    return (secrets) => ({ ek, secrets: sealUnder(key, secrets) })
  } catch {
    return null
  }
}

/**
 * The proof of a Mac that takes signed requests (watch-signed.ts), with its time, which the watch then signs by.
 * A form of its own, so an answer of the older form cannot pass for it: the watch sends no token on such a road,
 * whatever it is told there.
 */
export const watchProofNow = (token: string, nonce: string, host: string, now: number): string =>
  createHmac('sha256', token).update(`cookrew-watch-hello/3 ${nonce} ${host} ${now}`).digest('base64url')

/** A code as a person types it, as a code is kept: one case, no separators. */
const plainCode = (code: string): string => code.replace(/[\s-]/g, '').toUpperCase()

export class WatchPairing {
  private readonly file: string
  private readonly now: () => number
  private readonly forgotten: (() => void) | undefined
  private token: string | null
  /** The account's id for the watch let in by its pass; null for one paired by digits. */
  private deviceId: string | null = null
  /**
   * The token a trade replaced, still taken until the new one is first presented: an answer to the
   * trade that never arrived, or another part of the watch still holding the old one, must not lose
   * the pairing. Kept in memory only: a restart before the new token is used ends it.
   */
  private previous: string | null = null
  /** Set when the new token is first presented: the replaced one is taken for a minute more, for calls already on their way. */
  private previousUntil: number | null = null
  private keyForAddresses: string | null = null
  private live: LiveCode | null = null
  private fails: readonly number[] = []
  private pausedUntil = 0
  private claimed = 0

  constructor(options: WatchPairingOptions = {}) {
    this.file = options.file ?? path.join(cookrewHome(), 'watch-token')
    this.now = options.now ?? Date.now
    this.forgotten = options.forgotten
    this.token = this.read()
  }

  private read(): string | null {
    try {
      if (!existsSync(this.file)) return null
      // The token, on a second line the watch's account device id when its pass let it in, on a third the address key.
      const [token = '', device = '', key = ''] = readFileSync(this.file, 'utf8').split('\n').map((line) => line.trim())
      this.deviceId = device.length > 0 ? device : null
      this.keyForAddresses = key.length >= 16 ? key : null
      return token.length >= 16 ? token : null
    } catch (error) {
      console.error('Reading the watch token failed; the watch must pair again:', error)
      return null
    }
  }

  private write(token: string): void {
    try {
      mkdirSync(path.dirname(this.file), { recursive: true })
      writeFileSync(this.file, `${[token, this.deviceId ?? '', this.keyForAddresses ?? ''].join('\n').trimEnd()}\n`, { encoding: 'utf8', mode: 0o600 })
      chmodSync(this.file, 0o600)
    } catch (error) {
      console.error('Writing the watch token failed (it lasts until this app quits):', error)
    }
  }

  /** What this Mac's lists of addresses are made with (sealAddresses); null for a watch paired before there was one. */
  get addressKey(): string | null {
    return this.token === null ? null : this.keyForAddresses
  }

  get paired(): boolean {
    return this.token !== null
  }

  /** The paired watch's account device id, so the Devices tab lists it once; null on a six-digit LAN claim. */
  get accountDeviceId(): string | null {
    return this.token === null ? null : this.deviceId
  }

  /** Watches that have arrived since this app started: how a sheet tells one arrived from a code going away. */
  get claims(): number {
    return this.claimed
  }

  /** The proof for this nonce, or null with no watch paired. */
  proof(nonce: string): string | null {
    return this.token === null ? null : watchProof(this.token, nonce)
  }

  /** The proof for this nonce at this address, which the caller found to be this Mac's; null with no watch paired. */
  proofAt(nonce: string, host: string): string | null {
    return this.token === null ? null : watchProofAt(this.token, nonce, host)
  }

  /** The same, saying that signed requests are taken here, and the time to sign them by. */
  proofNow(nonce: string, host: string, now: number): string | null {
    return this.token === null ? null : watchProofNow(this.token, nonce, host, now)
  }

  /** The token held now, or the one it replaced while that is still taken, for which `signs` holds. */
  tokenThat(signs: (token: string) => boolean): string | null {
    return [this.token, this.previous].find((held): held is string => held !== null && signs(held) && this.accepts(held)) ?? null
  }

  /** Where this Mac is now, for the paired watch's eyes and this nonce; null with no address key to say it under. */
  addresses(nonce: string, bases: readonly unknown[]): string | null {
    return this.addressKey === null ? null : sealAddresses(this.addressKey, nonce, bases)
  }

  accepts(candidate: string | null | undefined): boolean {
    if (!candidate || this.token === null) return false
    if (same(candidate, this.token)) {
      // The new token arrived from the watch: the old one is done, after a minute for calls already on their way.
      if (this.previous !== null && this.previousUntil === null) this.previousUntil = this.now() + WATCH_PREVIOUS_GRACE_MS
      return true
    }
    if (this.previous === null) return false
    if (this.previousUntil !== null && this.now() > this.previousUntil) {
      this.previous = null
      this.previousUntil = null
      return false
    }
    return same(candidate, this.previous)
  }

  /** A fresh code, which replaces any code still standing. */
  mintCode(): { code: string; expiresAt: number } {
    const code = String(randomInt(0, 1_000_000)).padStart(6, '0')
    const expiresAt = this.now() + WATCH_CODE_TTL_MS
    this.live = { code, expiresAt, guesses: 0 }
    return { code, expiresAt }
  }

  /** A join code this Mac had minted, on offer as a claim until the registry's own end for it. */
  arm(code: string, expiresAt: number): void {
    this.live = { code: plainCode(code), expiresAt, guesses: 0 }
  }

  /** The code on offer: when it ends, never what it is. */
  pending(): { expiresAt: number } | null {
    return this.live && this.live.expiresAt > this.now() ? { expiresAt: this.live.expiresAt } : null
  }

  private failed(reason: 'no-code' | 'wrong' | 'expired' | 'burned'): WatchClaim {
    const now = this.now()
    this.fails = [...this.fails.filter((at) => now - at < WATCH_FAIL_WINDOW_MS), now]
    if (this.fails.length >= WATCH_FAILS_BEFORE_PAUSE) {
      this.pausedUntil = now + WATCH_PAUSE_MS
      this.fails = []
    }
    return { ok: false, reason }
  }

  /** `deviceId`: the watch's account device when the relay named it; null on the six-digit LAN claim. */
  claim(code: unknown, deviceId: string | null = null): WatchClaim {
    const now = this.now()
    if (now < this.pausedUntil) return { ok: false, reason: 'paused' }
    const live = this.live
    if (!live) return this.failed('no-code')
    if (live.expiresAt <= now) {
      this.live = null
      return this.failed('expired')
    }
    if (typeof code !== 'string' || !same(plainCode(code), live.code)) {
      const guesses = live.guesses + 1
      if (guesses >= WATCH_CODE_GUESSES) {
        this.live = null
        return this.failed('burned')
      }
      this.live = { ...live, guesses }
      return this.failed('wrong')
    }
    this.live = null
    return { ok: true, token: this.enter(deviceId) }
  }

  /**
   * The watch's token, with no code: a code claimed, or the account's watch pass
   * checked at the door (account-pair.ts). It replaces the watch before it.
   */
  enter(deviceId: string | null): string {
    const token = randomBytes(24).toString('base64url')
    this.previous = null
    this.previousUntil = null
    this.token = token
    this.deviceId = deviceId
    this.keyForAddresses = randomBytes(24).toString('base64url')
    this.claimed += 1
    this.write(token)
    return token
  }

  /**
   * A new token for the watch holding the current one, asked only inside a sealed session
   * (watch-routes.ts · handleWatchRekey): the token its claim was given crossed the network in
   * the clear, and stops working now. The address key that came with it is replaced too. Null with no watch paired.
   */
  rekey(presented: string | null): string | null {
    if (this.token === null || !presented) return null
    // Asked again with the token it replaced: the same new token, not another (the first answer was lost).
    if (this.previous !== null && same(presented, this.previous) && this.accepts(presented)) return this.token
    if (!same(presented, this.token)) return null
    const token = randomBytes(24).toString('base64url')
    this.previous = this.token
    this.previousUntil = null
    this.token = token
    this.keyForAddresses = randomBytes(24).toString('base64url')
    this.write(token)
    return token
  }

  /**
   * The account revoked these devices: if the watch let in by its pass is one,
   * it stops here too, as a revoked phone's admission does. True when it was.
   */
  revoked(ids: readonly string[]): boolean {
    if (this.deviceId === null || !ids.includes(this.deviceId)) return false
    this.unpair()
    return true
  }

  /**
   * Forget the watch: its token stops working here and now, and what else is held for it goes
   * with it (`forgotten`), whoever asked: this machine's own window, another device, a rotation
   * of the pairing token, the account revoking it.
   */
  unpair(): void {
    this.previous = null
    this.previousUntil = null
    this.token = null
    this.deviceId = null
    this.live = null
    try {
      rmSync(this.file, { force: true })
    } catch (error) {
      console.error('Removing the watch token failed:', error)
    }
    try {
      this.forgotten?.()
    } catch (error) {
      console.error('Forgetting what was held for the watch failed:', error)
    }
  }
}
