/**
 * WHAT ONLY THE MACHINE'S OWN WINDOW HAD (owner 2026-12-26: open them, with what the native
 * phone app may do).
 *
 * Each of these was a channel of the owner's window and nothing else, so the sheet it serves
 * stood on this machine's own desktop and nowhere else: not in a machine entered from another
 * machine, not on a phone, not in the console. They are routes now, asked by every door of
 * the owner's with one implementation (native/core/source/shared.go), and the window asks
 * them too, through its own door (owner-door.ts).
 *
 *   GET    /api/machine/notifications          whether this machine tells the person      owner
 *   PUT    /api/machine/notifications          { on }
 *   GET    /api/machine/telemetry              the usage count's switch                    owner
 *   PUT    /api/machine/telemetry              { on }
 *   GET    /api/machine/doors/moved            the served doors another machine took       owner
 *   POST   /api/machine/doors/take-back        { slug }
 *   POST   /api/machine/doors/moved-clear      { slug }
 *   GET    /api/machine/agents                 the Agents page of Routing                  owner
 *   GET    /api/machine/launch                 the launch settings                         owner
 *   PUT    /api/machine/launch                 the form
 *   GET    /api/machine/launch/live            the Magpie switches
 *   PUT    /api/machine/launch/live            the switches
 *   GET    /api/machine/sandbox-share?workspace=   a workspace shared into sandboxes       owner
 *   POST   /api/machine/sandbox-share/start    { workspaceId, deviceId, options }
 *   POST   /api/machine/sandbox-share/review   { workspaceId, deviceId }
 *   POST   /api/machine/sandbox-share/apply    { workspaceId, deviceId, reviewId }
 *   GET    /api/machine/access                 the agents' own endpoint, without its key   sealed
 *   PUT    /api/machine/access                 the form, its key with it
 *   DELETE /api/machine/access
 *   GET    /api/machine/access/simple?terminal=    whether simple mode would help a card
 *   POST   /api/machine/access/simple          { terminalId }
 *   GET    /api/machine/route-share            the keys other devices route with           sealed
 *   POST   /api/machine/route-share/issue      { device, dailyUsd }
 *   POST   /api/machine/route-share/<act>      { arg }: revoke, resolve, clear, done
 *
 * WHO MAY ASK, as the routes that were already there:
 *
 *   owner    the owner's pairing (the root token, or an admitted device's own): never the
 *            wall's read-only token, never a watch's
 *   sealed   the owner inside a sealed session, or the machine's own window: what names an
 *            endpoint, carries a key or spends money, as the route's diagnostics
 *            (route/http.ts · mayReadRouteDiagnostics). A plain relay line reads none of it.
 *
 * What the window alone does stays its own: a notification switched on opens the system's
 * settings on this machine only when the person sits at it (`here`).
 */
import type http from 'node:http'
import { readJson, respondJson } from './mobile-http'

type Answer = unknown | Promise<unknown>

export interface OwnerOps {
  notifications: { get: () => boolean; set: (on: boolean, here: boolean) => boolean }
  telemetry: { status: () => Answer; set: (on: boolean) => Answer }
  doors: { moved: () => Answer; takeBack: (slug: unknown) => Answer; clearMoved: (slug: unknown) => Answer }
  agentsPage: () => Answer
  launch: { status: () => Answer; save: (input: unknown) => Answer; live: () => Answer; setLive: (input: unknown) => Answer }
  sandboxShare: {
    start: (workspaceId: unknown, deviceId: unknown, options: unknown) => Answer
    list: (workspaceId: unknown) => Answer
    review: (workspaceId: unknown, deviceId: unknown) => Answer
    apply: (workspaceId: unknown, deviceId: unknown, reviewId: unknown) => Answer
  }
  access: {
    state: () => Answer
    save: (input: unknown) => Answer
    clear: () => Answer
    simple: (input: unknown) => Answer
    simpleOffer: (terminalId: unknown) => boolean
  }
  routeShare: {
    list: () => Answer
    issue: (input: unknown) => Answer
    revoke: (id: unknown) => Answer
    resolve: (name: unknown) => Answer
    clear: (name: unknown) => Answer
    done: (id: unknown) => Answer
  }
}

export interface OwnerGate {
  /** The owner's pairing, or the machine's own window. */
  readonly owner: boolean
  /** The owner inside a sealed session, or the machine's own window. */
  readonly sealed: boolean
  /** The machine's own window asks: the person sits at this machine. */
  readonly here: boolean
}

export const OWNER_ROUTES = '/api/machine'
export const isOwnerRoute = (path: string): boolean => path.startsWith(`${OWNER_ROUTES}/`)

/** What a device that is not the owner's is told, and a line that is not sealed. */
export const OWNER_ONLY = 'These are the owner’s: pair this device first.'
export const SEALED_ONLY = 'This is read and changed inside a sealed session only, or at the machine itself.'

