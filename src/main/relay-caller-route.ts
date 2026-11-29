import { RELAY_MACHINE_HEADER, RELAY_ROUTE_HEADER, RELAY_SESSION_HEADER, isRelayedRoute, machineRelayPath } from '../shared/machine-relay'
import { createCallerPasses, type CallerIdentity, type CallerPasses, type HeldCallerPass } from './relay-caller-pass'
import { createRelayNodeDirectory, type RelayNodeDirectory, type RelayNodeRef } from './relay-caller-nodes'
import type { PassAsk } from './relay-pass-line-cache'

/**
 * A SEALED CALL TO ANOTHER MACHINE OF THE ACCOUNT, FIRST THROUGH THE RELAY NODE
 * THAT MACHINE HOLDS A LINE AT.
 *
 * account-v2.ts · relayed() asks here before it goes to the registry relay. For
 * a `~seal/…` route to a machine whose desktops row lists relay nodes, the call
 * goes to `<node origin>/api/m/<machine>/<route>` with a CALLER PASS in the
 * relay's own header (relay-caller-pass.ts). The account session is never
 * here and so never reaches a node; redirects are refused, so nothing is
 * carried anywhere the registry did not name.
 *
 * NULL MEANS "THE REGISTRY, AS BEFORE". Every route that is not sealed, a
 * machine with no node, a body that could not be sent twice, no pass to be
 * had, and every way the node may fail to carry the call: no network, no
 * answer in NODE_ANSWER_MS, a 401 after one fresh pass, 403, 503 (the machine
 * holds no line there) or any 5xx. On a failure the node is passed over for
 * that machine for NODE_UNHEALTHY_MS, and its sealed calls go straight to the
 * registry. Sending a sealed record twice is safe: the far end keeps what it
 * has by sequence number (shared/seal2/http-link.ts).
 *
 * A call the caller cancelled is nobody's fault: null, and the registry's
 * fetch, given the same cancelled signal, ends at once as it always did.
 */

/** A node passed over for one machine is not tried again for this long. */
export const NODE_UNHEALTHY_MS = 60_000
/** How long a node has to answer (its headers; a long read then runs as long as it runs). */
export const NODE_ANSWER_MS = 15_000

const SEAL_ROOT = '~seal'
const CALLER_HEADERS = [RELAY_SESSION_HEADER, RELAY_MACHINE_HEADER, RELAY_ROUTE_HEADER]

/** Is this one of the sealed session's own routes (with or without its leading slash)? */
export function isSealRoute(route: string): boolean {
  const bare = route.replace(/^\/+/, '')
  return isRelayedRoute(bare) && bare.split('?')[0].split('/')[0] === SEAL_ROOT
}

export type NodeFetch = (input: string, init?: RequestInit) => Promise<Response>
type Schedule = (fn: () => void, ms: number) => () => void

export interface CallerRouteDeps {
  readonly passes: CallerPasses
  readonly nodes: Pick<RelayNodeDirectory, 'nodesFor'>
  readonly http: NodeFetch
  readonly now?: () => number
  readonly schedule?: Schedule
  readonly log?: (line: string) => void
}

export interface CallerRoute {
  /** The node's answer, or null: go through the registry relay exactly as before. Never throws. */
  viaNode(machineId: string, route: string, init: RequestInit): Promise<Response | null>
  /** Is that node passed over for that machine just now? */
  unhealthy(machineId: string, node: string): boolean
}

type Sent = { readonly kind: 'answered'; readonly response: Response } | { readonly kind: 'failed'; readonly why: string } | { readonly kind: 'aborted' }

/** A body that can be handed to a second fetch as it stands. A stream is spent by the first. */
const reusable = (body: RequestInit['body']): boolean =>
  body === undefined ||
  body === null ||
  typeof body === 'string' ||
  body instanceof ArrayBuffer ||
  ArrayBuffer.isView(body) ||
  body instanceof URLSearchParams ||
  body instanceof Blob

/** The caller's headers, less anything that names the relay's own business, with the pass LAST. */
function headersFor(init: RequestInit, pass: string): Headers {
  const headers = new Headers(init.headers ?? undefined)
  for (const name of CALLER_HEADERS) headers.delete(name)
  if (init.body !== undefined && init.body !== null && !headers.has('content-type')) headers.set('content-type', 'application/json')
  headers.set(RELAY_SESSION_HEADER, pass)
  return headers
}

const defaultSchedule: Schedule = (fn, ms) => {
  const timer = setTimeout(fn, ms)
  timer.unref?.()
  return () => clearTimeout(timer)
}

const discard = (response: Response): void => void response.body?.cancel().catch(() => undefined)

