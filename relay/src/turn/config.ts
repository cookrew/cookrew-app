import { isIP } from 'node:net'
import path from 'node:path'
import type { RelayConfig } from '../config'
import { cidrRange, ipText, readCidr, type Cidr } from './ip-range'

/**
 * THE CONFIG coturn IS STARTED WITH, made from the relay's settings and
 * nothing else. coturn reads no file of its own (`-c` names this one), so
 * what a TURN client can reach is decided here:
 *
 *   it listens on the box's private address and on loopback (where the
 *   supervisor's STUN probe asks), relays from the private address, and
 *   tells clients the public one (`external-ip=<public>/<private>`);
 *
 *   it relays only UDP, to public unicast peers: every private, loopback,
 *   link-local, CGNAT, benchmarking and reserved range is denied, the box's
 *   own VPC on top, and the box's OWN addresses — its public one above all,
 *   which no private range covers — so TURN cannot be turned back on the box
 *   and whatever else listens on it. Nothing in relay.json can take one of
 *   those away — there is no setting for it, and no value can start a line
 *   of its own.
 *
 *   it is held to a quota per account (user-quota: coturn counts it under the
 *   account tag, credentials.ts), a number of allocations for the whole server
 *   (total-quota), and a bandwidth for the whole server (bps-capacity), from
 *   which each allocation reserves max-bps — so the box is never promised
 *   more than bps-capacity / max-bps allocations' worth at once.
 *
 * The shared secret is on one line of the text this answers; the supervisor
 * writes it 0600 and never logs it.
 */

/** Never a peer, whatever the config says. */
export const ALWAYS_DENIED: readonly string[] = [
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
]

export const COTURN_CONFIG_NAME = 'turnserver.conf'
const STALE_NONCE_S = 600

/** Everything the config is made of, every default already resolved. */
export interface CoturnSettings {
  readonly listenIp: string
  readonly relayIp: string
  readonly publicIp: string
  readonly vpcCidr: string | null
  readonly port: number
  readonly tlsPort: number
  readonly minPort: number
  readonly maxPort: number
  readonly realm: string
  readonly userQuota: number
  readonly totalQuota: number
  readonly maxBps: number
  readonly bpsCapacity: number
  readonly cert: string
  readonly key: string
  /** Where coturn's pid file and its (unused) user db go: the service's runtime directory. */
  readonly runDir: string
}

/** The settings for this relay; throws when TURN lacks the addresses it needs. */
export function coturnSettings(config: RelayConfig, runDir: string): CoturnSettings {
  const { turn } = config
  if (turn.listenIp === null) throw new Error('turn.listenIp is not set: coturn needs the box’s private address')
  if (turn.publicIp === null) throw new Error('turn.publicIp is not set: coturn needs the box’s public address')
  return {
    listenIp: turn.listenIp,
    relayIp: turn.relayIp ?? turn.listenIp,
    publicIp: turn.publicIp,
    vpcCidr: turn.vpcCidr,
    port: turn.port,
    tlsPort: turn.tlsPort,
    minPort: turn.minPort,
    maxPort: turn.maxPort,
    realm: turn.realm ?? new URL(config.publicOrigin).hostname,
    userQuota: turn.userQuota,
    totalQuota: turn.totalQuota,
    maxBps: turn.maxBps,
    bpsCapacity: turn.bpsCapacity,
    cert: config.tls.cert,
    key: config.tls.key,
    runDir
  }
}

/** Every denied range, in order: the fixed ones, then the VPC. */
export const deniedPeerRanges = (vpcCidr: string | null): readonly string[] => [
  ...ALWAYS_DENIED.map(cidrRange),
  ...(vpcCidr === null ? [] : [cidrRange(vpcCidr)])
]

/** One address as a block of one: its family and its value. Throws on something that is not an address. */
const hostBlock = (ip: string): Cidr => {
  const read = readCidr(`${ip}/${isIP(ip) === 6 ? 128 : 32}`)
  if (!read.ok) throw new Error(read.message)
  return read.cidr
}

const covers = (block: Cidr, address: Cidr): boolean => block.family === address.family && block.first <= address.first && address.last <= block.last

/**
 * The box's own addresses no denied range already covers, each once, as
 * coturn reads a single address: the public one, and the relay and listen
 * addresses when they are public too (a box with no NAT).
 */
export function ownDeniedPeers(settings: Pick<CoturnSettings, 'listenIp' | 'relayIp' | 'publicIp' | 'vpcCidr'>): readonly string[] {
  const denied = [...ALWAYS_DENIED, ...(settings.vpcCidr === null ? [] : [settings.vpcCidr])].map((text) => {
    const read = readCidr(text)
    if (!read.ok) throw new Error(read.message)
    return read.cidr
  })
  const own = [settings.publicIp, settings.relayIp, settings.listenIp].map(hostBlock)
  const uncovered = own.filter((address) => !denied.some((block) => covers(block, address)))
  return [...new Set(uncovered.map((address) => ipText(address.family, address.first)))]
}

