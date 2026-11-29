import { accessSync, constants, existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { CONFIG_ENV, ENV_PREFIX, FIELDS, SECTIONS, dotted, envNameOf, nearest, type Field } from './config-fields'
import { fromEnv, readValue, type ListenAddress, type PublicJwk } from './config-values'

export { envNameOf } from './config-fields'
export type { ListenAddress, PublicJwk } from './config-values'

/**
 * THE RELAY'S CONFIG: one JSON file, then the environment over it.
 *
 *   --config <file>  >  COOKREW_RELAY_CONFIG  >  /etc/cookrew-relay/relay.json
 *   COOKREW_RELAY_<SECTION>_<KEY>  >  the file  >  the default
 *
 * Every mistake is collected and named at once — a key that is no setting
 * (with the one that was meant), a value of the wrong shape, a file it points
 * at that cannot be read — so one round of edits fixes the lot. A config that
 * does not validate is exit 78, EX_CONFIG, which systemd can be told not to
 * restart into (RestartPreventExitStatus).
 */

export const DEFAULT_CONFIG_PATH = '/etc/cookrew-relay/relay.json'
export const EXIT_CONFIG = 78

export interface RelayLimits {
  readonly exchangesPerLink: number
  readonly linksPerAccount: number
  readonly headDeadlineMs: number
  readonly idleDeadlineMs: number
  readonly bodyBudget: number
  readonly lineQueueMax: number
  /** How long a SIGTERM waits for exchanges in flight before every line is cut. */
  readonly shutdownGraceMs: number
}

/** TURN as configured. A null is a default that depends on another setting (turn/config.ts). */
export interface TurnConfig {
  readonly enabled: boolean
  readonly binary: string | null
  readonly realm: string | null
  readonly listenIp: string | null
  readonly relayIp: string | null
  readonly publicIp: string | null
  readonly vpcCidr: string | null
  readonly port: number
  readonly tlsPort: number
  readonly minPort: number
  readonly maxPort: number
  readonly secretFile: string | null
  readonly ttlSeconds: number
  /** Per account: coturn counts it under the account tag. */
  readonly userQuota: number
  readonly totalQuota: number
  readonly maxBps: number
  /** The whole server's bandwidth, from which each allocation reserves maxBps. */
  readonly bpsCapacity: number
  readonly devicePerMinute: number
  readonly accountPerMinute: number
  readonly localCredentials: boolean
}

export interface RegistryConfig {
  readonly keysUrl: string | null
  readonly pinnedKeys: readonly PublicJwk[]
  readonly pollSeconds: number
  /** A revocation list older than this refuses every pass. */
  readonly maxStaleSeconds: number
  /** A test box with no keys url, said in so many words. */
  readonly allowNoRevocations: boolean
  /** Take the older /v2/keys document rather than only the relay feed. */
  readonly legacyKeysDocument: boolean
}

export const TURN_SECRET_FILE = 'turn-secret'

/** Where TURN's shared secret is kept: turn.secretFile, else <stateDir>/turn-secret. */
export const turnSecretFile = (config: Pick<RelayConfig, 'stateDir' | 'turn'>): string =>
  config.turn.secretFile ?? path.join(config.stateDir, TURN_SECRET_FILE)

export interface RelayConfig {
  readonly node: { readonly name: string; readonly id: string }
  readonly publicOrigin: string
  readonly listen: { readonly https: ListenAddress; readonly http: ListenAddress | null; readonly health: ListenAddress }
  readonly tls: { readonly cert: string; readonly key: string }
  readonly registry: RegistryConfig
  readonly consoleOrigin: string | null
  /** Carry a machine's plain API too, not only its sealed session. */
  readonly plaintextRoutes: boolean
  readonly stateDir: string
  readonly limits: RelayLimits
  readonly turn: TurnConfig
}

export type ConfigResult =
  | { readonly ok: true; readonly config: RelayConfig; readonly path?: string }
  | { readonly ok: false; readonly errors: readonly string[]; readonly path?: string }

type Env = Readonly<Record<string, string | undefined>>
type Raw = Readonly<Record<string, unknown>>

const isObject = (value: unknown): value is Raw => typeof value === 'object' && value !== null && !Array.isArray(value)

/** `--config <file>`, `--config=<file>`, then the environment, then the default. */
export function configPathFrom(argv: readonly string[], env: Env): string {
  const at = argv.indexOf('--config')
  if (at >= 0 && argv[at + 1] !== undefined) return argv[at + 1]
  const inline = argv.find((arg) => arg.startsWith('--config='))
  if (inline !== undefined) return inline.slice('--config='.length)
  const fromEnv = env[CONFIG_ENV]
  return fromEnv !== undefined && fromEnv !== '' ? fromEnv : DEFAULT_CONFIG_PATH
}

/** Keys in the file that are no setting, each with the nearest real one. */
function unknownKeys(raw: Raw): string[] {
  const sections = [...SECTIONS.keys()]
  return Object.entries(raw).flatMap(([key, value]): string[] => {
    const keys = SECTIONS.get(key)
    if (keys === undefined) {
      const meant = nearest(key, sections)
      return [`"${key}" is not a setting${meant === null ? '' : ` — did you mean "${meant}"?`}`]
    }
    if (keys.length === 0 || value === undefined) return []
    if (!isObject(value)) return [`${key} must be an object of settings, not ${JSON.stringify(value)}`]
    return Object.keys(value)
      .filter((inner) => !keys.includes(inner))
      .map((inner) => {
        const meant = nearest(inner, keys)
        return `${key}.${inner} is not a setting${meant === null ? '' : ` — did you mean "${meant}"?`}`
      })
  })
}

/** Variables under COOKREW_RELAY_ that name no setting: a typo there is otherwise silent. */
function unknownEnv(env: Env): string[] {
  const known = FIELDS.map((field) => envNameOf(field.path))
  return Object.keys(env)
    .filter((name) => name.startsWith(ENV_PREFIX) && name !== CONFIG_ENV && !known.includes(name))
    .map((name) => {
      const meant = nearest(name, known)
      return `${name} is not a setting${meant === null ? '' : ` — did you mean ${meant}?`}`
    })
}

const fileValue = (raw: Raw, fieldPath: readonly string[]): unknown =>
  fieldPath.reduce<unknown>((at, key) => (isObject(at) ? at[key] : undefined), raw)

/** A new object with `value` at `fieldPath`, every level copied on the way down. */
const withValue = (target: Raw, fieldPath: readonly string[], value: unknown): Raw => {
  const [head, ...rest] = fieldPath
  if (rest.length === 0) return { ...target, [head]: value }
  const inner = isObject(target[head]) ? (target[head] as Raw) : {}
  return { ...target, [head]: withValue(inner, rest, value) }
}

interface FieldRead {
  readonly field: Field
  readonly value?: unknown
  readonly error?: string
}

/** One setting, from the environment, the file or the default — in that order. */
function readField(field: Field, raw: Raw, env: Env): FieldRead {
  const name = envNameOf(field.path)
  const at = dotted(field.path)
  const fromVariable = env[name]
  if (fromVariable !== undefined) {
    const label = `${at} (from ${name})`
    const parsed = fromEnv(field, fromVariable)
    if (!parsed.ok) return { field, error: `${label}: ${parsed.message}` }
    const read = readValue(field, parsed.value, at)
    return read.ok ? { field, value: read.value } : { field, error: `${label}: ${read.message}` }
  }
  const written = fileValue(raw, field.path)
  if (written === undefined && !('fallback' in field)) {
    return { field, error: `${at}: required — set it in the config file or as ${name}` }
  }
  const read = readValue(field, written === undefined ? field.fallback : written, at)
  return read.ok ? { field, value: read.value } : { field, error: `${at}: ${read.message}` }
}

/**
 * What no single setting can say about itself. Asked of whatever DID read, so
 * a bad port range is named in the same round as a bad node id.
 */
function crossChecks(value: (at: string) => unknown): string[] {
  const pinned = value('registry.pinnedKeys')
  const keysUrl = value('registry.keysUrl')
  return [
    ...(Array.isArray(pinned) && pinned.length === 0 && keysUrl === null
      ? ['registry: set pinnedKeys, keysUrl or both — with neither, no pass can be verified']
      : []),
    ...registryCrossChecks(value),
    ...turnCrossChecks(value)
  ]
}

/**
 * REVOCATIONS ARE NOT OPTIONAL. The keys url is where the relay learns that a
 * device, a sitting or an account is gone; without one it never would, so it
 * is required unless the config says, in so many words, that this is a box
 * with no such list. And the list may not be let go staler than two polls, or
 * a single slow answer would refuse every pass.
 */
function registryCrossChecks(value: (at: string) => unknown): string[] {
  const poll = value('registry.pollSeconds')
  const stale = value('registry.maxStaleSeconds')
  const keysUrl = value('registry.keysUrl')
  const legacyPath = typeof keysUrl === 'string' && new URL(keysUrl).pathname.replace(/\/+$/, '') === '/v2/keys'
  return [
    ...(legacyPath && value('registry.legacyKeysDocument') === false
      ? [
          'registry.keysUrl: /v2/keys is the older keys document, not the relay feed, and every pass would be refused on it. Point it at the registry’s /v2/relay/keys, or set registry.legacyKeysDocument: true to read the older document.'
        ]
      : []),
    ...(value('registry.keysUrl') === null && value('registry.allowNoRevocations') === false
      ? [
          'registry.keysUrl: required — it is where revocations come from, and without it a revoked device, sitting or deleted account is let in until its pass runs out. Set registry.allowNoRevocations: true only on a test box.'
        ]
      : []),
    ...(typeof poll === 'number' && typeof stale === 'number' && stale < 2 * poll
      ? [`registry.maxStaleSeconds (${stale}) must be at least twice registry.pollSeconds (${poll}), or one late poll would refuse every pass`]
      : [])
  ]
}

/** TURN's ports must not collide, and an enabled TURN must know the box's two addresses. */
function turnCrossChecks(value: (at: string) => unknown): string[] {
  const number = (at: string): number | null => (typeof value(at) === 'number' ? (value(at) as number) : null)
  const [minPort, maxPort, port, tlsPort, maxBps, bpsCapacity] = [
    'turn.minPort',
    'turn.maxPort',
    'turn.port',
    'turn.tlsPort',
    'turn.maxBps',
    'turn.bpsCapacity'
  ].map(number)
  const inRange = (one: number | null): boolean => one !== null && minPort !== null && maxPort !== null && one >= minPort && one <= maxPort
  const required = (key: string, why: string): string[] =>
    value('turn.enabled') === true && value(`turn.${key}`) === null ? [`turn.${key}: required when turn.enabled is true (${why})`] : []
  return [
    ...(minPort !== null && maxPort !== null && minPort > maxPort ? [`turn.minPort (${minPort}) must not be above turn.maxPort (${maxPort})`] : []),
    ...(maxBps !== null && bpsCapacity !== null && bpsCapacity < maxBps
      ? [`turn.bpsCapacity (${bpsCapacity}) must be at least turn.maxBps (${maxBps}): each allocation reserves maxBps of it`]
      : []),
    ...(port !== null && port === tlsPort ? [`turn.port and turn.tlsPort must differ (both ${port})`] : []),
    ...(inRange(port) ? [`turn.port (${port}) must be outside turn.minPort-turn.maxPort, the relay range`] : []),
    ...(inRange(tlsPort) ? [`turn.tlsPort (${tlsPort}) must be outside turn.minPort-turn.maxPort, the relay range`] : []),
    ...required('listenIp', 'the box’s private address, which coturn listens and relays on'),
    ...required('publicIp', 'the address the internet reaches the box at, which coturn tells its clients')
  ]
}

/** A config from a parsed file and the environment. Pure: nothing is read from disk. */
export function parseConfig(raw: unknown, env: Env): ConfigResult {
  if (!isObject(raw)) return { ok: false, errors: ['the config must be a JSON object, { … }'] }
  const reads = FIELDS.map((field) => readField(field, raw, env))
  const read = new Map(reads.filter((one) => one.error === undefined).map((one) => [dotted(one.field.path), one.value]))
  const errors = [
    ...unknownKeys(raw),
    ...unknownEnv(env),
    ...reads.flatMap((one) => (one.error === undefined ? [] : [one.error])),
    ...crossChecks((at) => (read.has(at) ? read.get(at) : undefined))
  ]
  if (errors.length > 0) return { ok: false, errors }
  const config = reads.reduce<Raw>((built, one) => withValue(built, one.field.path, one.value), {}) as unknown as RelayConfig
  return { ok: true, config }
}

const unreadable = (file: string, mode: number): string | null => {
  try {
    accessSync(file, mode)
    return null
  } catch (error) {
    return (error as NodeJS.ErrnoException).code ?? 'unreadable'
  }
}

/** The nearest directory at or above `dir` that exists: where a mkdir -p would start. */
const nearestExisting = (dir: string): string => (existsSync(dir) || path.dirname(dir) === dir ? dir : nearestExisting(path.dirname(dir)))

/**
 * TURN's secret is made on first start when it is missing, so a missing one
 * is fine as long as it could be made. (The binary is not a config matter:
 * it is looked for at start, and its absence is exit 70 — turn/setup.ts.)
 */
function secretFileCheck(config: RelayConfig): string[] {
  const file = turnSecretFile(config)
  if (existsSync(file)) {
    const why = unreadable(file, constants.R_OK)
    return why === null ? [] : [`turn.secretFile: ${file} cannot be read by this user (${why})`]
  }
  const parent = nearestExisting(path.dirname(file))
  const why = unreadable(parent, constants.W_OK | constants.X_OK)
  return why === null ? [] : [`turn.secretFile: ${file} does not exist and cannot be made: ${parent} is not writable by this user (${why})`]
}

/** The files a valid config points at, each one that cannot be used named. */
function fileChecks(config: RelayConfig): string[] {
  const wanted: ReadonlyArray<readonly [string, string]> = [
    ['tls.cert', config.tls.cert],
    ['tls.key', config.tls.key]
  ]
  return [
    ...wanted.flatMap(([at, file]) => {
      const why = unreadable(file, constants.R_OK)
      return why === null ? [] : [`${at}: ${file} cannot be read by this user (${why})`]
    }),
    ...(config.turn.enabled ? secretFileCheck(config) : [])
  ]
}

/** Read, parse and check the file at `path`, with the environment over it. */
export function loadConfig(input: { readonly path: string; readonly env: Env; readonly checkFiles?: boolean }): ConfigResult {
  const at = input.path
  let text: string
  try {
    text = readFileSync(at, 'utf8')
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    const why = code === 'ENOENT' ? 'no such file' : `cannot be read (${code ?? 'unknown'})`
    return { ok: false, path: at, errors: [`${at}: ${why}. Pass --config <file> or set ${CONFIG_ENV}.`] }
  }
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch (error) {
    return { ok: false, path: at, errors: [`${at} is not valid JSON: ${(error as Error).message}`] }
  }
  const parsed = parseConfig(raw, input.env)
  if (!parsed.ok || input.checkFiles === false) return { ...parsed, path: at }
  const missing = fileChecks(parsed.config)
  return missing.length > 0 ? { ok: false, path: at, errors: missing } : { ...parsed, path: at }
}

/** Every error, one per line, under the file it came from. */
export const formatConfigErrors = (result: Extract<ConfigResult, { ok: false }>): string =>
  [`cookrew-relay: the config${result.path === undefined ? '' : ` at ${result.path}`} is not valid:`, ...result.errors.map((error) => `  - ${error}`)].join('\n')