const SEALED = /^\/api\/machine\/(access|route-share)(\/|$)/
const SHARE_ACTS = new Set(['revoke', 'resolve', 'clear', 'done'])

type Body = Record<string, unknown>

/** Answers one of the owner's routes; false when the path is none of them. */
export async function handleOwnerRoutes(
  request: http.IncomingMessage,
  response: http.ServerResponse,
  url: URL,
  ops: OwnerOps | null | undefined,
  gate: OwnerGate
): Promise<boolean> {
  const path = url.pathname
  if (!isOwnerRoute(path)) return false
  const method = request.method ?? 'GET'
  if (!gate.owner) return respondJson(response, 401, { error: OWNER_ONLY }), true
  if (SEALED.test(path) && !gate.sealed) return respondJson(response, 403, { error: SEALED_ONLY }), true
  if (!ops) return respondJson(response, 503, { error: 'This machine is still starting.' }), true
  const body = async (): Promise<Body> => {
    const read = await readJson<unknown>(request).catch(() => null)
    return typeof read === 'object' && read !== null && !Array.isArray(read) ? (read as Body) : {}
  }
  /** The machine's answer, or its refusal in its own words (a thrown one too). */
  const say = async (ask: () => Answer): Promise<true> => {
    try {
      respondJson(response, 200, (await ask()) ?? null)
    } catch (error) {
      respondJson(response, 400, { error: error instanceof Error ? error.message : String(error) })
    }
    return true
  }
  const rest = path.slice(OWNER_ROUTES.length)
  const is = (verb: string, at: string): boolean => method === verb && rest === at

  if (is('GET', '/notifications')) return say(() => ({ on: ops.notifications.get() }))
  if (is('PUT', '/notifications')) {
    const { on } = await body()
    if (typeof on !== 'boolean') return respondJson(response, 400, { error: 'Notifications are on or off' }), true
    return say(() => ({ on: ops.notifications.set(on, gate.here) }))
  }
  if (is('GET', '/telemetry')) return say(() => ops.telemetry.status())
  if (is('PUT', '/telemetry')) {
    const { on } = await body()
    return say(() => (typeof on === 'boolean' ? ops.telemetry.set(on) : ops.telemetry.status()))
  }
  if (is('GET', '/doors/moved')) return say(() => ops.doors.moved())
  if (is('POST', '/doors/take-back')) {
    const { slug } = await body()
    return say(() => ops.doors.takeBack(slug))
  }
  if (is('POST', '/doors/moved-clear')) {
    const { slug } = await body()
    return say(() => ops.doors.clearMoved(slug))
  }
  if (is('GET', '/agents')) return say(() => ops.agentsPage())
  if (is('GET', '/launch')) return say(() => ops.launch.status())
  if (is('PUT', '/launch')) {
    const form = await body()
    return say(() => ops.launch.save(form))
  }
  if (is('GET', '/launch/live')) return say(() => ops.launch.live())
  if (is('PUT', '/launch/live')) {
    const values = await body()
    return say(() => ops.launch.setLive(values))
  }
  if (is('GET', '/sandbox-share')) return say(() => ops.sandboxShare.list(url.searchParams.get('workspace') ?? ''))
  if (is('POST', '/sandbox-share/start')) {
    const { workspaceId, deviceId, options } = await body()
    return say(() => ops.sandboxShare.start(workspaceId, deviceId, options))
  }
  if (is('POST', '/sandbox-share/review')) {
    const { workspaceId, deviceId } = await body()
    return say(() => ops.sandboxShare.review(workspaceId, deviceId))
  }
  if (is('POST', '/sandbox-share/apply')) {
    const { workspaceId, deviceId, reviewId } = await body()
    return say(() => ops.sandboxShare.apply(workspaceId, deviceId, reviewId))
  }
  if (is('GET', '/access')) return say(() => ops.access.state())
  if (is('PUT', '/access')) {
    const form = await body()
    return say(() => ops.access.save(form))
  }
  if (is('DELETE', '/access')) return say(() => ops.access.clear())
  if (is('GET', '/access/simple')) return say(() => ({ offer: ops.access.simpleOffer(url.searchParams.get('terminal') ?? '') }))
  if (is('POST', '/access/simple')) {
    const input = await body()
    return say(() => ops.access.simple(input))
  }
  if (is('GET', '/route-share')) return say(() => ops.routeShare.list())
  if (is('POST', '/route-share/issue')) {
    const form = await body()
    return say(() => ops.routeShare.issue(form))
  }
  const act = method === 'POST' ? /^\/route-share\/([a-z]+)$/.exec(rest)?.[1] : undefined
  if (act !== undefined && SHARE_ACTS.has(act)) {
    const { arg } = await body()
    return say(() => ops.routeShare[act as 'revoke' | 'resolve' | 'clear' | 'done'](arg))
  }
  respondJson(response, 404, { error: 'Not found' })
  return true
}