export function createCallerRoute(deps: CallerRouteDeps): CallerRoute {
  const now = deps.now ?? Date.now
  const schedule = deps.schedule ?? defaultSchedule
  const log = deps.log ?? ((): void => undefined)
  const passedOver = new Map<string, number>()
  const keyOf = (machine: string, node: string): string => `${machine}|${node}`

  const unhealthy = (machine: string, node: string): boolean => (passedOver.get(keyOf(machine.toLowerCase(), node)) ?? 0) > now()

  const passOver = (machine: string, node: RelayNodeRef, why: string): null => {
    const at = now()
    for (const [key, until] of passedOver) if (until <= at) passedOver.delete(key)
    passedOver.set(keyOf(machine, node.id), at + NODE_UNHEALTHY_MS)
    log(`relay caller: node ${node.id} did not carry a sealed call to ${machine} (${why}); through the registry for ${NODE_UNHEALTHY_MS / 1000} s`)
    return null
  }

  /** A pass this node may be sent for this machine, at the origin the row names; null otherwise. */
  const fits = (pass: HeldCallerPass | null, node: RelayNodeRef, machine: string): pass is HeldCallerPass =>
    pass !== null && pass.origin === node.origin && pass.machines.includes(machine)

  const send = async (node: RelayNodeRef, pass: HeldCallerPass, path: string, init: RequestInit): Promise<Sent> => {
    const asked = init.signal ?? null
    /** Read afresh each time: the caller may cancel while the node is asked. */
    const cancelled = (): boolean => asked?.aborted === true
    if (cancelled()) return { kind: 'aborted' }
    const cut = new AbortController()
    asked?.addEventListener('abort', () => cut.abort(), { once: true })
    const stopTimer = schedule(() => cut.abort(), NODE_ANSWER_MS)
    try {
      const response = await deps.http(`${node.origin}${path}`, { ...init, headers: headersFor(init, pass.token), redirect: 'error', signal: cut.signal })
      return { kind: 'answered', response }
    } catch (error) {
      if (cancelled()) return { kind: 'aborted' }
      return { kind: 'failed', why: cut.signal.aborted ? 'no answer in time' : error instanceof Error ? error.name : 'error' }
    } finally {
      stopTimer()
    }
  }

  /** One send, and one more on a fresh pass if the node refused the first. */
  const sendWithPass = async (machine: string, node: RelayNodeRef, pass: HeldCallerPass, path: string, init: RequestInit): Promise<Sent> => {
    const first = await send(node, pass, path, init)
    if (first.kind !== 'answered' || first.response.status !== 401) return first
    discard(first.response)
    deps.passes.drop(node.id, pass.jti)
    const fresh = await deps.passes.pass(node.id)
    if (!fits(fresh, node, machine) || fresh.jti === pass.jti) return { kind: 'failed', why: 'pass refused' }
    const second = await send(node, fresh, path, init)
    if (second.kind !== 'answered' || second.response.status !== 401) return second
    discard(second.response)
    deps.passes.drop(node.id, fresh.jti)
    return { kind: 'failed', why: 'pass refused twice' }
  }

  const carry = async (machine: string, node: RelayNodeRef, path: string, init: RequestInit): Promise<Response | null> => {
    const pass = await deps.passes.pass(node.id)
    // No pass now (the registry offers none, or asks for a wait): not the node's fault.
    if (!fits(pass, node, machine)) return null
    const sent = await sendWithPass(machine, node, pass, path, init)
    if (sent.kind === 'aborted') return null
    if (sent.kind === 'failed') return passOver(machine, node, sent.why)
    const status = sent.response.status
    if (status === 403 || status >= 500) {
      discard(sent.response)
      return passOver(machine, node, `status ${status}`)
    }
    return sent.response
  }

  const viaNode = async (machineId: string, route: string, init: RequestInit): Promise<Response | null> => {
    if (!isSealRoute(route)) return null
    const path = machineRelayPath(machineId, route)
    if (path === null || !reusable(init.body)) return null
    const machine = machineId.toLowerCase()
    try {
      const listed = await deps.nodes.nodesFor(machine)
      const node = listed.find((candidate) => !unhealthy(machine, candidate.id))
      return node === undefined ? null : await carry(machine, node, path, init)
    } catch (error) {
      log(`relay caller: a sealed call to ${machine} could not be tried at a node (${error instanceof Error ? error.name : 'error'})`)
      return null
    }
  }

  return { viaNode, unhealthy }
}

export interface AccountCallerRouteDeps {
  readonly http: NodeFetch
  readonly now?: () => number
  /** Who this Mac is signed in as; null with no account. */
  readonly identity: () => CallerIdentity | null
  /** POST /v2/me/relay-pass under this Mac's session, answered as a Response. Never the token. */
  readonly askPass: PassAsk
  /** GET /v2/me/desktops under this Mac's session, parsed; null when it could not be had. */
  readonly desktops: () => Promise<unknown | null>
  readonly log?: (line: string) => void
}

export interface AccountCallerRoute extends CallerRoute {
  /** A desktops answer fetched elsewhere: the nodes it lists are known with no ask of this route's own. */
  learnDesktops(answer: unknown): void
  /** A caller pass for that node, for this Mac's own ask of it (rtc-turn.ts: TURN credentials); never the session. */
  pass(node: string): Promise<HeldCallerPass | null>
  /** The node refused this pass. */
  drop(node: string, jti: string): void
}

/** The route as the accounts class uses it: its passes and its directory, both under this Mac's sign-in. */
export function accountCallerRoute(deps: AccountCallerRouteDeps): AccountCallerRoute {
  const passes = createCallerPasses({ ask: deps.askPass, identity: deps.identity, now: deps.now, log: deps.log })
  const nodes = createRelayNodeDirectory({
    desktops: deps.desktops,
    now: deps.now,
    who: () => {
      const identity = deps.identity()
      return identity === null ? null : `${identity.username}|${identity.deviceId}`
    }
  })
  const route = createCallerRoute({ passes, nodes, http: deps.http, now: deps.now, log: deps.log })
  return { ...route, learnDesktops: nodes.learn, pass: (node) => passes.pass(node), drop: (node, jti) => passes.drop(node, jti) }
}
