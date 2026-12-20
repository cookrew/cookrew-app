import { GLOBAL_DAILY_CREDIT, MODEL_KEYS_PATH, OFFICIAL_MODELS, USER_DAILY_CREDIT } from '../../src/shared/cloud'
import { DEFAULT_PRICES, parsePrices, type Prices } from './prices'

/**
 * THE GATEWAY'S SETTINGS, from the environment only (systemd's EnvironmentFile,
 * deploy/cookrew-gateway.env): COOKREW_GATEWAY_<NAME>. Every default is
 * production's, and the limits are the contract's (src/shared/cloud.ts). No
 * setting is a secret: the upstream access token is a FILE the gateway reads,
 * so it is never in the environment, a command line or a log. A variable
 * that is no setting is an error naming the closest one.
 */

export interface GatewayConfig {
  readonly host: string
  readonly port: number
  readonly upstream: string
  readonly keysUrl: string
  readonly accessTokenFile: string
  readonly stateDir: string
  readonly models: readonly string[]
  readonly userDailyCredit: number
  readonly globalDailyCredit: number
  readonly resetUtcOffsetHours: number
  readonly resetHour: number
  readonly ratePerMinute: number
  readonly keyTag: string
  /** As the upstream takes it: 'never' (the default) or '<n>d'. */
  readonly keyExpiration: string
  readonly rotateBeforeDays: number
  readonly bodyMaxBytes: number
  readonly upstreamIdleSeconds: number
  readonly upstreamTotalSeconds: number
  readonly keysTtlSeconds: number
  readonly keysMaxStaleSeconds: number
  readonly keysRefetchMinSeconds: number
  readonly globalPollSeconds: number
  readonly maxConcurrent: number
  readonly maxConcurrentPerUser: number
  readonly bufferedBytesMax: number
  readonly issuancePerMinute: number
  readonly defaultMaxOutputTokens: number
  /** Credits per token, by upstream model id. */
  readonly prices: Prices
  /** The registry account whose ops pass reads every user's spend (src/shared/ops.ts). Empty: nobody's. */
  readonly opsOwner: string
}

export type ConfigRead = { readonly ok: true; readonly config: GatewayConfig } | { readonly ok: false; readonly errors: readonly string[] }

type Kind =
  | { readonly kind: 'int'; readonly min: number; readonly max: number }
  | { readonly kind: 'url' }
  | { readonly kind: 'text' }
  | { readonly kind: 'path' }
  | { readonly kind: 'list' }
  | { readonly kind: 'expiration' }
  | { readonly kind: 'prices' }
  | { readonly kind: 'optional' }

const int = (min: number, max: number): Kind => ({ kind: 'int', min, max })
type Value = string | number | readonly string[] | Prices
const SETTINGS: Readonly<Record<keyof GatewayConfig, readonly [string, Kind, Value]>> = {
  host: ['HOST', { kind: 'text' }, '127.0.0.1'],
  port: ['PORT', int(1, 65_535), 8790],
  upstream: ['UPSTREAM', { kind: 'url' }, 'https://51kik.com'],
  keysUrl: ['KEYS_URL', { kind: 'url' }, `https://api.cookrew.dev${MODEL_KEYS_PATH}`],
  accessTokenFile: ['ACCESS_TOKEN_FILE', { kind: 'path' }, '/home/ubuntu/.cookrew-cloud/lianlian-access-token'],
  stateDir: ['STATE_DIR', { kind: 'path' }, '/home/ubuntu/.cookrew-cloud/gateway'],
  models: ['MODELS', { kind: 'list' }, OFFICIAL_MODELS],
  userDailyCredit: ['USER_DAILY_CREDIT', int(1, 1e12), USER_DAILY_CREDIT],
  globalDailyCredit: ['GLOBAL_DAILY_CREDIT', int(1, 1e13), GLOBAL_DAILY_CREDIT],
  resetUtcOffsetHours: ['RESET_UTC_OFFSET_HOURS', int(-12, 14), 8],
  resetHour: ['RESET_HOUR', int(0, 23), 0],
  ratePerMinute: ['RATE_PER_MINUTE', int(1, 100_000), 60],
  keyTag: ['KEY_TAG', { kind: 'text' }, 'cookrew-cloud'],
  keyExpiration: ['KEY_EXPIRATION', { kind: 'expiration' }, 'never'],
  rotateBeforeDays: ['ROTATE_BEFORE_DAYS', int(1, 3649), 7],
  bodyMaxBytes: ['BODY_MAX_BYTES', int(1024, 100 * 1024 * 1024), 10 * 1024 * 1024],
  upstreamIdleSeconds: ['UPSTREAM_IDLE_SECONDS', int(1, 86_400), 600],
  upstreamTotalSeconds: ['UPSTREAM_TOTAL_SECONDS', int(1, 86_400), 3600],
  keysTtlSeconds: ['KEYS_TTL_SECONDS', int(1, 86_400), 300],
  // Fail closed: a revoked list older than ten minutes is never trusted.
  keysMaxStaleSeconds: ['KEYS_MAX_STALE_SECONDS', int(60, 600), 600],
  keysRefetchMinSeconds: ['KEYS_REFETCH_MIN_SECONDS', int(1, 3600), 30],
  globalPollSeconds: ['GLOBAL_POLL_SECONDS', int(5, 3600), 60],
  maxConcurrent: ['MAX_CONCURRENT', int(1, 10_000), 32],
  maxConcurrentPerUser: ['MAX_CONCURRENT_PER_USER', int(1, 1_000), 4],
  bufferedBytesMax: ['BUFFERED_BYTES_MAX', int(1024 * 1024, 4 * 1024 * 1024 * 1024), 64 * 1024 * 1024],
  issuancePerMinute: ['ISSUANCE_PER_MINUTE', int(1, 10_000), 20],
  defaultMaxOutputTokens: ['DEFAULT_MAX_OUTPUT_TOKENS', int(1, 1_000_000), 8192],
  prices: ['PRICES', { kind: 'prices' }, DEFAULT_PRICES],
  opsOwner: ['OPS_OWNER', { kind: 'optional' }, '']
}

