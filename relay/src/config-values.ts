import { createPublicKey } from 'node:crypto'
import { isIP } from 'node:net'
import path from 'node:path'
import type { Field } from './config-fields'
import { readCidr } from './turn/ip-range'

/**
 * ONE VALUE, CHECKED: what each kind of setting must look like, and the
 * sentence an operator reads when it does not. Every reader answers either
 * the value as the relay will use it, or why not — never a half-read value.
 */

export interface ListenAddress {
  /** Null: every interface (dual-stack where the system allows it). */
  readonly host: string | null
  /** 0 asks the system for a free port, which is for tests. */
  readonly port: number
}

export interface PublicJwk {
  readonly kty: 'OKP'
  readonly crv: 'Ed25519'
  readonly x: string
  readonly kid?: string
  readonly [extra: string]: unknown
}

export type Read<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly message: string }

const ok = <T>(value: T): Read<T> => ({ ok: true, value })
const no = <T>(message: string): Read<T> => ({ ok: false, message })
const shown = (value: unknown): string => JSON.stringify(value) ?? String(value)

const NODE_ID = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/
const KID = /^[A-Za-z0-9._-]{1,128}$/
const ED25519_X = /^[A-Za-z0-9_-]{43}$/
const CONTROL = /[\u0000-\u001f\u007f]/
const REALM = /^[A-Za-z0-9](?:[A-Za-z0-9.-]{0,251}[A-Za-z0-9])?$/

export const isLoopbackHost = (host: string): boolean =>
  host === 'localhost' || host === '::1' || host === '[::1]' || /^127(?:\.\d{1,3}){3}$/.test(host)

const readText = (value: unknown): Read<string> =>
  typeof value === 'string' && value.trim() !== '' && value.length <= 128 && !CONTROL.test(value)
    ? ok(value)
    : no(`must be a short line of text, not ${shown(value)}`)

const readNodeId = (value: unknown): Read<string> =>
  typeof value === 'string' && NODE_ID.test(value)
    ? ok(value)
    : no(`${shown(value)} must be lowercase letters, digits and dashes (it is the pass audience relay:<id>)`)

/** An origin, exactly: https, no path, no query. Plain http only for loopback. */
const readOrigin = (value: unknown): Read<string> => {
  const example = 'must be an https origin such as https://relay-1.cookrew.dev, with no path'
  if (typeof value !== 'string') return no(`${shown(value)} ${example}`)
  try {
    const url = new URL(value)
    const secure = url.protocol === 'https:' || (url.protocol === 'http:' && isLoopbackHost(url.hostname))
    const bare = (url.pathname === '/' || url.pathname === '') && url.search === '' && url.hash === '' && url.username === ''
    return secure && bare && !value.endsWith('/') ? ok(url.origin) : no(`${shown(value)} ${example}`)
  } catch {
    return no(`${shown(value)} ${example}`)
  }
}

const readKeysUrl = (value: unknown): Read<string> => {
  const sentence = 'must be an https URL such as https://api.cookrew.dev/v2/keys (plain http only on loopback)'
  if (typeof value !== 'string') return no(`${shown(value)} ${sentence}`)
  try {
    const url = new URL(value)
    const secure = url.protocol === 'https:' || (url.protocol === 'http:' && isLoopbackHost(url.hostname))
    // No credential in it: a URL is logged and shown, and the feed is public.
    return secure && url.username === '' && url.password === '' && url.hash === '' ? ok(url.toString()) : no(`${shown(value)} ${sentence}`)
  } catch {
    return no(`${shown(value)} ${sentence}`)
  }
}

/** `443`, `":443"`, `"0.0.0.0:443"`, `"[::1]:9790"`. */
const readListen = (value: unknown): Read<ListenAddress> => {
  const sentence = `${shown(value)} is not a listen address: write a port (443), ":443", "0.0.0.0:443" or "[::1]:443", with the port 0-65535`
  const port = (text: string): number | null => (/^\d{1,5}$/.test(text) && Number(text) <= 65_535 ? Number(text) : null)
  if (typeof value === 'number') return Number.isInteger(value) && value >= 0 && value <= 65_535 ? ok({ host: null, port: value }) : no(sentence)
  if (typeof value !== 'string') return no(sentence)
  const found = /^(?:(?:\[([0-9a-fA-F:.]+)\]|([^:[\]]*)):)?(\d+)$/.exec(value.trim())
  if (found === null) return no(sentence)
  const host = found[1] ?? (found[2] === undefined || found[2] === '' ? null : found[2])
  const number = port(found[3])
  return number === null ? no(sentence) : ok({ host, port: number })
}

const readLoopbackListen = (value: unknown): Read<ListenAddress> => {
  const read = readListen(value)
  if (!read.ok) return read
  return read.value.host !== null && isLoopbackHost(read.value.host)
    ? read
    : no(`${shown(value)} must be a loopback address such as 127.0.0.1:9790 or [::1]:9790 — health and metrics are not for the internet`)
}

const readAbsPath = (value: unknown): Read<string> =>
  typeof value === 'string' && path.isAbsolute(value) && !CONTROL.test(value)
    ? ok(value)
    : no(`${shown(value)} must be an absolute path`)

const readInt = (value: unknown, field: Field): Read<number> => {
  if (typeof value !== 'number' || !Number.isInteger(value)) return no(`must be a whole number, not ${shown(value)}`)
  if (field.min !== undefined && value < field.min) return no(`must be at least ${field.min}, not ${value}`)
  if (field.max !== undefined && value > field.max) return no(`must be at most ${field.max}, not ${value}`)
  return ok(value)
}

