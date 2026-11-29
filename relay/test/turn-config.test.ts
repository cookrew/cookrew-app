import { describe, expect, it } from 'vitest'
import { generateKeyPairSync } from 'node:crypto'
import { parseConfig, type RelayConfig } from '../src/config'
import { ALWAYS_DENIED, coturnSettings, deniedPeerRanges, renderCoturnConfig, type CoturnSettings } from '../src/turn/config'
import { cidrRange } from '../src/turn/ip-range'

/**
 * THE coturn CONFIG THE RELAY WRITES: every line coturn is started with comes
 * from the relay's own settings, and the peers TURN must never relay to — this
 * box (its private AND its public addresses), its VPC, every private and
 * special range — are written whatever the config says. No setting can take
 * one away, and no value can smuggle a line of its own in. The whole server
 * is held to a bandwidth capacity (bps-capacity) as well as an allocation
 * count, and user-quota is counted per account (turn-coturn.test.ts).
 */

const SECRET = 'a'.repeat(64)

const raw = (turn: Record<string, unknown> = {}): Record<string, unknown> => ({
  node: { name: 'Relay HK 1', id: 'hk-1' },
  publicOrigin: 'https://hk-1.relay.cookrew.dev',
  tls: { cert: '/etc/cookrew-relay/tls/fullchain.pem', key: '/etc/cookrew-relay/tls/privkey.pem' },
  registry: {
    keysUrl: 'https://api.cookrew.dev/v2/relay/keys',
    pinnedKeys: [{ ...(generateKeyPairSync('ed25519').publicKey.export({ format: 'jwk' }) as object), kid: 'k1' }]
  },
  turn: { enabled: true, listenIp: '172.16.0.10', publicIp: '47.82.111.228', ...turn }
})

const configOf = (turn: Record<string, unknown> = {}): RelayConfig => {
  const result = parseConfig(raw(turn), {})
  if (!result.ok) throw new Error(result.errors.join('\n'))
  return result.config
}

const errorsOf = (turn: Record<string, unknown>): string => {
  const result = parseConfig(raw(turn), {})
  return result.ok ? '' : result.errors.join('\n')
}

const settings = (turn: Record<string, unknown> = {}): CoturnSettings => coturnSettings(configOf(turn), '/run/cookrew-relay')

const GOLDEN = `# Written by cookrew-relay at every start of the coturn it supervises. Do not edit: change relay.json.
listening-port=3478
tls-listening-port=5349
listening-ip=172.16.0.10
listening-ip=127.0.0.1
relay-ip=172.16.0.10
external-ip=47.82.111.228/172.16.0.10
min-port=49160
max-port=49999
realm=hk-1.relay.cookrew.dev
use-auth-secret
static-auth-secret=${SECRET}
fingerprint
no-cli
no-tcp-relay
no-multicast-peers
no-tlsv1
no-tlsv1_1
no-software-attribute
no-rfc5780
no-stun-backward-compatibility
stale-nonce=600
log-file=stdout
simple-log
user-quota=16
total-quota=400
max-bps=1500000
bps-capacity=50000000
cert=/etc/cookrew-relay/tls/fullchain.pem
pkey=/etc/cookrew-relay/tls/privkey.pem
pidfile=/run/cookrew-relay/turnserver.pid
userdb=/run/cookrew-relay/turndb
denied-peer-ip=0.0.0.0-0.255.255.255
denied-peer-ip=10.0.0.0-10.255.255.255
denied-peer-ip=100.64.0.0-100.127.255.255
denied-peer-ip=127.0.0.0-127.255.255.255
denied-peer-ip=169.254.0.0-169.254.255.255
denied-peer-ip=172.16.0.0-172.31.255.255
denied-peer-ip=192.168.0.0-192.168.255.255
denied-peer-ip=198.18.0.0-198.19.255.255
denied-peer-ip=240.0.0.0-255.255.255.255
denied-peer-ip=::1
denied-peer-ip=fc00::-fdff:ffff:ffff:ffff:ffff:ffff:ffff:ffff
denied-peer-ip=fe80::-febf:ffff:ffff:ffff:ffff:ffff:ffff:ffff
denied-peer-ip=::ffff:0:0-::ffff:ffff:ffff
denied-peer-ip=47.82.111.228
`

