import { isIPv4, isIPv6 } from 'node:net'

/**
 * A CIDR BLOCK AS THE RANGE coturn's denied-peer-ip READS: `first-last`, or a
 * single address. Every coturn takes this form, where CIDR itself is newer, so
 * the relay writes ranges and nothing is left to a parser it cannot see.
 *
 * A block whose host bits are set (10.0.0.1/8) is refused rather than rounded:
 * it is almost always a typo for something else.
 */

export interface Cidr {
  readonly family: 4 | 6
  readonly first: bigint
  readonly last: bigint
}

const V4_BITS = 32
const V6_BITS = 128

const v4ToBig = (text: string): bigint => text.split('.').reduce((total, octet) => (total << 8n) | BigInt(Number(octet)), 0n)

/** Eight groups, with `::` and a dotted IPv4 tail expanded. Assumes isIPv6(text). */
const v6Groups = (text: string): number[] => {
  const dotted = /(\d+\.\d+\.\d+\.\d+)$/.exec(text)
  const v4 = dotted === null ? null : v4ToBig(dotted[1])
  const hex = v4 === null ? text : `${text.slice(0, -dotted![1].length)}${(v4 >> 16n).toString(16)}:${(v4 & 0xffffn).toString(16)}`
  const [head, rest] = hex.includes('::') ? hex.split('::') : [hex, null]
  const words = (part: string): number[] => (part === '' ? [] : part.split(':').map((group) => parseInt(group, 16)))
  const left = words(head)
  const right = rest === null ? [] : words(rest)
  return [...left, ...Array.from({ length: 8 - left.length - right.length }, () => 0), ...right]
}

const v6ToBig = (text: string): bigint => v6Groups(text).reduce((total, group) => (total << 16n) | BigInt(group), 0n)

const v4Text = (value: bigint): string => [24n, 16n, 8n, 0n].map((shift) => String((value >> shift) & 0xffn)).join('.')

/** RFC 5952: lower case, the longest run of two or more zero groups as `::`. */
const v6Text = (value: bigint): string => {
  const groups = Array.from({ length: 8 }, (_, index) => Number((value >> BigInt((7 - index) * 16)) & 0xffffn))
  const runs = groups.map((_, start) => {
    let length = 0
    while (start + length < 8 && groups[start + length] === 0) length += 1
    return { start, length }
  })
  const best = runs.reduce((longest, run) => (run.length > longest.length ? run : longest), { start: -1, length: 1 })
  const hex = (part: number[]): string => part.map((group) => group.toString(16)).join(':')
  return best.start < 0 ? hex(groups) : `${hex(groups.slice(0, best.start))}::${hex(groups.slice(best.start + best.length))}`
}

export const ipText = (family: 4 | 6, value: bigint): string => (family === 4 ? v4Text(value) : v6Text(value))

export type CidrRead = { readonly ok: true; readonly cidr: Cidr } | { readonly ok: false; readonly message: string }

/** `10.0.0.0/8`, `fc00::/7`: the block, or why it is not one. */
export function readCidr(text: string): CidrRead {
  const found = /^([^/\s]+)\/(\d{1,3})$/.exec(text)
  if (found === null) return { ok: false, message: `${JSON.stringify(text)} is not a CIDR block such as 172.16.0.0/12` }
  const [, address, prefix] = found
  const family = isIPv4(address) ? 4 : isIPv6(address) && !address.includes('%') ? 6 : null
  if (family === null) return { ok: false, message: `${JSON.stringify(address)} is not an IP address` }
  const bits = family === 4 ? V4_BITS : V6_BITS
  const length = Number(prefix)
  if (length > bits) return { ok: false, message: `/${length} is longer than an IPv${family} address` }
  const value = family === 4 ? v4ToBig(address) : v6ToBig(address)
  const hostBits = BigInt(bits - length)
  const hostMask = (1n << hostBits) - 1n
  if ((value & hostMask) !== 0n) {
    return { ok: false, message: `${text} has host bits set: the block starts at ${ipText(family, value & ~hostMask)}/${length}` }
  }
  return { ok: true, cidr: { family, first: value, last: value | hostMask } }
}

/** The block as coturn reads it: `first-last`, or one address. Throws on a bad block. */
export function cidrRange(text: string): string {
  const read = readCidr(text)
  if (!read.ok) throw new Error(read.message)
  const { family, first, last } = read.cidr
  return first === last ? ipText(family, first) : `${ipText(family, first)}-${ipText(family, last)}`
}
