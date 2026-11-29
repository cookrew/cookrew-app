import type { ServerResponse } from 'node:http'
import { isSandbox, type V2Device } from './v2-accounts'
import { noContent, refuse, type Signed, type V2Context } from './v2-http'

/**
 * SANDBOX DEVICES — ENTERED BY THE ACCOUNT'S MACHINES, ENTERING NONE.
 *
 * A sandbox is a microVM a trusted machine (its HOST) started and joined to
 * the account with a sandbox's code (v2-join.ts). It is a desktop the owner's
 * machines may open like any other, and it must never be able to open them:
 * whatever runs inside it is code the owner chose to run somewhere it cannot
 * hurt them. So the account treats it as strictly less than the machine that
 * made it, for good (v2-accounts.ts · V2Device.sandbox).
 *
 * WHAT IT IS REFUSED, in one sentence each, so a reader can audit the list:
 * any pass into another machine (v2-device-grant.ts), any join code, trusting
 * or keeping another device, revoking one, the password, rescue codes,
 * factors, provider links, answering a sign-in, deleting the account, a door
 * another machine holds, and acting as the owner at the owner's own teams.
 * What it keeps is what any device keeps for itself: reading the account,
 * filing its own desktop record, renewing its session, leaving.
 *
 * THE HOST IS ANY TRUSTED MACHINE THAT IS NOT ITSELF A SANDBOX. A sandbox it
 * mints is less than it already holds, so minting asks no step-up; and any
 * such machine of the account may tear any of its sandboxes down, because
 * taking a device away only ever narrows what the account opens from.
 */

/** A trusted machine of the account that is not a sandbox: the only device that makes or removes one. */
export const isSandboxHost = (device: V2Device): boolean =>
  device.kind === 'desktop' && device.machine === true && !isSandbox(device)

/**
 * REFUSE A SANDBOX, if this is one: 403 `sandbox_device`. True when refused,
 * so a route reads `if (refusedAsSandbox(…)) return`.
 */
export function refusedAsSandbox(response: ServerResponse, device: V2Device): boolean {
  if (!isSandbox(device)) return false
  refuse(response, 403, 'sandbox_device')
  return true
}

/**
 * DELETE /v2/me/sandboxes/:deviceId — THE HOST TEARS A SANDBOX DOWN.
 *
 * No step-up: the act only takes trust away, from a device that never had
 * much, and the host does it with nobody at the keyboard when a VM stops.
 * Revoked exactly as Devices revokes (sessions end, the id is published so
 * every machine drops its admission), and the roster is told the same way.
 */
export function removeSandbox(ctx: V2Context, signed: Signed, rawId: string): void {
  const { response, v2 } = ctx
  const username = signed.account.username
  if (!isSandboxHost(signed.device)) {
    refuse(response, 403, 'not_sandbox_host')
    return
  }
  if (!v2.limits.sandboxRevokes.take(`sandbox-revoke|${username}`)) {
    refuse(response, 429, 'rate_limited', undefined, { 'retry-after': '3600' })
    return
  }
  const out = v2.accounts.removeSandbox(username, rawId.toLowerCase())
  if (!out.ok) {
    refuse(response, out.reason === 'last_device' ? 409 : 404, out.reason)
    return
  }
  // §06: every device is told when one leaves.
  v2.events.append(username, { kind: 'revoked', device: out.name })
  noContent(response)
}
