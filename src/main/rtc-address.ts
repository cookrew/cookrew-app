/**
 * WHAT KIND OF IPv4 ADDRESS A CANDIDATE NAMES, for the direct link's rules
 * (rtc-peer.ts): a reflexive candidate is offered, and a pair to a phone's
 * address is checked, only for a globally routable address.
 *
 *   public      routable on the internet
 *   private     RFC 1918, and 100.64/10 (carrier NAT, and every tailnet)
 *   loopback    127/8 (the tests' own link)
 *   restricted  never a peer: this network, link-local, IETF and documentation
 *               ranges, benchmarking (198.18/15, a VPN's fake-IP range),
 *               multicast and reserved
 *   invalid     not a dotted quad (IPv6, a name, leading zeros)
 */
export type Ipv4Class = 'public' | 'private' | 'loopback' | 'restricted' | 'invalid'

type Range = readonly [base: string, bits: number]

const PRIVATE: readonly Range[] = [
  ['10.0.0.0', 8],
  ['172.16.0.0', 12],
  ['192.168.0.0', 16],
  ['100.64.0.0', 10]
]
const LOOPBACK: readonly Range[] = [['127.0.0.0', 8]]
const RESTRICTED: readonly Range[] = [
  ['0.0.0.0', 8],
  ['169.254.0.0', 16],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.88.99.0', 24],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4]
]

const OCTET = '(0|[1-9]\\d{0,2})'
const DOTTED = new RegExp(`^${OCTET}\\.${OCTET}\\.${OCTET}\\.${OCTET}$`)

/** The address as a 32-bit unsigned integer, or null. */
const toInt = (ip: string): number | null => {
  const match = DOTTED.exec(ip)
  if (match === null) return null
  const octets = match.slice(1, 5).map(Number)
  if (octets.some((octet) => octet > 255)) return null
  return octets.reduce((sum, octet) => sum * 256 + octet, 0)
}

const within = (value: number, [base, bits]: Range): boolean => {
  const start = toInt(base) ?? 0
  const size = 2 ** (32 - bits)
  return value >= start && value < start + size
}

export function ipv4Class(ip: string): Ipv4Class {
  const value = toInt(ip)
  if (value === null) return 'invalid'
  if (LOOPBACK.some((range) => within(value, range))) return 'loopback'
  if (PRIVATE.some((range) => within(value, range))) return 'private'
  if (RESTRICTED.some((range) => within(value, range))) return 'restricted'
  return 'public'
}

export const isPublicIpv4 = (ip: string): boolean => ipv4Class(ip) === 'public'
