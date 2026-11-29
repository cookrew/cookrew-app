import { readRelayOrigin, type OriginRule } from './relay-pass-line-cache'
import { isRelayNodeId } from './relay-caller-pass'

/**
 * WHERE THE ACCOUNT'S OTHER MACHINES HOLD THEIR LINES.
 *
 * Each row of GET /v2/me/desktops lists `nodes: [{ id, origin }]`: the
 * standalone relays that machine holds a line at, re-filtered against the
 * registry's own allow-list on every read. A registry that predates them sends
 * no such field, and every
 * machine then reads as holding none, so every call goes through the registry
 * relay exactly as before.
 *
 * What is believed: a node id the relay's own rule allows, and an origin that
 * is EXACTLY an https origin (relay-pass-line-cache.ts · readRelayOrigin).
 * Anything else in a row is dropped, never tidied into something to dial.
 *
 * ASKED ON FIRST USE, THEN AT MOST ONCE A MINUTE while sealed calls flow. A
 * stale answer is served at once while the next is asked for in the
 * background, so a sealed call waits on the registry only the first time. A
 * failed ask keeps the last good answer for a while, then reads as none.
 */

export const RELAY_NODES_PER_MACHINE_MAX = 8
/** An answer this young is used as it stands. */
export const DIRECTORY_FRESH_MS = 60_000
/** After an ask that failed, the next waits this long. */
export const DIRECTORY_RETRY_MS = 15_000
/** A last good answer older than this is not believed any more. */
export const DIRECTORY_STALE_MAX_MS = 10 * 60_000

export interface RelayNodeRef {
  readonly id: string
  readonly origin: string
}

type Directory = ReadonlyMap<string, readonly RelayNodeRef[]>

/** One row's nodes, in the registry's order; none for anything unreadable. */
export function readRowRelayNodes(row: unknown, rule: OriginRule = {}): readonly RelayNodeRef[] {
  if (typeof row !== 'object' || row === null) return []
  const listed = (row as { nodes?: unknown }).nodes
  if (!Array.isArray(listed)) return []
  return listed.reduce<readonly RelayNodeRef[]>((kept, entry) => {
    if (kept.length >= RELAY_NODES_PER_MACHINE_MAX || typeof entry !== 'object' || entry === null) return kept
    const { id, origin } = entry as Record<string, unknown>
    const exact = readRelayOrigin(origin, rule)
    if (!isRelayNodeId(id) || exact === null || kept.some((node) => node.id === id)) return kept
    return [...kept, { id, origin: exact }]
  }, [])
}

/** The whole answer, by machine id; null when it is not a list. */
function readDirectory(answer: unknown, rule: OriginRule): Directory | null {
  if (!Array.isArray(answer)) return null
  const entries = answer.flatMap((row): [string, readonly RelayNodeRef[]][] => {
    const id = (row as { id?: unknown } | null)?.id
    const nodes = readRowRelayNodes(row, rule)
    return typeof id === 'string' && nodes.length > 0 ? [[id.toLowerCase(), nodes]] : []
  })
  return new Map(entries)
}

export interface RelayNodeDirectoryDeps {
  /** GET /v2/me/desktops under this Mac's session, as parsed JSON; null when it could not be had. */
  readonly desktops: () => Promise<unknown | null>
  /** Who this Mac is signed in as, as one string; null with no account. Another one starts from nothing. */
  readonly who: () => string | null
  readonly now?: () => number
  /** OriginRule: a test's loopback node. The app never sets it. */
  readonly allowLoopbackOrigin?: boolean
}

export interface RelayNodeDirectory {
  /** The nodes that machine holds a line at, best first; none when unknown. */
  nodesFor(machineId: string): Promise<readonly RelayNodeRef[]>
  /** A desktops answer fetched elsewhere, taken as if this had asked. */
  learn(answer: unknown): void
  clear(): void
}

interface Held {
  readonly key: string | null
  readonly byMachine: Directory
  readonly goodAt: number | null
  readonly nextAskAt: number
}

const NOTHING = (key: string | null): Held => ({ key, byMachine: new Map(), goodAt: null, nextAskAt: 0 })

export function createRelayNodeDirectory(deps: RelayNodeDirectoryDeps): RelayNodeDirectory {
  const now = deps.now ?? Date.now
  const rule: OriginRule = { allowLoopbackOrigin: deps.allowLoopbackOrigin === true }
  let held: Held = NOTHING(null)
  let asking: Promise<void> | null = null

  /** The sign-in now, and everything forgotten if it is not the one before. */
  const current = (): string | null => {
    const key = deps.who()
    if (key !== held.key) {
      held = NOTHING(key)
      asking = null
    }
    return key
  }

  const apply = (key: string, answer: unknown): void => {
    if (current() !== key) return
    const read = readDirectory(answer, rule)
    const at = now()
    held = read === null ? { ...held, nextAskAt: at + DIRECTORY_RETRY_MS } : { key, byMachine: read, goodAt: at, nextAskAt: at + DIRECTORY_FRESH_MS }
  }

  const ask = (key: string): Promise<void> => {
    if (asking !== null) return asking
    const running = deps
      .desktops()
      .catch(() => null)
      .then((answer) => apply(key, answer))
      .finally(() => {
        if (asking === running) asking = null
      })
    asking = running
    return running
  }

  const nodesFor = async (machineId: string): Promise<readonly RelayNodeRef[]> => {
    const key = current()
    if (key === null) return []
    const mayAsk = now() >= held.nextAskAt
    // Nothing known yet: this call waits for the answer, once.
    if (held.goodAt === null && (mayAsk || asking !== null)) await ask(key)
    else if (mayAsk) void ask(key)
    if (current() !== key || held.goodAt === null || now() - held.goodAt >= DIRECTORY_STALE_MAX_MS) return []
    return held.byMachine.get(machineId.toLowerCase()) ?? []
  }

  return {
    nodesFor,
    learn: (answer) => {
      const key = current()
      if (key !== null && Array.isArray(answer)) apply(key, answer)
    },
    clear: () => {
      held = NOTHING(null)
      asking = null
    }
  }
}
