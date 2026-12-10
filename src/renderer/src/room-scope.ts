import { useSyncExternalStore } from 'react'
import { mentionsAgent, type RoomMessage } from '../../shared/room'
import type { ChatAnswer } from '../../shared/room-chat'
import { isGuestRoute } from '../../shared/room-guest-routes'
import { ROUTE_SCHEMA_PARAM } from '../../shared/route'
import { heldScope, machineBaseOf, machineLeft, machineScope, subscribeMachineScope } from './machine-scope'
import type { RtcLink } from './path/rtc-link'

/**
 * ANOTHER ACCOUNT'S SANDBOX, DRAWN BY THIS ACCOUNT'S OWN APP (owner 2026-12-10:
 * 「所有room的界面包括agent view/artifact界面，要做到一模一样」).
 *
 * A member invited into a Room sees its workspace with the same Agents view,
 * full view and Artifacts the owner has. The app is the machine app, entered as
 * if the sandbox were a machine of the account (machine-scope.ts); what changes
 * is HOW each request leaves. This page holds no key for that machine and must
 * not pretend to: every request under its relay address goes through the
 * member's guest line instead (shared/room-guest-client.ts · fetch), which adds
 * the guest pass and a fresh device-key proof per request, SSE reconnects
 * included. Nothing of the machine-key path is used for a room: no seal, no
 * direct plane, no data channel, no pairing token.
 *
 * Only the routes a member may reach go out (shared/room-guest-routes.ts); the
 * rest are answered here with the relay's own 404, so the app's owner-only
 * reads and every write (a keystroke, a resize, a new card) never leave this
 * page. The one thing a member says is the room's ask (`say`).
 *
 * The scope is active only while its sandbox is the machine in scope: entering
 * any other machine, or none, ends it for every reader at once.
 */

export interface RoomGuestFetchInit {
  readonly body?: string
  readonly accept?: string
  readonly signal?: AbortSignal
}

export interface RoomGuest {
  /** The sandbox, by its registry id. */
  readonly deviceId: string
  /** The sandbox's account. */
  readonly owner: string
  /** One of the member's routes as it answers (no leading slash); null when nothing answered. */
  readonly fetch: (method: 'GET' | 'POST', route: string, init?: RoomGuestFetchInit) => Promise<Response | null>
  /** The member's words to the room's agent, as the room's ask. */
  readonly say: (words: string) => Promise<ChatAnswer<RoomMessage>>
  /** The room turned the member away (a 401 after a fresh pass): their standing is over. */
  readonly refused?: () => void
}

let room: RoomGuest | null = null
const listeners = new Set<() => void>()
const emit = (): void => {
  for (const listener of listeners) listener()
}

/**
 * Enter a room as its member. Said BEFORE the sandbox is put in scope, so the
 * first request the app makes there (and what starts on the change of scope)
 * already goes the member's way.
 */
export function enterRoomScope(next: RoomGuest): void {
  room = { ...next, deviceId: next.deviceId.toLowerCase() }
  emit()
}

/** Leave the room; with a device id, only if it is still that room. */
export function leaveRoomScope(deviceId?: string): void {
  if (room === null) return
  if (deviceId !== undefined && room.deviceId !== deviceId.toLowerCase()) return
  room = null
  emit()
}

/** The room this page is a member's view of right now, or null: only while its sandbox is the machine in scope. */
export function memberRoom(): RoomGuest | null {
  return room !== null && machineScope().machineId === room.deviceId ? room : null
}

const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener)
  const offScope = subscribeMachineScope(listener)
  return () => {
    listeners.delete(listener)
    offScope()
  }
}

/** For a view: is this page a member's view of a room (the box asks through it, nothing is typed). */
export const useMemberRoom = (): RoomGuest | null => useSyncExternalStore(subscribe, memberRoom, memberRoom)

/** The machine's route (no leading slash, query kept) for a URL under the room's relay address; null for any other URL. */
export function roomRouteOf(url: string): string | null {
  const held = memberRoom()
  if (held === null) return null
  const base = machineBaseOf(held.deviceId)
  if (base === null || !url.startsWith(`${base}/`)) return null
  return url.slice(base.length + 1)
}

