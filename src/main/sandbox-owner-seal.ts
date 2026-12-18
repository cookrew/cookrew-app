import type { AdmittedDeviceStore } from './admitted-devices'

/**
 * A SANDBOX'S OWN COMPUTERS COME IN SEALED, WITH NO PAIRING (owner 2026-12-18).
 *
 * A sandbox is a hosted service: what its owner's computers send it must not cross the
 * relay in the clear, and the owner is never asked to compare words with a machine nobody
 * watches. So on a sandbox, a device-mode sealed session from a computer of the account
 * (seal-device.ts: the relay named it, and the handshake proved its key) reaches every
 * route, and its requests go in under a token of that device's own, admitted here the
 * first time it is needed. No machine-key pairing, and nothing in the clear.
 *
 * The token is kept in memory only, and admitted again once it no longer opens this
 * machine (the owner forgot that device here): a row forgotten that way comes back on
 * the next sealed session, which the account's word already lets in.
 */

export interface SandboxOwnerSealDeps {
  /** This Cookrew runs inside a sandbox (COOKREW_SANDBOX_BOOT). Elsewhere nothing here opens anything. */
  readonly inSandbox: boolean
  /** Is that device, as a sealed peer, let in by what is known now (seal-device.ts · admits)? */
  admits(deviceId: string): boolean
  readonly admitted: Pick<AdmittedDeviceStore, 'admit' | 'accepts'>
  log?(line: string): void
}

export interface SandboxOwnerSeal {
  /** May this sealed peer reach that route as "http" (canvas-seal-terminus.ts · deviceHttp)? */
  http(deviceId: string): boolean
  /** The token its requests go in with (canvas-seal-terminus.ts · deviceCredential); null when it has none. */
  credential(deviceId: string): string | null
}

export function createSandboxOwnerSeal(deps: SandboxOwnerSealDeps): SandboxOwnerSeal {
  const held = new Map<string, string>()
  const http = (deviceId: string): boolean => deps.inSandbox && deps.admits(deviceId)
  return {
    http,
    credential(deviceId) {
      if (!http(deviceId)) return null
      const id = deviceId.toLowerCase()
      const kept = held.get(id)
      if (kept !== undefined && deps.admitted.accepts(kept)) return kept
      try {
        const { token } = deps.admitted.admit({ deviceId: id, via: 'machine' })
        held.set(id, token)
        deps.log?.(`sandbox: ${id.slice(0, 8)} let in sealed, no pairing`)
        return token
      } catch (error) {
        deps.log?.(`sandbox: ${id.slice(0, 8)} could not be let in: ${error instanceof Error ? error.message : 'unknown'}`)
        return null
      }
    }
  }
}
