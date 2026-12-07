/**
 * THE OWNER'S SIGN-INS, SHARED BY THEIR BROWSER CARDS (owner 12-08, after
 * Kumomado: 「实现cookie的加密传递」).
 *
 * Each card keeps its own cookies (card-cookie-vault.ts). This is the jar above
 * them: one set of the owner's sign-ins that every card of the owner draws on,
 * so a site signed into once (in a handoff on the phone, or by hand) is signed
 * in everywhere, and a new card starts signed in. Kumomado's rules, kept:
 *
 *   - a card only TAKES what it lacks: a jar cookie never replaces one the card
 *     already holds, so nothing a card did itself is lost;
 *   - the jar takes what a card GIVES, newest winning: the card that just
 *     signed in holds the freshest value;
 *   - a sign-out does not travel (a missing cookie is not a deletion). Saying
 *     so is the honest limit; `forget` empties the jar.
 *
 * Never a guest's: cards of a workspace served to someone else neither give
 * nor take (index.ts decides, by isServedWorkspace).
 *
 * AT REST it is sealed with the app's keychain key, like the cards' vaults;
 * no encryption means no file, never plaintext. BETWEEN THE OWNER'S MACS it
 * travels end to end (this file's envelope, signin-jar-sync.ts): the jar is
 * sealed with a random content key (AES-256-GCM), and that key is wrapped once
 * per Mac to the Mac's own X25519 key (relay-seal packBody). The registry holds
 * ciphertext and version numbers, never a key.
 */

import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto'
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { generateSealKeyPair, openBody, packBody, type SealKeyPair } from '../shared/relay-seal'
import { cookieKey, isExpired, vaultCookieFrom, type VaultCookie } from './card-cookie-shape'
import type { SecretSealer } from './secrets-store'

export const JAR_MAX_COOKIES = 5000
const JAR_FORMAT = 1
const WRAP_INFO = 'cookrew signin-jar key v1'
const ENVELOPE_AAD = 'cookrew signin-jar v1'

export interface JarState {
  readonly cookies: readonly VaultCookie[]
  /** Bumped on every change here; a push says which local change it carries. */
  readonly localVersion: number
  /** The registry's version this Mac last merged with; 0 before the first sync. */
  readonly remoteVersion: number
  /** The localVersion the last push carried: below localVersion means this Mac has news to push. */
  readonly syncedLocalVersion: number
}

export const emptyJar = (): JarState => ({ cookies: [], localVersion: 0, remoteVersion: 0, syncedLocalVersion: 0 })

// ---------------- merging ----------------

/** The jar after a card gives its cookies: newest wins per cookie, the expired go, capped. */
export function giveToJar(jar: readonly VaultCookie[], given: readonly unknown[], nowMs: number): VaultCookie[] {
  const byKey = new Map<string, VaultCookie>()
  for (const cookie of jar) if (!isExpired(cookie, nowMs)) byKey.set(cookieKey(cookie), cookie)
  for (const raw of given) {
    const cookie = vaultCookieFrom(raw)
    if (cookie && !isExpired(cookie, nowMs)) byKey.set(cookieKey(cookie), cookie)
  }
  return [...byKey.values()].slice(-JAR_MAX_COOKIES)
}

/** What a card lacks from the jar: never one it holds already, never an expired one. */
export function takeFromJar(have: readonly unknown[], jar: readonly VaultCookie[], nowMs: number): VaultCookie[] {
  const held = new Set<string>()
  for (const raw of have) {
    const cookie = vaultCookieFrom(raw)
    if (cookie) held.add(cookieKey(cookie))
  }
  return jar.filter((cookie) => !isExpired(cookie, nowMs) && !held.has(cookieKey(cookie)))
}

/** Two jars as one (another Mac's and this one's): newest wins means the incoming side wins per cookie. */
export function mergeJars(mine: readonly VaultCookie[], theirs: readonly VaultCookie[], nowMs: number): VaultCookie[] {
  return giveToJar(mine, theirs, nowMs)
}

/** Whether the set of sign-ins differs (a sign-in or out), and whether anything differs: hashes only. */
export function jarFingerprint(cookies: readonly VaultCookie[]): { ids: string; full: string } {
  const ids = cookies.map(cookieKey).sort()
  const full = cookies.map((c) => `${cookieKey(c)}\t${JSON.stringify(c)}`).sort()
  const hash = (rows: string[]): string => createHash('sha256').update(rows.join('\n')).digest('hex')
  return { ids: hash(ids), full: hash(full) }
}

// ---------------- at rest on this Mac ----------------

