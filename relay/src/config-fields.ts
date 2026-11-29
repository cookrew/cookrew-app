import {
  BODY_BUDGET,
  EXCHANGES_PER_LINK,
  HEAD_DEADLINE_MS,
  IDLE_DEADLINE_MS,
  LINE_QUEUE_MAX,
  LINKS_PER_ACCOUNT
} from './canvas-policy'

/**
 * EVERY SETTING THE RELAY READS, AS ONE TABLE.
 *
 * The table is the whole schema: which keys a file may hold (anything else is
 * a typo, and is refused with the nearest real name), what each environment
 * variable is called, what each value must look like and what it is when it
 * is left out. A default is written the way an operator would write it, and
 * goes through the same parser as a value from the file.
 */

export type FieldKind =
  | 'text'
  | 'text?'
  | 'nodeId'
  | 'origin'
  | 'origin?'
  | 'keysUrl?'
  | 'listen'
  | 'listen?'
  | 'loopbackListen'
  | 'absPath'
  | 'absPath?'
  | 'int'
  | 'bool'
  | 'jwks'
  | 'ip?'
  | 'cidr?'
  | 'realm?'

export interface Field {
  readonly path: readonly string[]
  readonly kind: FieldKind
  /** Absent: the setting is required. */
  readonly fallback?: unknown
  readonly min?: number
  readonly max?: number
}

const KIB = 1024
const MIB = 1024 * KIB

export const DEFAULT_STATE_DIR = '/var/lib/cookrew-relay'
export const DEFAULT_SHUTDOWN_GRACE_MS = 5_000
/** How old the revocation list may be before every pass is refused (keys.ts · fresh). */
export const DEFAULT_MAX_STALE_S = 600

export const FIELDS: readonly Field[] = [
  { path: ['node', 'name'], kind: 'text' },
  { path: ['node', 'id'], kind: 'nodeId' },
  { path: ['publicOrigin'], kind: 'origin' },
  { path: ['listen', 'https'], kind: 'listen', fallback: ':443' },
  { path: ['listen', 'http'], kind: 'listen?', fallback: ':80' },
  { path: ['listen', 'health'], kind: 'loopbackListen', fallback: '127.0.0.1:9790' },
  { path: ['tls', 'cert'], kind: 'absPath' },
  { path: ['tls', 'key'], kind: 'absPath' },
  { path: ['registry', 'keysUrl'], kind: 'keysUrl?', fallback: null },
  { path: ['registry', 'pinnedKeys'], kind: 'jwks', fallback: [] },
  { path: ['registry', 'pollSeconds'], kind: 'int', fallback: 60, min: 10, max: 3600 },
  /**
   * A revocation list older than this is not believed: every pass is refused
   * until a newer one arrives. At least two polls (config.ts · crossChecks).
   */
  { path: ['registry', 'maxStaleSeconds'], kind: 'int', fallback: DEFAULT_MAX_STALE_S, min: 60, max: 86_400 },
  /**
   * A test box only: run without registry.keysUrl, so with no revocation list at
   * all — a revoked device, sitting or deleted account is let in until its pass
   * runs out. Without this, a keys url is required.
   */
  { path: ['registry', 'allowNoRevocations'], kind: 'bool', fallback: false },
  /**
   * Read the registry's older keys document (/v2/keys: no `complete`, no `at`)
   * instead of the relay feed (/v2/relay/keys). Off: only a whole, dated feed
   * is taken (keys.ts). /v2/keys outgrows what a relay reads past ~27,000
   * revocations, and carries nothing a replay could be told apart by.
   */
  { path: ['registry', 'legacyKeysDocument'], kind: 'bool', fallback: false },
  { path: ['consoleOrigin'], kind: 'origin?', fallback: null },
  /**
   * Carry a machine's plain API (`api/…`) as well as its sealed session
   * (`~seal/…`). Off: TLS ends on this box, so whatever crosses in the clear
   * its operator could read. Only for a relay the machines' owner runs.
   */
  { path: ['plaintextRoutes'], kind: 'bool', fallback: false },
  { path: ['stateDir'], kind: 'absPath', fallback: DEFAULT_STATE_DIR },
  { path: ['limits', 'exchangesPerLink'], kind: 'int', fallback: EXCHANGES_PER_LINK, min: 1, max: 10_000 },
  { path: ['limits', 'linksPerAccount'], kind: 'int', fallback: LINKS_PER_ACCOUNT, min: 1, max: 1_000 },
  { path: ['limits', 'headDeadlineMs'], kind: 'int', fallback: HEAD_DEADLINE_MS, min: 1_000, max: 600_000 },
  { path: ['limits', 'idleDeadlineMs'], kind: 'int', fallback: IDLE_DEADLINE_MS, min: 1_000, max: 3_600_000 },
  { path: ['limits', 'bodyBudget'], kind: 'int', fallback: BODY_BUDGET, min: MIB, max: 16 * 1024 * MIB },
  { path: ['limits', 'lineQueueMax'], kind: 'int', fallback: LINE_QUEUE_MAX, min: 64 * KIB, max: 1024 * MIB },
  { path: ['limits', 'shutdownGraceMs'], kind: 'int', fallback: DEFAULT_SHUTDOWN_GRACE_MS, min: 0, max: 120_000 },
  // TURN (turn/): coturn, run and kept running by the relay. Null where a
  // default depends on another setting: turn/config.ts · coturnSettings.
  { path: ['turn', 'enabled'], kind: 'bool', fallback: false },
  /** Null: `turnserver` beside the bundle, then on $PATH (turn/binary.ts). */
  { path: ['turn', 'binary'], kind: 'absPath?', fallback: null },
  /** Null: the public origin's host name. */
  { path: ['turn', 'realm'], kind: 'realm?', fallback: null },
  /** The box's private address: listened on, and relayed from. Required when enabled. */
  { path: ['turn', 'listenIp'], kind: 'ip?', fallback: null },
  /** Null: listenIp. */
  { path: ['turn', 'relayIp'], kind: 'ip?', fallback: null },
  /** The address the internet reaches the box at (a 1:1 NAT's outside). Required when enabled. */
  { path: ['turn', 'publicIp'], kind: 'ip?', fallback: null },
  /** Denied as a peer, on top of every private range (which are always denied). */
  { path: ['turn', 'vpcCidr'], kind: 'cidr?', fallback: null },
  { path: ['turn', 'port'], kind: 'int', fallback: 3478, min: 1, max: 65_535 },
  { path: ['turn', 'tlsPort'], kind: 'int', fallback: 5349, min: 1, max: 65_535 },
  { path: ['turn', 'minPort'], kind: 'int', fallback: 49_160, min: 1_024, max: 65_535 },
  { path: ['turn', 'maxPort'], kind: 'int', fallback: 49_999, min: 1_024, max: 65_535 },
  /** Null: <stateDir>/turn-secret, made 0600 on first start. */
  { path: ['turn', 'secretFile'], kind: 'absPath?', fallback: null },
  /**
   * How long a credential from /v1/turn may still open a NEW allocation. coturn
   * checks the expiry when a client first authenticates and refreshes on the key
   * it derived then (coturn 4.6.0 · check_stun_auth), so this bounds how long a
   * leaked or revoked credential is good for, not how long a call may last. A
   * client asks again before each new connection or ICE restart.
   */
  { path: ['turn', 'ttlSeconds'], kind: 'int', fallback: 900, min: 60, max: 86_400 },
  /** Allocations at once per ACCOUNT: coturn counts user-quota under the account tag (turn/credentials.ts). */
  { path: ['turn', 'userQuota'], kind: 'int', fallback: 16, min: 1, max: 1_000 },
  { path: ['turn', 'totalQuota'], kind: 'int', fallback: 400, min: 1, max: 100_000 },
  /** Bytes per second, per allocation (coturn's max-bps). */
  { path: ['turn', 'maxBps'], kind: 'int', fallback: 1_500_000, min: 16_000, max: 125_000_000 },
  /**
   * Bytes per second for the whole server (coturn's bps-capacity). Every
   * allocation reserves maxBps from it, so at most bpsCapacity / maxBps
   * allocations exist at once (≈33 at the defaults), whatever totalQuota says.
   */
  { path: ['turn', 'bpsCapacity'], kind: 'int', fallback: 50_000_000, min: 16_000, max: 1_250_000_000 },
  /** /v1/turn answers to one device, per minute (a burst of as many, then one every 60/n s). */
  { path: ['turn', 'devicePerMinute'], kind: 'int', fallback: 10, min: 1, max: 10_000 },
  /** /v1/turn answers to one account, across all its devices, per minute. */
  { path: ['turn', 'accountPerMinute'], kind: 'int', fallback: 30, min: 1, max: 10_000 },
  /** Testing on one machine only: a loopback request gets credentials without a pass. */
  { path: ['turn', 'localCredentials'], kind: 'bool', fallback: false }
]