const SECRET = /^[A-Za-z0-9+/=_-]{32,256}$/
const REALM = /^[A-Za-z0-9](?:[A-Za-z0-9.-]{0,251}[A-Za-z0-9])?$/
const FILE = /^\/[^\s\u0000-\u001f\u007f"']+$/

/** The settings, checked again here: a value that reaches coturn's config must not be able to add a line. */
function refusals(settings: CoturnSettings, secret: string): string[] {
  const ip = (key: 'listenIp' | 'relayIp' | 'publicIp'): string[] =>
    isIP(settings[key]) === 0 ? [`${key} must be an IP address, not ${JSON.stringify(settings[key])}`] : []
  const whole = (key: 'port' | 'tlsPort' | 'minPort' | 'maxPort' | 'userQuota' | 'totalQuota' | 'maxBps' | 'bpsCapacity', min: number, max: number): string[] =>
    Number.isInteger(settings[key]) && settings[key] >= min && settings[key] <= max ? [] : [`${key} must be a whole number ${min}-${max}`]
  const file = (key: 'cert' | 'key' | 'runDir'): string[] =>
    FILE.test(settings[key]) && path.isAbsolute(settings[key]) ? [] : [`${key} must be an absolute path without spaces or quotes`]
  const inRange = (port: number): boolean => port >= settings.minPort && port <= settings.maxPort
  return [
    ...(SECRET.test(secret) ? [] : ['the shared secret must be 32-256 letters, digits or + / = _ -']),
    ...(REALM.test(settings.realm) ? [] : [`realm ${JSON.stringify(settings.realm)} must be letters, digits, dots and dashes`]),
    ...ip('listenIp'),
    ...ip('relayIp'),
    ...ip('publicIp'),
    ...whole('port', 1, 65_535),
    ...whole('tlsPort', 1, 65_535),
    ...whole('minPort', 1_024, 65_535),
    ...whole('maxPort', 1_024, 65_535),
    ...whole('userQuota', 1, 1_000),
    ...whole('totalQuota', 1, 100_000),
    ...whole('maxBps', 16_000, 125_000_000),
    ...whole('bpsCapacity', 16_000, 1_250_000_000),
    ...(settings.bpsCapacity < settings.maxBps ? ['bpsCapacity must be at least maxBps: each allocation reserves maxBps of it'] : []),
    ...(settings.minPort > settings.maxPort ? ['minPort must not be above maxPort'] : []),
    ...(inRange(settings.port) || inRange(settings.tlsPort) || settings.port === settings.tlsPort
      ? ['port and tlsPort must differ, and both be outside minPort-maxPort']
      : []),
    ...file('cert'),
    ...file('key'),
    ...file('runDir')
  ]
}

/** coturn's config, one setting a line. Throws, naming each, on a value that could not be written safely. */
export function renderCoturnConfig(settings: CoturnSettings, secret: string): string {
  const refused = refusals(settings, secret)
  if (refused.length > 0) throw new Error(`the coturn config cannot be written: ${refused.join('; ')}`)
  const listening = [...new Set([settings.listenIp, '127.0.0.1'])]
  const lines = [
    '# Written by cookrew-relay at every start of the coturn it supervises. Do not edit: change relay.json.',
    `listening-port=${settings.port}`,
    `tls-listening-port=${settings.tlsPort}`,
    ...listening.map((ip) => `listening-ip=${ip}`),
    `relay-ip=${settings.relayIp}`,
    `external-ip=${settings.publicIp}/${settings.relayIp}`,
    `min-port=${settings.minPort}`,
    `max-port=${settings.maxPort}`,
    `realm=${settings.realm}`,
    'use-auth-secret',
    `static-auth-secret=${secret}`,
    'fingerprint',
    'no-cli',
    'no-tcp-relay',
    'no-multicast-peers',
    'no-tlsv1',
    'no-tlsv1_1',
    // An unauthenticated binding answers 3478 to anyone: say nothing about the
    // version, and keep the answer small (no RFC 5780 OTHER-ADDRESS, no old
    // RFC 3489 MAPPED-ADDRESS). All three are in coturn 4.6.1 (checked 2026-11-29).
    'no-software-attribute',
    'no-rfc5780',
    'no-stun-backward-compatibility',
    `stale-nonce=${STALE_NONCE_S}`,
    'log-file=stdout',
    'simple-log',
    `user-quota=${settings.userQuota}`,
    `total-quota=${settings.totalQuota}`,
    `max-bps=${settings.maxBps}`,
    `bps-capacity=${settings.bpsCapacity}`,
    `cert=${settings.cert}`,
    `pkey=${settings.key}`,
    // coturn runs on Linux: its paths are POSIX whichever computer writes the file.
    `pidfile=${path.posix.join(settings.runDir, 'turnserver.pid')}`,
    `userdb=${path.posix.join(settings.runDir, 'turndb')}`,
    ...deniedPeerRanges(settings.vpcCidr).map((range) => `denied-peer-ip=${range}`),
    ...ownDeniedPeers(settings).map((address) => `denied-peer-ip=${address}`)
  ]
  return `${lines.join('\n')}\n`
}
