import { createHash, createPrivateKey, generateKeyPairSync, sign } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'
import { cookrewHome } from './cookrew-home'

/**
 * THE OWNER'S ACCOUNT AT A REGISTRY.
 *
 * Publishing a door and dialling the relay both have to prove who is asking,
 * and the registry already knows exactly one way to be convinced: the WebAuthn
 * ceremony it uses for everything else. This produces that ceremony from a key
 * the app holds, rather than adding a second kind of credential that could
 * disagree with the first.
 *
 * IT IS A KEY ON THIS MACHINE, and that is the honest description. A hardware
 * authenticator proves a person was present; this proves the app was running.
 * For "this laptop is serving that team" the second is the true claim — the
 * door is the machine — and pretending otherwise by demanding a touch would
 * make an unattended door impossible to keep online.
 *
 * ONE ACCOUNT PER REGISTRY, filed by origin. A key that followed the owner
 * between a local registry and cookrew.dev would make a test deployment able
 * to speak for the real one.
 */

export interface RegistryAccount {
  /** The handle this account holds at that registry. */
  handle: string
  /** A ceremony for one challenge, in the shape the registry verifies. */
  assert(challenge: string): RegistryAssertion
  /** Enrolment, for a registry that has not met this key. */
  enrolment(): { credentialId: string; publicKeyJwk: Record<string, unknown> }
}

export interface RegistryAssertion {
  credentialId: string
  clientDataJSON: string
  authenticatorData: string
  signature: string
}

interface Stored {
  handle: string
  privateKeyJwk: Record<string, unknown>
  publicKeyJwk: Record<string, unknown>
}

const B64 = 'base64url' as const

/**
 * Where accounts live. Beside the other secrets the app keeps, and as private.
 *
 * `base` is ~/.cookrew unless a caller names another one — which only tests
 * and the migration's own reader do, so neither has to touch a real home.
 */
function accountFile(origin: string, base?: string): string {
  const host = new URL(origin).host.replace(/[^a-z0-9.-]/gi, '_')
  return path.join(base ?? cookrewHome(), 'registry', `${host}.json`)
}

/**
 * Load or create the account for a registry.
 *
 * `handle` is only used when creating one — an existing account keeps the
 * handle it was enrolled under, because that handle is what the registry has
 * bound its doors to and changing it locally would silently orphan them.
 */
export function registryAccount(origin: string, handle: string, base?: string): RegistryAccount {
  const file = accountFile(origin, base)
  const stored = load(file) ?? create(file, handle)
  const rpId = new URL(origin).hostname
  const exact = new URL(origin).origin

  return {
    handle: stored.handle,
    enrolment: () => ({ credentialId: stored.handle, publicKeyJwk: stored.publicKeyJwk }),
    assert(challenge) {
      const clientDataJSON = Buffer.from(
        JSON.stringify({ type: 'webauthn.get', origin: exact, challenge }),
        'utf8'
      )
      // rpIdHash ‖ flags ‖ counter. The user-present bit is set because the
      // owner started this app and told it to serve; the counter is fixed
      // because this is a key, not a device with a monotonic clock.
      const authenticatorData = Buffer.concat([
        createHash('sha256').update(rpId).digest(),
        Buffer.from([0x01]),
        Buffer.from([0, 0, 0, 1])
      ])
      const signature = sign(
        null,
        Buffer.concat([
          authenticatorData,
          createHash('sha256').update(clientDataJSON).digest()
        ]),
        createPrivateKey({ key: stored.privateKeyJwk as never, format: 'jwk' })
      )
      return {
        credentialId: stored.handle,
        clientDataJSON: clientDataJSON.toString(B64),
        authenticatorData: authenticatorData.toString(B64),
        signature: signature.toString(B64)
      }
    }
  }
}

/**
 * THE ACCOUNT ALREADY ON DISK, or null — and it never creates one.
 *
 * `registryAccount` mints a key when there is none, which is right for
 * serving (a door has to be able to prove itself the first time) and wrong
 * for every question phase 6 asks: "does this Mac hold a handle from before
 * passwords" must not be the act that gives it one.
 */
export function existingRegistryAccount(origin: string, base?: string): RegistryAccount | null {
  const stored = load(accountFile(origin, base))
  return stored === null ? null : registryAccount(origin, stored.handle, base)
}

function load(file: string): Stored | null {
  if (!existsSync(file)) return null
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as Stored
    return typeof parsed.handle === 'string' && parsed.privateKeyJwk ? parsed : null
  } catch {
    // A corrupt account file is not something to repair silently — but it is
    // also not worth refusing to start over. A new key can be enrolled; the
    // doors bound to the old one will simply need re-registering.
    return null
  }
}

function create(file: string, handle: string): Stored {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  const stored: Stored = {
    handle,
    privateKeyJwk: privateKey.export({ format: 'jwk' }) as Record<string, unknown>,
    publicKeyJwk: publicKey.export({ format: 'jwk' }) as Record<string, unknown>
  }
  // 0700 like every other directory this app makes under ~/.cookrew: the
  // file inside is 0600, and a world-readable parent is a listing of which
  // accounts this Mac holds.
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
  writeFileSync(file, JSON.stringify(stored, null, 2), { mode: 0o600 })
  // Set explicitly as well as at creation: an existing file keeps its old mode.
  chmodSync(file, 0o600)
  return stored
}