/** The variable that says where the file is: the one COOKREW_RELAY_* that is not a setting. */
export const CONFIG_ENV = 'COOKREW_RELAY_CONFIG'
export const ENV_PREFIX = 'COOKREW_RELAY_'

const snake = (key: string): string => key.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toUpperCase()

/** `['registry', 'keysUrl']` → `COOKREW_RELAY_REGISTRY_KEYS_URL`. */
export const envNameOf = (fieldPath: readonly string[]): string => `${ENV_PREFIX}${fieldPath.map(snake).join('_')}`

export const dotted = (fieldPath: readonly string[]): string => fieldPath.join('.')

/** The section names, and the keys each holds. A top-level setting is its own section with no keys. */
export const SECTIONS: ReadonlyMap<string, readonly string[]> = FIELDS.reduce((sections, field) => {
  const [head, ...rest] = field.path
  const keys = sections.get(head) ?? []
  return new Map(sections).set(head, rest.length === 0 ? keys : [...keys, rest[0]])
}, new Map<string, readonly string[]>())

/** Edit distance, small and plain: for "did you mean". */
const distance = (a: string, b: string): number => {
  const row = Array.from({ length: b.length + 1 }, (_, index) => index)
  for (let i = 1; i <= a.length; i += 1) {
    let diagonal = row[0]
    row[0] = i
    for (let j = 1; j <= b.length; j += 1) {
      const above = row[j]
      row[j] = Math.min(row[j] + 1, row[j - 1] + 1, diagonal + (a[i - 1] === b[j - 1] ? 0 : 1))
      diagonal = above
    }
  }
  return row[b.length]
}

/** The nearest of `known`, when it is near enough to be what was meant. */
export const nearest = (word: string, known: readonly string[]): string | null => {
  const ranked = known
    .map((candidate) => ({ candidate, far: distance(word.toLowerCase(), candidate.toLowerCase()) }))
    .sort((a, b) => a.far - b.far)
  const best = ranked[0]
  return best !== undefined && best.far <= Math.max(2, Math.floor(word.length / 4)) ? best.candidate : null
}