export const ENV_PREFIX = 'COOKREW_GATEWAY_'
const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]'])

function parseValue(name: string, kind: Kind, raw: string): { value: Value } | { error: string } {
  const text = raw.trim()
  if (kind.kind === 'optional') return { value: text }
  if (kind.kind === 'expiration') return /^(?:never|[1-9]\d{0,3}d)$/.test(text) ? { value: text } : { error: `${name} must be never or a number of days (90d)` }
  if (kind.kind === 'prices') {
    const prices = parsePrices(text)
    return prices === null ? { error: `${name} must be <model>=<input>:<output>[,…], credits per token` } : { value: prices }
  }
  if (kind.kind === 'int') {
    const value = Number(text)
    return /^-?\d+$/.test(text) && value >= kind.min && value <= kind.max ? { value } : { error: `${name} must be a whole number from ${kind.min} to ${kind.max}` }
  }
  if (kind.kind === 'list') {
    const value = text.split(',').map((one) => one.trim()).filter((one) => one !== '')
    return value.length > 0 ? { value } : { error: `${name} must name at least one model, comma-separated` }
  }
  if (kind.kind === 'url') {
    try {
      const url = new URL(text)
      const safe = url.protocol === 'https:' || (url.protocol === 'http:' && LOOPBACK.has(url.hostname))
      return safe ? { value: text.replace(/\/+$/, '') } : { error: `${name} must be an https URL (http only to loopback)` }
    } catch {
      return { error: `${name} is not a URL` }
    }
  }
  if (kind.kind === 'path' && !text.startsWith('/')) return { error: `${name} must be an absolute path` }
  return text === '' ? { error: `${name} must not be empty` } : { value: text }
}

/** How many single-letter edits apart two names are (for "did you mean"). */
const distance = (a: string, b: string): number => {
  const rows = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array<number>(b.length).fill(0)])
  for (let j = 1; j <= b.length; j += 1) rows[0][j] = j
  for (let i = 1; i <= a.length; i += 1) {
    for (let j = 1; j <= b.length; j += 1) rows[i][j] = Math.min(rows[i - 1][j] + 1, rows[i][j - 1] + 1, rows[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1))
  }
  return rows[a.length][b.length]
}

export function readConfig(env: Readonly<Record<string, string | undefined>>): ConfigRead {
  const names = Object.values(SETTINGS).map(([name]) => name)
  const unknown = Object.keys(env)
    .filter((key) => key.startsWith(ENV_PREFIX) && !names.includes(key.slice(ENV_PREFIX.length)))
    .map((key) => {
      const closest = [...names].sort((a, b) => distance(key.slice(ENV_PREFIX.length), a) - distance(key.slice(ENV_PREFIX.length), b))[0]
      return `${key} is not a setting (did you mean ${ENV_PREFIX}${closest}?)`
    })
  const read = Object.entries(SETTINGS).map(([field, [name, kind, fallback]]) => {
    const raw = env[`${ENV_PREFIX}${name}`]
    return [field, raw === undefined ? { value: fallback } : parseValue(`${ENV_PREFIX}${name}`, kind, raw)] as const
  })
  const config = Object.fromEntries(read.map(([field, one]) => [field, 'value' in one ? one.value : null])) as unknown as GatewayConfig
  const valueErrors = read.flatMap(([, one]) => ('error' in one ? [one.error] : []))
  const days = /^(\d+)d$/.exec(config.keyExpiration ?? '')
  const rotation =
    valueErrors.length === 0 && days !== null && config.rotateBeforeDays >= Number(days[1])
      ? [`${ENV_PREFIX}ROTATE_BEFORE_DAYS must be less than the days in ${ENV_PREFIX}KEY_EXPIRATION`]
      : []
  const unpriced = valueErrors.length === 0 ? config.models.filter((model) => config.prices[model] === undefined) : []
  const pricing = unpriced.map((model) => `${ENV_PREFIX}PRICES names no price for the offered model ${model}`)
  const errors = [...unknown, ...valueErrors, ...rotation, ...pricing]
  return errors.length > 0 ? { ok: false, errors } : { ok: true, config }
}