describe('the coturn config', () => {
  it('is exactly this for a box behind a NAT, with every default', () => {
    expect(renderCoturnConfig(settings(), SECRET)).toBe(GOLDEN)
  })

  it('takes realm, relay address, ports and quotas from the settings', () => {
    const text = renderCoturnConfig(
      settings({
        realm: 'turn.example.org',
        relayIp: '172.16.0.11',
        port: 3479,
        tlsPort: 5350,
        minPort: 50000,
        maxPort: 50100,
        userQuota: 4,
        totalQuota: 50,
        maxBps: 250000,
        bpsCapacity: 5000000
      }),
      SECRET
    )
    expect(text).toMatch(/^bps-capacity=5000000$/m)
    expect(text).toMatch(/^realm=turn\.example\.org$/m)
    expect(text).toMatch(/^relay-ip=172\.16\.0\.11$/m)
    expect(text).toMatch(/^external-ip=47\.82\.111\.228\/172\.16\.0\.11$/m)
    expect(text).toMatch(/^listening-port=3479$/m)
    expect(text).toMatch(/^tls-listening-port=5350$/m)
    expect(text).toMatch(/^min-port=50000$/m)
    expect(text).toMatch(/^max-port=50100$/m)
    expect(text).toMatch(/^user-quota=4$/m)
    expect(text).toMatch(/^total-quota=50$/m)
    expect(text).toMatch(/^max-bps=250000$/m)
  })

  it('names the realm after the public origin when none is set', () => {
    expect(settings().realm).toBe('hk-1.relay.cookrew.dev')
  })

  it('listens on loopback once, even when that is the listen address', () => {
    const text = renderCoturnConfig(settings({ listenIp: '127.0.0.1', publicIp: '203.0.113.7' }), SECRET)
    expect(text.match(/^listening-ip=127\.0\.0\.1$/gm)).toHaveLength(1)
  })
})

