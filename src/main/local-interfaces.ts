// THE ONE PLACE THIS MAC ASKS THE OS WHERE IT LIVES.
//
// Five addresses, four bridges (2026-09-08). `os.networkInterfaces()` was read
// in two places and both threw the interface NAME away on the first line, which
// is the only thing that distinguishes en0 from bridge103. Everything after
// that — the endpoint list, the reach card, the trusted names, the certificate
// SANs, `cookrew mobile` — was working from a list that could not be filtered
// because the evidence had already been discarded.
//
// So the name and the netmask are carried as far as the rule that needs them
// (shared/interface-kind.ts) and no further; callers get the addresses that
// survived it, in the order a phone should probe them.

import { networkInterfaces } from 'node:os'
import { isTailnetAddress } from './tailscale'
import { publishedAddresses, type LocalInterface } from '../shared/interface-kind'

/**
 * How long one read is reused. Every request asks (the Host gate reads the
 * addresses live), and each ask walked every interface of the Mac: 3% of the
 * main thread's busy time, measured 2026-12-20. A second is far inside the
 * ten the network watch takes to notice a change, so the answer is as live
 * as before for anything that acts on it.
 */
export const INTERFACES_KEPT_MS = 1_000
let kept: { readonly at: number; readonly found: readonly LocalInterface[] } | null = null

/**
 * Every non-internal IPv4 interface, with the name and mask still attached.
 *
 * IPv4 only, as before: the phone reaches this Mac over v4 on a LAN, and the
 * one v6 address that matters — the tailnet's — arrives from Tailscale's own
 * status rather than from here.
 */
export function localInterfaces(now: number = Date.now(), read: () => ReturnType<typeof networkInterfaces> = networkInterfaces): LocalInterface[] {
  if (kept !== null && now >= kept.at && now - kept.at < INTERFACES_KEPT_MS) return [...kept.found]
  const found: LocalInterface[] = []
  for (const [name, list] of Object.entries(read())) {
    for (const net of list ?? []) {
      if (net.family !== 'IPv4' || net.internal) continue
      found.push({ name, address: net.address, netmask: net.netmask })
    }
  }
  kept = { at: now, found }
  return [...found]
}

/**
 * The addresses this Mac may publish: real interfaces only, Ethernet and Wi-Fi
 * first. The escape hatch is read from the live environment on every call, so
 * it takes effect on the next publish rather than only at boot.
 */
export function publishedLocalAddresses(): string[] {
  return publishedAddresses(localInterfaces(), {
    isTailnet: isTailnetAddress,
    env: process.env
  })
}
