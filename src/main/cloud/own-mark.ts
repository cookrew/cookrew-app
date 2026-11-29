import { parseSandboxMark, type SandboxMark } from '../../shared/zoom-fleet'
import type { RegistryCall } from './registry-call'

/**
 * THIS DEVICE'S OWN SANDBOX MARK, AS THE REGISTRY KEEPS IT (GET /v2/me, its
 * own row): null for a device that is no sandbox. Asked where a sandbox must
 * not be trusted to say what it is: provider host mode refuses on any sandbox
 * (provider-eligible.ts), and a cloud sandbox confirms its hostedBy before it
 * takes official models (sandbox-boot.ts).
 */

export type OwnMark = { readonly ok: true; readonly sandbox: SandboxMark | null } | { readonly ok: false }

export async function ownSandboxMark(registry: RegistryCall, deviceId: string): Promise<OwnMark> {
  const sent = await registry('/v2/me').catch(() => null)
  if (sent === null || !sent.ok || sent.status !== 200) return { ok: false }
  const devices = typeof sent.body === 'object' && sent.body !== null ? (sent.body as { devices?: unknown }).devices : undefined
  if (!Array.isArray(devices)) return { ok: false }
  const row = devices.find((one): one is Record<string, unknown> => typeof one === 'object' && one !== null && (one as { id?: unknown }).id === deviceId)
  if (row === undefined) return { ok: false }
  return { ok: true, sandbox: row.sandbox === undefined ? null : parseSandboxMark(row.sandbox) ?? { by: 'unreadable', at: 0 } }
}