describe('denied peers', () => {
  it('are every private and special range, always', () => {
    expect(ALWAYS_DENIED).toEqual([
      '0.0.0.0/8',
      '10.0.0.0/8',
      '100.64.0.0/10',
      '127.0.0.0/8',
      '169.254.0.0/16',
      '172.16.0.0/12',
      '192.168.0.0/16',
      '198.18.0.0/15',
      '240.0.0.0/4',
      '::1/128',
      'fc00::/7',
      'fe80::/10',
      '::ffff:0:0/96'
    ])
    expect(deniedPeerRanges(null)).toEqual(ALWAYS_DENIED.map(cidrRange))
  })

  it('add the VPC, and keep every other range when they do', () => {
    const ranges = deniedPeerRanges('47.100.0.0/16')
    expect(ranges.slice(0, ALWAYS_DENIED.length)).toEqual(ALWAYS_DENIED.map(cidrRange))
    expect(ranges.at(-1)).toBe('47.100.0.0-47.100.255.255')
    const text = renderCoturnConfig(settings({ vpcCidr: '47.100.0.0/16' }), SECRET)
    expect(text).toMatch(/^denied-peer-ip=47\.100\.0\.0-47\.100\.255\.255$/m)
    for (const range of ALWAYS_DENIED.map(cidrRange)) expect(text).toContain(`denied-peer-ip=${range}\n`)
  })

  it('include the box’s own public address, so TURN cannot be pointed back at the box', () => {
    const text = renderCoturnConfig(settings(), SECRET)
    expect(text).toMatch(/^denied-peer-ip=47\.82\.111\.228$/m)
  })

  it('include each of the box’s own addresses once, and none a range already covers', () => {
    // No NAT: the box listens, relays and is reached on one public address.
    const flat = renderCoturnConfig(settings({ listenIp: '203.0.113.7', relayIp: '203.0.113.7', publicIp: '203.0.113.7' }), SECRET)
    expect(flat.match(/^denied-peer-ip=203\.0\.113\.7$/gm)).toHaveLength(1)
    // A public relay address beside the public one: both.
    const two = renderCoturnConfig(settings({ relayIp: '198.51.100.20', listenIp: '198.51.100.20' }), SECRET)
    expect(two).toMatch(/^denied-peer-ip=198\.51\.100\.20$/m)
    expect(two).toMatch(/^denied-peer-ip=47\.82\.111\.228$/m)
    // The private listen address is in 172.16/12 already: no line of its own.
    expect(renderCoturnConfig(settings(), SECRET)).not.toMatch(/^denied-peer-ip=172\.16\.0\.10$/m)
    // Inside the VPC: covered by it.
    expect(renderCoturnConfig(settings({ vpcCidr: '47.82.0.0/16' }), SECRET)).not.toMatch(/^denied-peer-ip=47\.82\.111\.228$/m)
  })

  it('write an IPv6 public address the way coturn reads one', () => {
    const text = renderCoturnConfig(settings({ publicIp: '2001:DB8:0:0::7' }), SECRET)
    expect(text).toMatch(/^denied-peer-ip=2001:db8::7$/m)
  })

  it('cannot be removed or allowed past: there is no setting for it', () => {
    expect(errorsOf({ deniedPeers: [] })).toMatch(/turn\.deniedPeers is not a setting/)
    expect(errorsOf({ allowedPeerIp: '10.0.0.5' })).toMatch(/turn\.allowedPeerIp is not a setting/)
    const text = renderCoturnConfig(settings({ vpcCidr: '10.20.0.0/16' }), SECRET)
    expect(text).not.toMatch(/allowed-peer-ip|allow-loopback-peers/)
  })

  it('are written as ranges coturn reads in every version', () => {
    expect(cidrRange('10.0.0.0/8')).toBe('10.0.0.0-10.255.255.255')
    expect(cidrRange('192.0.2.7/32')).toBe('192.0.2.7')
    expect(cidrRange('::1/128')).toBe('::1')
    expect(cidrRange('2001:db8::/32')).toBe('2001:db8::-2001:db8:ffff:ffff:ffff:ffff:ffff:ffff')
    expect(cidrRange('::ffff:0:0/96')).toBe('::ffff:0:0-::ffff:ffff:ffff')
    expect(() => cidrRange('10.0.0.1/8')).toThrow(/host bits/)
    expect(() => cidrRange('10.0.0.0/33')).toThrow()
    expect(() => cidrRange('ten/8')).toThrow()
  })
})

describe('the shared secret', () => {
  it('appears on the static-auth-secret line and nowhere else', () => {
    const secret = 'f00dfeed'.repeat(8)
    const lines = renderCoturnConfig(settings(), secret).split('\n')
    expect(lines.filter((line) => line.includes(secret))).toEqual([`static-auth-secret=${secret}`])
  })

  it('is refused when it is short, or could end the line it is on', () => {
    expect(() => renderCoturnConfig(settings(), 'short')).toThrow(/secret/)
    expect(() => renderCoturnConfig(settings(), `${SECRET}\nallowed-peer-ip=10.0.0.0-10.255.255.255`)).toThrow(/secret/)
    expect(() => renderCoturnConfig(settings(), `${SECRET} x`)).toThrow(/secret/)
  })
})

