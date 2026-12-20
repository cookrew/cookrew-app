import { describe, expect, it } from 'vitest'
import { INTERFACES_KEPT_MS, localInterfaces } from '../src/main/local-interfaces'

const nic = (address: string) => [{ address, netmask: '255.255.255.0', family: 'IPv4' as const, mac: '', internal: false, cidr: null }]

describe('localInterfaces', () => {
  it('asks the OS once within a second, and again after it', () => {
    let reads = 0
    let address = '192.168.1.5'
    const read = () => {
      reads++
      return { en0: nic(address) }
    }
    const at = 2_000_000_000_000
    expect(localInterfaces(at, read)).toEqual([{ name: 'en0', address: '192.168.1.5', netmask: '255.255.255.0' }])
    address = '10.0.0.7' // the Wi-Fi changed
    const again = localInterfaces(at + INTERFACES_KEPT_MS - 1, read)
    expect(again[0].address).toBe('192.168.1.5')
    expect(reads).toBe(1)
    again.pop() // a caller's own list: the kept one is not its to change
    expect(localInterfaces(at + INTERFACES_KEPT_MS - 1, read)).toHaveLength(1)
    expect(localInterfaces(at + INTERFACES_KEPT_MS, read)[0].address).toBe('10.0.0.7')
    expect(reads).toBe(2)
  })

  it('reads again when the clock went back', () => {
    let reads = 0
    const read = () => {
      reads++
      return { en0: nic('192.168.1.5') }
    }
    localInterfaces(3_000_000_000_000, read)
    localInterfaces(2_999_999_000_000, read)
    expect(reads).toBe(2)
  })
})
