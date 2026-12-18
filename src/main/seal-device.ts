import { deviceIdFor, signWithDevice, verifyWithDevice, type AccountFile } from './account-v2'
import type { SealDeviceDeps, SealOuter } from './canvas-seal-terminus'
import { createPublicKey, verify } from 'node:crypto'
import type { ConsoleKey, DeviceSigner, DeviceVerifier } from '../shared/seal2/handshake'
import { isConsoleKey, isDeviceKey } from '../shared/seal2/handshake'
import type { SealPinStore } from './seal-pins'
import type { SealWatchKeys } from './seal-watch-keys'

/**
 * THIS DESKTOP'S SIDE OF SEAL2 DEVICE MODE: its account device key as the
 * signer, and who may dial in.
 *
 * WHO MAY DIAL IN: a device id cookrew.dev lists as one of this account's
 * desktops (asked at most once a minute, and once more for an id it has not
 * seen), and, with the pin policy at "pinned", only one the owner pinned. An
 * id the listing cannot be asked about is refused: unknown fails closed. And a
 * watch whose key the owner confirmed here by its words (seal-watch-keys.ts),
 * with that key and no other.
 */

const LISTING_MS = 60_000

export interface SealDeviceInput {
  account(): AccountFile | null
  /** The account's desktops' device ids; null when cookrew.dev could not be asked. */
  desktops(): Promise<readonly string[] | null>
  readonly pins: SealPinStore
  /** Watches whose words the owner confirmed here (seal-watch-keys.ts). */
  readonly watchKeys?: Pick<SealWatchKeys, 'keyOf'>
  /**
   * A SANDBOX TAKES THE RELAY'S WORD (owner 2026-12-18: no pairing, sealed straight away). A Cookrew Cloud
   * sandbox's session is shown the account as if it were the only device (registry hosted-scope.ts), so the
   * listing can never name the owner's desktops. The relay carries `~seal/…` only for the account's own
   * devices (never a guest's, never another sandbox's) and names the caller from the session it verified:
   * a hello whose proven id is the one the relay named is the account's.
   */
  readonly relayVouches?: boolean
  now?(): number
}

export interface SealDevice {
  readonly device: SealDeviceDeps
  self(): DeviceSigner | null
  /** Is this id one of the account's desktops? Null when the listing could not be asked. */
  listed(deviceId: string): Promise<boolean | null>
}

/** A console's P-256 signature: SHA-256, r‖s (WebCrypto's form, and the phone app's). */
function verifyConsoleKey(jwk: ConsoleKey, message: string, sig: string): boolean {
  try {
    const key = createPublicKey({ key: { kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y }, format: 'jwk' })
    return verify('sha256', Buffer.from(message, 'utf8'), { key, dsaEncoding: 'ieee-p1363' }, Buffer.from(sig, 'base64url'))
  } catch {
    return false
  }
}

export const verifyDevice: DeviceVerifier = async (jwk, message, sig) =>
  isConsoleKey(jwk) ? verifyConsoleKey(jwk, message, sig) : verifyWithDevice(jwk as unknown as Record<string, unknown>, message, sig)

export function createSealDevice(input: SealDeviceInput): SealDevice {
  const now = input.now ?? Date.now
  let listed: { readonly ids: ReadonlySet<string>; readonly at: number } | null = null

  const self = (): DeviceSigner | null => {
    const account = input.account()
    const { kty, crv, x } = account?.publicKeyJwk ?? {}
    const jwk = { kty, crv, x }
    // Only an Ed25519 account key, and only the one this desktop's id was made from.
    if (account === null || !isDeviceKey(jwk) || deviceIdFor({ ...jwk }) !== account.deviceId) return null
    return { deviceId: account.deviceId, jwk, sign: async (message) => signWithDevice(account, message) }
  }

  const ask = async (): Promise<ReadonlySet<string> | null> => {
    const ids = await input.desktops().catch(() => null)
    if (ids === null) return null
    listed = { ids: new Set(ids.map((id) => id.toLowerCase())), at: now() }
    return listed.ids
  }

  /** Ids the relay named for a hello their own key proved, this launch (relayVouches). */
  const vouched = new Set<string>()
  const relayNamed = (deviceId: string, outer?: SealOuter): boolean => {
    const id = deviceId.toLowerCase()
    if (input.relayVouches !== true || outer?.line !== true || outer.device?.toLowerCase() !== id) return false
    vouched.add(id)
    return true
  }

  const isListed = async (deviceId: string): Promise<boolean> => {
    const id = deviceId.toLowerCase()
    const fresh = listed !== null && now() - listed.at < LISTING_MS ? listed.ids : null
    if (fresh?.has(id)) return true
    return (await ask())?.has(id) ?? false
  }

  return {
    self,
    listed: async (deviceId) => {
      const ids = await ask()
      return ids === null ? null : ids.has(deviceId.toLowerCase())
    },
    device: {
      self,
      verify: verifyDevice,
      // A watch the owner confirmed by its words is the owner's own pin; any other device is the account listing's, and
      // the pins', asked again after the listing: a NOT THE SAME while cookrew.dev was being asked (a relay can stall it) counts.
      trusted: async (deviceId, outer) =>
        self() !== null &&
        (input.watchKeys?.keyOf(deviceId) != null ||
          (input.pins.allows(deviceId) && (relayNamed(deviceId, outer) || (await isListed(deviceId))) && input.pins.allows(deviceId))),
      // What `trusted` said, by what is known now, asking nobody: a watch forgotten, or a desktop blocked (or gone from
      // the last listing), since its hello is not let in.
      admits: (deviceId) =>
        self() !== null &&
        (input.watchKeys?.keyOf(deviceId) != null ||
          (input.pins.allows(deviceId) && (vouched.has(deviceId.toLowerCase()) || (listed !== null && listed.ids.has(deviceId.toLowerCase()))))),
      keyOf: async (deviceId) => input.watchKeys?.keyOf(deviceId) ?? null
    }
  }
}
