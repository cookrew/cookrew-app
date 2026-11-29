import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { writeAtomically } from './v2-cloud-file'
import { MODEL_KEYS_MAX_ENTRIES } from '../../src/shared/cloud'

/**
 * COOKREW CLOUD — WHICH MODEL PASS EACH DEVICE HOLDS, AND WHICH ARE TAKEN BACK.
 *
 * A model pass (v2-tokens.ts · mintModelPass) is a thirty-day key the official
 * gateway checks offline against /v2/keys. So the registry keeps two things,
 * on disk because both must outlive a restart:
 *
 *   LIVE     one pass per device — the one GET /v2/me/official-models reports.
 *   REVOKED  every jti taken back and not yet expired: a new pass for the same
 *            device, DELETE, the device revoked, the account deleted. Published
 *            beside the account store's ids (v2-http.ts · createV2), and gone
 *            once the pass it names could no longer verify anyway.
 *
 * BOUNDED, by the clock and by a cap. A pass lives a day (MODEL_PASS_TTL_MS)
 * and a revoked jti is kept only until its own exp, so the list holds no more
 * than the passes alive in one day. On top: a device that already holds
 * MODEL_REVOKED_PER_DEVICE_MAX unexpired revoked passes mints no more until
 * some expire, and no pass is minted once live and revoked together reach the
 * store's cap (MODEL_KEYS_MAX_ENTRIES), so the list published at
 * /v2/keys/models never passes it. A revocation is never refused: it turns a
 * live pass into a revoked one, which leaves the total where it was.
 *
 * A TORN FILE STOPS THE PROCESS, as the account file does (v2-accounts.ts ·
 * load): starting empty would bring every revoked pass back to life.
 */

export const MODEL_PASSES_FILE = 'cloud-model-passes.json'
/** Why a device may not be handed a pass now: too many of its own revoked, or the whole store at its cap. */
export type MintRoom = 'ok' | 'device' | 'full'
/** A month of renewals is one; thirty is a device being reinstalled far too often. */
export const MODEL_REVOKED_PER_DEVICE_MAX = 30

/** A device's live pass. `iat` and `exp` are seconds, as on the pass itself. */
export interface LiveModelPass {
  readonly username: string
  readonly deviceId: string
  readonly jti: string
  readonly iat: number
  readonly exp: number
}

interface RevokedModelPass {
  readonly jti: string
  readonly deviceId: string
  readonly exp: number
}

interface Persisted {
  version: 1
  live: LiveModelPass[]
  revoked: RevokedModelPass[]
}

export class ModelPasses {
  private readonly file: string
  private readonly now: () => number
  private held: readonly LiveModelPass[] = []
  private taken: readonly RevokedModelPass[] = []

  private readonly max: number

  constructor(base: string, now: () => number = Date.now, max: number = MODEL_KEYS_MAX_ENTRIES) {
    mkdirSync(base, { recursive: true })
    this.max = max
    this.file = path.join(base, MODEL_PASSES_FILE)
    this.now = now
    if (existsSync(this.file)) this.load()
  }

  private load(): void {
    let parsed: unknown
    try {
      parsed = JSON.parse(readFileSync(this.file, 'utf8'))
    } catch (error) {
      throw new Error(`refusing to start: ${this.file} is not JSON (${error instanceof Error ? error.message : String(error)}). Restore it from a backup.`)
    }
    const held = parsed as Partial<Persisted> | null
    if (typeof held !== 'object' || held === null || !Array.isArray(held.live) || !Array.isArray(held.revoked)) {
      throw new Error(`refusing to start: ${this.file} is not a model pass file. Restore it from a backup.`)
    }
    this.held = held.live
    this.taken = held.revoked
  }

  private save(): void {
    const body: Persisted = { version: 1, live: [...this.held], revoked: [...this.taken] }
    writeAtomically(this.file, JSON.stringify(body))
  }

  private seconds(): number {
    return Math.floor(this.now() / 1000)
  }

  /** This device's live pass, or null when it has none or it ran out. */
  live(deviceId: string): LiveModelPass | null {
    return this.held.find((p) => p.deviceId === deviceId && p.exp > this.seconds()) ?? null
  }

  /** Every live pass of one user's devices. */
  forUser(username: string): LiveModelPass[] {
    const at = this.seconds()
    return this.held.filter((p) => p.username === username && p.exp > at)
  }

  /** May this device be handed one more pass? Asked before minting; every expired entry goes first. */
  room(deviceId: string): MintRoom {
    this.sweep()
    if (this.held.length + this.taken.length >= this.max) return 'full'
    return this.taken.filter((r) => r.deviceId === deviceId).length < MODEL_REVOKED_PER_DEVICE_MAX ? 'ok' : 'device'
  }

  /** The device's new pass: the one before it, if any, is revoked in the same write. */
  record(pass: LiveModelPass): void {
    const before = this.held.filter((p) => p.deviceId === pass.deviceId)
    this.held = [...this.held.filter((p) => p.deviceId !== pass.deviceId), pass]
    this.taken = [...this.taken, ...before.map(revokedOf)]
    this.prune()
    this.save()
  }

  /** Take back every live pass that matches. The number taken. */
  revokeWhere(match: (pass: LiveModelPass) => boolean): number {
    const gone = this.held.filter(match)
    if (gone.length === 0) return 0
    this.held = this.held.filter((p) => !match(p))
    this.taken = [...this.taken, ...gone.map(revokedOf)]
    this.prune()
    this.save()
    return gone.length
  }

  revokeDevice(deviceId: string): boolean {
    return this.revokeWhere((p) => p.deviceId === deviceId) > 0
  }

  /** Every jti taken back that could still verify: for the token layer. */
  revokedIds(): string[] {
    return this.revoked().map((r) => r.jti)
  }

  /** The same, each with its exp in seconds: what /v2/keys/models publishes. */
  revoked(): { jti: string; exp: number }[] {
    const at = this.seconds()
    return this.taken.filter((r) => r.exp > at).map((r) => ({ jti: r.jti, exp: r.exp }))
  }

  /** The clock's pass: expired live and revoked passes go. */
  sweep(): void {
    const before = this.held.length + this.taken.length
    this.prune()
    if (this.held.length + this.taken.length !== before) this.save()
  }

  private prune(): void {
    const at = this.seconds()
    this.held = this.held.filter((p) => p.exp > at)
    this.taken = this.taken.filter((r) => r.exp > at)
  }
}

const revokedOf = (pass: LiveModelPass): RevokedModelPass => ({ jti: pass.jti, deviceId: pass.deviceId, exp: pass.exp })