describe('bad values', () => {
  it('are refused by the config, each named', () => {
    expect(errorsOf({ listenIp: 'eth0' })).toMatch(/turn\.listenIp.*IP address/)
    expect(errorsOf({ publicIp: '0.0.0.0' })).toMatch(/turn\.publicIp.*IP address/)
    expect(errorsOf({ relayIp: '10.0.0.300' })).toMatch(/turn\.relayIp/)
    expect(errorsOf({ vpcCidr: '172.24.5.0/16' })).toMatch(/turn\.vpcCidr.*host bits/)
    expect(errorsOf({ vpcCidr: '172.24.0.0' })).toMatch(/turn\.vpcCidr/)
    expect(errorsOf({ realm: 'hk 1' })).toMatch(/turn\.realm/)
    expect(errorsOf({ realm: 'hk-1\nallowed-peer-ip=10.0.0.1' })).toMatch(/turn\.realm/)
    expect(errorsOf({ port: 5349 })).toMatch(/turn\.port.*turn\.tlsPort/)
    expect(errorsOf({ port: 49500 })).toMatch(/turn\.port.*minPort/)
    expect(errorsOf({ tlsPort: 49160 })).toMatch(/turn\.tlsPort.*minPort/)
    expect(errorsOf({ userQuota: 0 })).toMatch(/turn\.userQuota/)
    expect(errorsOf({ maxBps: 10 })).toMatch(/turn\.maxBps/)
    expect(errorsOf({ ttlSeconds: 10 })).toMatch(/turn\.ttlSeconds/)
    expect(errorsOf({ ttlSeconds: 43_200 * 2 + 1 })).toMatch(/turn\.ttlSeconds/)
    expect(errorsOf({ devicePerMinute: 0 })).toMatch(/turn\.devicePerMinute/)
    expect(errorsOf({ accountPerMinute: 0 })).toMatch(/turn\.accountPerMinute/)
    expect(errorsOf({ bpsCapacity: 10 })).toMatch(/turn\.bpsCapacity/)
  })

  it('refuse a capacity smaller than one allocation’s share: coturn would refuse all but the first', () => {
    expect(errorsOf({ maxBps: 2_000_000, bpsCapacity: 1_000_000 })).toMatch(/turn\.bpsCapacity.*turn\.maxBps/)
    expect(errorsOf({ maxBps: 1_000_000, bpsCapacity: 1_000_000 })).toBe('')
  })

  it('leave nothing to guess when TURN is on: the listen and public addresses are required', () => {
    const errors = errorsOf({ listenIp: null, publicIp: null })
    expect(errors).toMatch(/turn\.listenIp: required when turn\.enabled/)
    expect(errors).toMatch(/turn\.publicIp: required when turn\.enabled/)
  })

  it('are refused by the renderer too, should one reach it some other way', () => {
    const good = settings()
    expect(() => renderCoturnConfig({ ...good, listenIp: '172.16.0.10\nno-auth' }, SECRET)).toThrow(/listenIp/)
    expect(() => renderCoturnConfig({ ...good, realm: 'x\ny' }, SECRET)).toThrow(/realm/)
    expect(() => renderCoturnConfig({ ...good, cert: '/etc/a cert.pem' }, SECRET)).toThrow(/cert/)
    expect(() => renderCoturnConfig({ ...good, runDir: 'relative' }, SECRET)).toThrow(/runDir/)
    expect(() => renderCoturnConfig({ ...good, port: 49170 }, SECRET)).toThrow(/port/)
    expect(() => renderCoturnConfig({ ...good, maxBps: 1.5 }, SECRET)).toThrow(/maxBps/)
    expect(() => renderCoturnConfig({ ...good, bpsCapacity: good.maxBps - 1 }, SECRET)).toThrow(/bpsCapacity/)
  })

  it('without the addresses, there are no settings to write', () => {
    const off = parseConfig({ ...raw(), turn: { enabled: false } }, {})
    if (!off.ok) throw new Error(off.errors.join('\n'))
    expect(() => coturnSettings(off.config, '/run/cookrew-relay')).toThrow(/turn\.listenIp/)
  })
})
