/**
 * WHICH STANDALONE RELAY NODE EACH MACHINE OF THE ACCOUNT HOLDS A LINE AT, AS
 * THE CONSOLE KNOWS IT.
 *
 * The registry says so in each row of GET /v2/me/desktops: `nodes: [{ id,
 * origin }]`, from its own allow-list. A registry older than the field sends
 * none, which is the same as an empty list: the machine is reached through the
 * registry, as before. Read wherever the console reads that list
 * (relay-machines.ts), and replaced whole each time.
 *
 * A NODE IS TAKEN ONLY WHEN all of these hold:
 *   - its origin is an exact https origin (relay-node-origin.ts);
 *   - the page was BUILT to reach it: its origin is on the list the build wrote
 *     into the page beside its policy's connect-src (console-config.ts). The
 *     policy would refuse the request anyway; this refuses it before a pass is
 *     asked for, so no pass is minted for a node the page cannot reach;
 *   - it has not failed this machine in the last minute (`markRelayNodeUnhealthy`).
 * The first node of the row that passes the first two is the machine's node.
 *
 * Nothing is set up on a page that is not the console: there `relayNodeFor`
 * always says none.
 */
import { isMachineId } from '../../../shared/machine-relay'
import type { CallerPasses } from './relay-caller-pass'
import { readNodeOrigin } from './relay-node-origin'

export interface RelayNode {
  readonly id: string
  readonly origin: string
}

export interface RelayNodeSetup {
  /** The relay origins this page was built to reach (its connect-src). */
  readonly allowedOrigins: readonly string[]
  readonly passes: CallerPasses
  readonly now?: () => number
}

/** How long a node that failed a machine is passed over for that machine. */
export const RELAY_NODE_UNHEALTHY_MS = 60_000

const NODE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/

interface Setup {
  readonly allowed: ReadonlySet<string>
  readonly passes: CallerPasses
  readonly now: () => number
}

let setup: Setup | null = null
/** Machine id → its nodes, in the registry's order. Replaced, never changed in place. */
let book: ReadonlyMap<string, readonly RelayNode[]> = new Map()
/** `machine\nnode` → until when it is passed over. */
let unhealthy: ReadonlyMap<string, number> = new Map()

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

/** The node list of one row: every entry checked, the rest dropped. Absent is none. */
function nodesOf(raw: unknown): readonly RelayNode[] {
  if (!Array.isArray(raw)) return []
  return raw.flatMap((entry) => {
    if (!isRecord(entry) || typeof entry.id !== 'string' || !NODE_ID.test(entry.id)) return []
    const origin = readNodeOrigin(entry.origin)
    return origin === null ? [] : [{ id: entry.id, origin }]
  })
}

/** This page reaches relay nodes, on these terms; null: it reaches none (and forgets what it knew). */
export function configureRelayNodes(next: RelayNodeSetup | null): void {
  setup?.passes.clear()
  unhealthy = new Map()
  if (next === null) {
    setup = null
    book = new Map()
    return
  }
  const allowed = new Set(next.allowedOrigins.flatMap((origin) => (readNodeOrigin(origin) === null ? [] : [origin])))
  setup = { allowed, passes: next.passes, now: next.now ?? Date.now }
}

/** The registry's GET /v2/me/desktops answer: each machine's nodes, replacing what was known. */
export function noteRelayNodes(rows: unknown): void {
  if (!Array.isArray(rows)) return
  const next = new Map<string, readonly RelayNode[]>()
  for (const row of rows) {
    if (!isRecord(row)) continue
    const raw = typeof row.id === 'string' ? row.id : row.deviceId
    const id = typeof raw === 'string' ? raw.toLowerCase() : null
    if (id === null || !isMachineId(id)) continue
    const nodes = nodesOf(row.nodes)
    if (nodes.length > 0) next.set(id, nodes)
  }
  book = next
}

/** Signed out: no machine's nodes, and no pass, are kept for whoever signs in next. */
export function forgetRelayNodes(): void {
  book = new Map()
  unhealthy = new Map()
  setup?.passes.clear()
}

const key = (machineId: string, nodeId: string): string => `${machineId}\n${nodeId}`

/** The node this machine's sealed traffic goes to now, and the passes to show it; null for the registry. */
export function relayNodeFor(machineId: string): { readonly node: RelayNode; readonly passes: CallerPasses } | null {
  if (setup === null) return null
  const id = machineId.toLowerCase()
  const allowed = setup.allowed
  const node = (book.get(id) ?? []).find((one) => allowed.has(one.origin))
  if (node === undefined) return null
  const until = unhealthy.get(key(id, node.id))
  if (until !== undefined && setup.now() < until) return null
  return { node, passes: setup.passes }
}

/**
 * Does the registry advertise exactly this node (id AND origin) for this
 * machine, at an origin this page was built to reach? Health is not asked:
 * this is about the node's public STUN server (path/rtc-stun.ts), not the
 * HTTPS line relayNodeFor picks.
 */
export function relayNodeAdvertised(machineId: string, node: RelayNode): boolean {
  if (setup === null || !setup.allowed.has(node.origin)) return false
  return (book.get(machineId.toLowerCase()) ?? []).some((one) => one.id === node.id && one.origin === node.origin)
}

/** This node failed this machine: the registry carries the machine's new sessions for a minute. */
export function markRelayNodeUnhealthy(machineId: string, nodeId: string): void {
  if (setup === null) return
  unhealthy = new Map(unhealthy).set(key(machineId.toLowerCase(), nodeId), setup.now() + RELAY_NODE_UNHEALTHY_MS)
}

/** Test seam. */
export function resetRelayNodesForTests(): void {
  setup = null
  book = new Map()
  unhealthy = new Map()
}
