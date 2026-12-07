/**
 * THE SIGN-IN JAR BETWEEN THE OWNER'S MACS, end to end (signin-jar.ts holds the
 * crypto, registry/src/v2-signin-jar.ts the store that cannot read it).
 *
 * One sync:
 *   1. read the registry's envelope, its version and the account's Mac keys;
 *   2. make sure this Mac's X25519 key is listed (made once, kept sealed here);
 *   3. open the envelope with the content key wrapped for this Mac. Not wrapped
 *      for it yet: wait, and write nothing, for another Mac of the owner wraps
 *      it on its next sync (a Mac never overwrites what it cannot read);
 *   4. merge: this Mac's unpushed changes win, else the registry's do;
 *   5. push when this Mac has news, when a listed Mac lacks its wrap, or when
 *      there is no envelope yet (a new content key); a stale base (409) reads
 *      again and merges again, at most three times.
 */

import { readFileSync, existsSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import type { SealKeyPair } from '../shared/relay-seal'
import { giveToJar, newJarKey, newMacKeyPair, openJar, sealJar, unwrapJarKey, type JarEnvelope, type JarState } from './signin-jar'
import type { SecretSealer } from './secrets-store'

export interface JarRemote {
  readonly version: number
  readonly envelope: JarEnvelope | null
  readonly macs: Readonly<Record<string, string>>
}

export interface JarApi {
  get(): Promise<JarRemote | null>
  putMac(publicKey: string): Promise<boolean>
  put(base: number, envelope: JarEnvelope): Promise<{ version: number } | { conflict: number } | null>
}

export interface JarKeys {
  readonly pair: SealKeyPair
  /** base64url of the account's content key, once this Mac has it. */
  readonly contentKey: string | null
}

export interface JarKeyStore {
  load(): JarKeys | null
  save(keys: JarKeys): boolean
}

export type SyncReport =
  | { readonly state: 'offline' | 'signed-out' | 'waiting-for-key' | 'cannot-open' | 'same' | 'busy' }
  | { readonly state: 'pulled' | 'pushed'; readonly cookies: number; readonly version: number }

export interface JarSyncDeps {
  readonly api: JarApi
  readonly deviceId: () => string | null
  readonly share: { state(): JarState; adopt(next: JarState): Promise<number> }
  readonly keys: JarKeyStore
  readonly now?: () => number
}

/** This Mac's key pair and content key, sealed with the keychain key beside the jar. */
export function createJarKeyStore(file: string, sealer: SecretSealer): JarKeyStore {
  return {
    load() {
      if (!existsSync(file) || !sealer.available()) return null
      try {
        const parsed = JSON.parse(sealer.open(readFileSync(file))) as JarKeys
        return parsed?.pair?.publicKey && parsed.pair.privateKey ? parsed : null
      } catch {
        return null
      }
    },
    save(keys) {
      if (!sealer.available()) return false
      const tmp = `${file}.${process.pid}.tmp`
      try {
        writeFileSync(tmp, sealer.seal(JSON.stringify(keys)), { mode: 0o600 })
        renameSync(tmp, file)
        return true
      } catch {
        rmSync(tmp, { force: true })
        return false
      }
    }
  }
}

export async function syncJar(deps: JarSyncDeps): Promise<SyncReport> {
  const now = deps.now ?? Date.now
  const deviceId = deps.deviceId()
  if (!deviceId) return { state: 'signed-out' }
  let keys = deps.keys.load()
  if (!keys) {
    keys = { pair: newMacKeyPair(), contentKey: null }
    // No keychain: no key kept, so nothing is sent either (it could never be read back here).
    if (!deps.keys.save(keys)) return { state: 'cannot-open' }
  }
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const remote = await deps.api.get()
    if (!remote) return { state: 'offline' }
    let macs: Record<string, string> = { ...remote.macs }
    if (macs[deviceId] !== keys.pair.publicKey) {
      if (!(await deps.api.putMac(keys.pair.publicKey))) return { state: 'offline' }
      macs = { ...macs, [deviceId]: keys.pair.publicKey }
    }
    const local = deps.share.state()
    let key: Buffer | null = keys.contentKey ? Buffer.from(keys.contentKey, "base64url") : null
    let theirs: JarState['cookies'] = []
    if (remote.envelope) {
      const unwrapped = unwrapJarKey(remote.envelope, deviceId, keys.pair.privateKey)
      if (unwrapped) key = unwrapped
      if (!key) return { state: 'waiting-for-key' }
      const opened = openJar(key, remote.envelope)
      if (!opened) return { state: unwrapped ? 'cannot-open' : 'waiting-for-key' }
      theirs = opened
    }
    key ??= newJarKey()
    if (keys.contentKey !== key.toString('base64url')) {
      keys = { ...keys, contentKey: key.toString('base64url') }
      deps.keys.save(keys)
    }
    const dirty = local.localVersion > local.syncedLocalVersion
    const merged = dirty ? giveToJar(theirs, local.cookies, now()) : giveToJar(local.cookies, theirs, now())
    const unwrappedMac = Object.keys(macs).some((id) => !remote.envelope?.keys[id])
    if (!dirty && !unwrappedMac && remote.envelope) {
      if (remote.version === local.remoteVersion) return { state: 'same' }
      await deps.share.adopt({ ...local, cookies: merged, remoteVersion: remote.version })
      return { state: 'pulled', cookies: merged.length, version: remote.version }
    }
    const pushed = await deps.api.put(remote.version, sealJar(key, merged, macs))
    if (!pushed) return { state: 'offline' }
    if ('conflict' in pushed) continue
    await deps.share.adopt({ cookies: merged, localVersion: local.localVersion, remoteVersion: pushed.version, syncedLocalVersion: local.localVersion })
    return { state: 'pushed', cookies: merged.length, version: pushed.version }
  }
  return { state: 'busy' }
}