/**
 * The route as a member may send it, or null when it is not one of theirs.
 * The app adds two words of its own a member's route has no room for: the
 * workspace it sits at (`seat`: a member's reads are the room's one workspace
 * whatever it says) and the route schema (`route`: the relay refuses it on a
 * member's stream). Both are taken off before the route is judged.
 */
export function memberRoute(method: string, route: string): string | null {
  if (isGuestRoute(method, route)) return route
  const at = route.indexOf('?')
  if (at < 0) return null
  const params = new URLSearchParams(route.slice(at + 1))
  params.delete('seat')
  params.delete(ROUTE_SCHEMA_PARAM)
  const query = params.toString()
  const bare = `${route.slice(0, at)}${query === '' ? '' : `?${query}`}`
  return isGuestRoute(method, bare) ? bare : null
}

const json = (status: number, body: unknown): Response => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

/** What the relay answers a member's route it does not carry: said here, and never sent. */
export const notInRoom = (): Response => json(404, { error: 'Not in this room' })

const acceptOf = (headers: HeadersInit | undefined): string | undefined => new Headers(headers).get('accept') ?? undefined

/**
 * One request of the member's app, on the guest line. Null for a URL that is
 * not the room's (the ordinary way takes it). A route a member may not reach
 * is answered 404 without leaving; a body only JSON text can be (an upload) is
 * the same. Nothing answered is a failed fetch, as the network says it.
 */
export function roomFetch(url: string, init: RequestInit = {}): Promise<Response> | null {
  const held = memberRoom()
  const raw = roomRouteOf(url)
  if (held === null || raw === null) return null
  const method = (init.method ?? 'GET').toUpperCase()
  const route = method === 'GET' || method === 'POST' ? memberRoute(method, raw) : null
  const body = init.body
  if (route === null || (body !== undefined && body !== null && typeof body !== 'string')) return Promise.resolve(notInRoom())
  return send(held, method as 'GET' | 'POST', route, {
    ...(typeof body === 'string' ? { body } : {}),
    ...(acceptOf(init.headers) ? { accept: acceptOf(init.headers) } : {}),
    ...(init.signal ? { signal: init.signal } : {})
  })
}

async function send(held: RoomGuest, method: 'GET' | 'POST', route: string, init: RoomGuestFetchInit): Promise<Response> {
  const sameMachine = heldScope()
  const response = await held.fetch(method, route, init)
  if (!sameMachine()) {
    void response?.body?.cancel().catch(() => undefined)
    throw machineLeft()
  }
  if (response === null) throw new TypeError('the room did not answer')
  if (response.status !== 401) return response
  // Refused with a fresh pass: the owner took this member off. Not this page's pairing to redo,
  // so not a 401 (that would raise the re-pair card): the room's word, and whoever holds the room is told.
  void response.body?.cancel().catch(() => undefined)
  held.refused?.()
  return json(403, { error: 'not_member' })
}

/**
 * An event stream of the member's app, on the guest line: each connect (and
 * each reconnect, which opens a new one) is its own request with its own proof.
 * Null for a URL that is not the room's.
 */
export function roomEventStream(url: string): Pick<RtcLink, 'request'> | null {
  if (roomRouteOf(url) === null) return null
  return {
    request: async ({ signal }) => {
      const answer = roomFetch(url, { method: 'GET', headers: { accept: 'text/event-stream' }, ...(signal ? { signal } : {}) })
      const response = await (answer ?? Promise.reject(machineLeft())).catch((error: unknown) => {
        if ((error as Error | undefined)?.name === 'AbortError') throw error
        return new Response(null, { status: 502 })
      })
      // A page where a stream was due is a failed connect, as EventSource holds it.
      const stream = response.headers.get('content-type')?.includes('text/event-stream') === true
      if (stream || !response.ok) return response
      void response.body?.cancel().catch(() => undefined)
      return new Response(null, { status: 502 })
    }
  }
}

/** The member's words as the room's ask: the room hears an ask only when `@agent` is named in it. */
export const roomAsk = (words: string): string => {
  const trimmed = words.trim()
  return mentionsAgent(trimmed) ? trimmed : `@agent ${trimmed}`
}

/** Test seam: no room. */
export function resetRoomScopeForTests(): void {
  room = null
  listeners.clear()
}
