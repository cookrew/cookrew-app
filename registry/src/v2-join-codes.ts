import { randomInt } from 'node:crypto'
import { RECOVERY_ALPHABET, normaliseRecoveryCode } from './v2-secrets'
import type { HostedMark } from '../../src/shared/cloud'

/**
 * JOINING FROM A DEVICE YOU ALREADY HOLD.
 *
 * A password alone must never attach a device — that is the security model's
 * third line, and it is the whole reason this file exists. Before it, a second
 * Mac could only arrive by typing the password on the NEW machine, which is
 * the one place a phished password is worth the most: whoever has it can walk
 * a machine of their own onto the account.
 *
 * So the authority moves to the side that is already trusted. A signed-in
 * device mints an eight-character code under step-up; the new machine types
 * that code and nothing else. The password is never typed on a machine the
 * account has not met, and a phished password attaches nothing.
 *
 * IN MEMORY, LIKE A PENDING AND UNLIKE A RECOVERY CODE. A recovery code is a
 * fact about an account and lives on disk for months. A join code is a fact
 * about the next ten minutes — somebody is walking to another machine — and a
 * restart ending it is correct: the owner mints another and nothing was lost
 * but a walk. Keeping it on disk would mean a code outliving the moment it was
 * read out, which is the one property it must not have.
 *
 * THE SAME ALPHABET AS A RECOVERY CODE, for the same reason: it is read off
 * one screen and typed on another, so no 0/O and no 1/I/L, and it is compared
 * case-insensitively without its dash because people retype what they see.
 */

/** Ten minutes — a walk to the other machine, not an afternoon. */
export const JOIN_CODE_TTL_MS = 10 * 60 * 1000
/**
 * More codes than a registry has accounts walking between machines at once.
 * A bound on a map a signed-in caller can grow, for the same reason the
 * pendings have one; the per-account limiter is the real ceiling.
 */
const JOIN_CODES_MAX = 1000
/**
 * LIVE SANDBOX CODES PER ACCOUNT. A host makes sandboxes on its own, several
 * at once, so these do not keep the one-live rule; ten is more than a host
 * starting VMs side by side and the oldest goes past it.
 */
export const SANDBOX_CODES_MAX = 10

/**
 * What a code may make, when it is not "any device": a watch (⋯ → Apple Watch),
 * or a trusted phone (⋯ → Phone app, owner 2026-11-16). Each enters every
 * machine of the account on its pairing alone, so each is made only by a code
 * minted for it, and that code makes nothing else.
 *
 * A SANDBOX is the opposite kind of device: a microVM the host machine started,
 * which the account's machines may enter and which enters none of them
 * (v2-accounts.ts · V2Device.sandbox). Its code is minted by that host, with
 * no person at either end, and joins a desktop marked a sandbox for good.
 */
export type JoinPurpose = 'watch' | 'phone' | 'sandbox'

export const isJoinPurpose = (value: unknown): value is JoinPurpose => value === 'watch' || value === 'phone' || value === 'sandbox'

export interface JoinCode {
  /** The code as it is shown: two blocks of four, dashed. */
  code: string
  username: string
  at: number
  expiresAt: number
  /** Minted for a watch, a trusted phone or a sandbox: the only code each joins with, and it joins nothing else. */
  purpose?: JoinPurpose
  /**
   * The device that minted it: for a phone's code, the Mac that is asked to
   * keep the phone (v2-accounts.ts · keepPhone); for a sandbox's, the host
   * that vouched for it.
   */
  by?: string
  /**
   * A HOSTED sandbox's code (Cookrew Cloud): minted by a provider's machine
   * (`by`, a device of another account) for order `orderId`, joining the
   * ordering user's account (`username`). Redeemed only while that order is
   * starting (v2-join.ts).
   */
  hostedBy?: HostedMark
}

const isSandboxCode = (held: JoinCode): boolean => held.purpose === 'sandbox'