export interface JarStore {
  load(): JarState
  /** False when it could not be kept sealed: then nothing was written. */
  save(state: JarState): boolean
  forget(): void
}

export function createJarStore(deps: { file: string; sealer: SecretSealer; log?: (line: string) => void }): JarStore {
  const log = deps.log ?? ((line: string): void => console.error(line))
  return {
    load() {
      if (!existsSync(deps.file) || !deps.sealer.available()) return emptyJar()
      try {
        const parsed = JSON.parse(deps.sealer.open(readFileSync(deps.file))) as { format?: unknown; cookies?: unknown; localVersion?: unknown; remoteVersion?: unknown; syncedLocalVersion?: unknown }
        if (parsed.format !== JAR_FORMAT || !Array.isArray(parsed.cookies)) return emptyJar()
        const cookies = parsed.cookies.map(vaultCookieFrom).filter((c): c is VaultCookie => c !== null)
        return {
          cookies,
          localVersion: typeof parsed.localVersion === 'number' ? parsed.localVersion : 0,
          remoteVersion: typeof parsed.remoteVersion === 'number' ? parsed.remoteVersion : 0,
          syncedLocalVersion: typeof parsed.syncedLocalVersion === 'number' ? parsed.syncedLocalVersion : 0
        }
      } catch {
        log('[cookrew] sign-in jar: could not be opened; starting empty')
        return emptyJar()
      }
    },
    save(state) {
      if (!deps.sealer.available()) return false
      const tmp = `${deps.file}.${process.pid}.tmp`
      try {
        writeFileSync(tmp, deps.sealer.seal(JSON.stringify({ format: JAR_FORMAT, ...state })), { mode: 0o600 })
        renameSync(tmp, deps.file)
        return true
      } catch {
        rmSync(tmp, { force: true })
        return false
      }
    },
    forget() {
      rmSync(deps.file, { force: true })
    }
  }
}

// ---------------- between the owner's Macs: the envelope ----------------

/** What the registry keeps: ciphertext, and the content key wrapped to each Mac. */
export interface JarEnvelope {
  readonly v: 1
  /** base64url(iv 12 bytes | ciphertext | tag 16 bytes) of the jar's cookies as JSON. */
  readonly box: string
  /** deviceId → the content key sealed to that Mac's X25519 key (relay-seal packBody). */
  readonly keys: Readonly<Record<string, string>>
}

export const newJarKey = (): Buffer => randomBytes(32)
export const newMacKeyPair = (): SealKeyPair => generateSealKeyPair()

export function sealJar(key: Buffer, cookies: readonly VaultCookie[], wrapsFor: Readonly<Record<string, string>>): JarEnvelope {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  cipher.setAAD(Buffer.from(ENVELOPE_AAD))
  const body = Buffer.concat([cipher.update(JSON.stringify(cookies), 'utf8'), cipher.final()])
  const keys: Record<string, string> = {}
  for (const [deviceId, publicKey] of Object.entries(wrapsFor)) keys[deviceId] = packBody(publicKey, WRAP_INFO, key.toString('base64url'))
  return { v: 1, box: Buffer.concat([iv, body, cipher.getAuthTag()]).toString('base64url'), keys }
}

/** The content key this Mac can unwrap from an envelope; null when it was not wrapped for it. */
export function unwrapJarKey(envelope: JarEnvelope, deviceId: string, privateKey: string): Buffer | null {
  const wrapped = envelope.keys[deviceId]
  if (!wrapped) return null
  const opened = openBody(privateKey, WRAP_INFO, wrapped)
  if (opened === null) return null
  const key = Buffer.from(opened, 'base64url')
  return key.length === 32 ? key : null
}

/** The cookies in an envelope, or null when the key does not open it (tampered, or another key). */
export function openJar(key: Buffer, envelope: JarEnvelope): VaultCookie[] | null {
  try {
    const raw = Buffer.from(envelope.box, 'base64url')
    if (raw.length < 28) return null
    const decipher = createDecipheriv('aes-256-gcm', key, raw.subarray(0, 12))
    decipher.setAAD(Buffer.from(ENVELOPE_AAD))
    decipher.setAuthTag(raw.subarray(raw.length - 16))
    const plain = Buffer.concat([decipher.update(raw.subarray(12, raw.length - 16)), decipher.final()]).toString('utf8')
    const parsed = JSON.parse(plain) as unknown
    return Array.isArray(parsed) ? parsed.map(vaultCookieFrom).filter((c): c is VaultCookie => c !== null) : null
  } catch {
    return null
  }
}