const readBool = (value: unknown): Read<boolean> =>
  typeof value === 'boolean' ? ok(value) : no(`must be true or false, not ${shown(value)}`)

/** One unicast address, as coturn will be given it: no zone, not 0.0.0.0 or ::, not multicast. */
const readIp = (value: unknown): Read<string> => {
  const sentence = `${shown(value)} must be an IP address such as 172.16.0.10 (no interface name, not 0.0.0.0)`
  if (typeof value !== 'string' || isIP(value) === 0 || value.includes('%')) return no(sentence)
  const unspecified = value === '0.0.0.0' || /^[0:]+$/.test(value)
  const multicast = (isIP(value) === 4 && Number(value.split('.')[0]) >= 224) || /^ff/i.test(value)
  return unspecified || multicast ? no(sentence) : ok(value)
}

const readCidrValue = (value: unknown): Read<string> => {
  if (typeof value !== 'string') return no(`${shown(value)} must be a CIDR block such as 172.16.0.0/12`)
  const read = readCidr(value)
  return read.ok ? ok(value) : no(read.message)
}

/** A realm is written into coturn's config and its 401s: a host name's letters, nothing more. */
const readRealm = (value: unknown): Read<string> =>
  typeof value === 'string' && REALM.test(value)
    ? ok(value)
    : no(`${shown(value)} must be a realm such as relay.cookrew.dev: letters, digits, dots and dashes`)

/** One pinned key: the public half of an Ed25519 key, as a JWK. */
export const readJwk = (value: unknown, at: string): Read<PublicJwk> => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return no(`${at} must be a JWK object`)
  const jwk = value as Record<string, unknown>
  if ('d' in jwk) return no(`${at} holds a private key ("d"): pin only the public half`)
  if (jwk.kty !== 'OKP' || jwk.crv !== 'Ed25519' || typeof jwk.x !== 'string' || !ED25519_X.test(jwk.x)) {
    return no(`${at} must be an Ed25519 public key (kty "OKP", crv "Ed25519", x)`)
  }
  if (jwk.kid !== undefined && (typeof jwk.kid !== 'string' || !KID.test(jwk.kid))) {
    return no(`${at}.kid must be 1-128 of A-Z a-z 0-9 . _ -`)
  }
  try {
    createPublicKey({ key: jwk as never, format: 'jwk' })
  } catch {
    return no(`${at} is not a key node can read`)
  }
  return ok(jwk as PublicJwk)
}

const readJwks = (value: unknown, at: string): Read<readonly PublicJwk[]> => {
  if (!Array.isArray(value)) return no(`must be a list of JWKs, not ${shown(value)}`)
  const read = value.map((one, index) => readJwk(one, `${at}[${index}]`))
  const bad = read.find((one): one is { ok: false; message: string } => !one.ok)
  return bad === undefined ? ok(read.map((one) => (one as { value: PublicJwk }).value)) : bad
}

const nullable =
  <T>(reader: (value: unknown) => Read<T>) =>
  (value: unknown): Read<T | null> =>
    value === null ? ok(null) : reader(value)

/** A value from the file (or a default), as the relay will use it — or why not. */
export function readValue(field: Field, value: unknown, at: string): Read<unknown> {
  switch (field.kind) {
    case 'text':
      return readText(value)
    case 'text?':
      return nullable(readText)(value)
    case 'nodeId':
      return readNodeId(value)
    case 'origin':
      return readOrigin(value)
    case 'origin?':
      return nullable(readOrigin)(value)
    case 'keysUrl?':
      return nullable(readKeysUrl)(value)
    case 'listen':
      return readListen(value)
    case 'listen?':
      return nullable(readListen)(value)
    case 'loopbackListen':
      return readLoopbackListen(value)
    case 'absPath':
      return readAbsPath(value)
    case 'absPath?':
      return nullable(readAbsPath)(value)
    case 'int':
      return readInt(value, field)
    case 'bool':
      return readBool(value)
    case 'jwks':
      return readJwks(value, at)
    case 'ip?':
      return nullable(readIp)(value)
    case 'cidr?':
      return nullable(readCidrValue)(value)
    case 'realm?':
      return nullable(readRealm)(value)
  }
}

const NULLS = new Set(['', 'null', 'none', 'off'])
const TRUE = new Set(['true', '1', 'yes', 'on'])
const FALSE = new Set(['false', '0', 'no', 'off'])

/**
 * AN ENVIRONMENT STRING, turned into the JSON value the file would have held,
 * so one reader checks both. A string that fits no shape is passed on as it
 * is, and the reader then says what was wrong with it.
 */
export function fromEnv(field: Field, text: string): Read<unknown> {
  const trimmed = text.trim()
  if (field.kind.endsWith('?') && NULLS.has(trimmed.toLowerCase())) return ok(null)
  switch (field.kind) {
    case 'int':
      return ok(/^-?\d+$/.test(trimmed) ? Number(trimmed) : trimmed)
    case 'bool':
      return ok(TRUE.has(trimmed.toLowerCase()) ? true : FALSE.has(trimmed.toLowerCase()) ? false : trimmed)
    case 'jwks':
      try {
        return ok(JSON.parse(trimmed))
      } catch {
        return no('must be a JSON list of JWKs')
      }
    default:
      return ok(trimmed)
  }
}