/**
 * The live codes, keyed by their normalised form.
 *
 * ONE LIVE PER ACCOUNT. Minting replaces rather than adds, so an owner who
 * pressed ADD A MAC twice has one code and not two — the second screen is the
 * only one that works, which is the one they are looking at. Two live codes
 * would also be two chances for a shoulder-surfed screen to still be good.
 *
 * SANDBOX CODES ARE A SECOND LANE. Nobody reads them off a screen — the host
 * hands each to the VM it started — so a host starting three VMs holds three,
 * up to SANDBOX_CODES_MAX. Neither lane retires the other: a host making a
 * sandbox must not kill the code the owner is walking to another Mac with.
 */
export class JoinCodes {
  private readonly now: () => number
  private readonly ttlMs: number
  private codes = new Map<string, JoinCode>()

  constructor(now: () => number = Date.now, ttlMs = JOIN_CODE_TTL_MS) {
    this.now = now
    this.ttlMs = ttlMs
  }

  /** Mint one for this account, retiring whatever it had in the same lane (see the class). */
  mint(username: string, purpose?: JoinPurpose, by?: string, hostedBy?: HostedMark): JoinCode {
    if (hostedBy !== undefined && (purpose !== 'sandbox' || by === undefined)) throw new Error('a hosted code is a sandbox’s, minted by its provider’s machine')
    const at = this.now()
    this.sweep(at)
    const sandbox = purpose === 'sandbox'
    const lane = [...this.codes.entries()].filter(([, held]) => held.username === username && isSandboxCode(held) === sandbox)
    // The plain lane keeps none of its old codes; the sandbox lane keeps the newest it has room for.
    const retired = sandbox ? [...lane].sort((a, b) => a[1].at - b[1].at).slice(0, Math.max(0, lane.length - (SANDBOX_CODES_MAX - 1))) : lane
    for (const [key] of retired) this.codes.delete(key)
    if (this.codes.size >= JOIN_CODES_MAX) {
      const oldest = [...this.codes.entries()].sort((a, b) => a[1].at - b[1].at)[0]
      if (oldest) this.codes.delete(oldest[0])
    }
    const block = (): string =>
      Array.from({ length: 4 }, () => RECOVERY_ALPHABET[randomInt(RECOVERY_ALPHABET.length)]).join('')
    const code = `${block()}-${block()}`
    const minted: JoinCode = {
      code,
      username,
      at,
      expiresAt: at + this.ttlMs,
      ...(purpose ? { purpose } : {}),
      ...(by ? { by } : {}),
      ...(hostedBy ? { hostedBy: { account: hostedBy.account, orderId: hostedBy.orderId } } : {})
    }
    this.codes.set(normaliseRecoveryCode(code), minted)
    return minted
  }

  /**
   * Spend one: the account it belongs to, or null.
   *
   * THE CODE IS DEAD WHATEVER HAPPENS NEXT. It is removed here, before the
   * caller has looked at the device on the request, so a code that was read
   * out cannot be tried again with a better-formed body. That is the same
   * order `useRecoveryCode` is spent in, and for the same reason.
   */
  redeem(code: unknown): string | null {
    return this.spend(code)?.username ?? null
  }

  /** Spend one, as redeem does: the code whole, its purpose with it. */
  spend(code: unknown): JoinCode | null {
    if (typeof code !== 'string') return null
    const at = this.now()
    this.sweep(at)
    const key = normaliseRecoveryCode(code)
    if (key === '') return null
    const held = this.codes.get(key)
    if (held === undefined) return null
    this.codes.delete(key)
    return held
  }

  /** "Not me": whatever this account had in flight is dead. */
  voidFor(username: string): void {
    for (const [key, held] of this.codes) {
      if (held.username === username) this.codes.delete(key)
    }
  }

  /** The live code for this account, or null — for a sheet that reopened. Never a sandbox's: no sheet shows one. */
  liveFor(username: string): JoinCode | null {
    this.sweep(this.now())
    return [...this.codes.values()].find((held) => held.username === username && !isSandboxCode(held)) ?? null
  }

  private sweep(at: number): void {
    for (const [key, held] of this.codes) {
      if (at >= held.expiresAt) this.codes.delete(key)
    }
  }
}


/**
 * A LEAF MODULE, imported by the assembly in v2-http and by the routes in
 * v2-join. It knows nothing about HTTP, which is what keeps the store out of
 * the import cycle those two would otherwise form.
 */
