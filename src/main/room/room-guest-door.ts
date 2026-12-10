import { isGuestRoute } from '../../shared/room-guest-routes'
import type { GuestClient } from '../../shared/room-guest-client'

/**
 * ANOTHER ACCOUNT'S ROOM, DRAWN AS THE OWNER'S APP DRAWS IT (owner 2026-12-10:
 * 「所有room的界面包括agent view/artifact界面，要做到一模一样」). The native
 * window stands a whole app up for the room's workspace, as it does for another
 * machine of the account (machine-guest.ts), and asks this door for its calls:
 *
 *   cookrew-room://<sandbox device id>/@<owner>/<route>
 *
 * Each goes down the account's relay as a guest's (room-guest-client.ts: the
 * pass and this device's proof are added here and never leave main), and only
 * a route of the member's table (room-guest-routes.ts) is carried: the room's
 * chat and cards, and its canvas read. A terminal is never typed into from here.
 *
 * Pure but for what is handed in, so the whole door runs in a test.
 */

export const ROOM_GUEST_SCHEME = 'cookrew-room'

const DEVICE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const OWNER = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/
/** A body the door carries: a message, a note, a browser's one act. */
const BODY_MAX = 256 * 1024

export interface RoomGuestAddress {
  readonly owner: string
  readonly deviceId: string
  /** The machine's route without its leading slash, query included. */
  readonly route: string
}

/** Where a request to the door goes, or null for anything that is not a room's address. */
export function roomGuestAddressOf(raw: string): RoomGuestAddress | null {
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return null
  }
  if (url.protocol !== `${ROOM_GUEST_SCHEME}:` || url.username !== '' || url.password !== '' || url.port !== '') return null
  const deviceId = url.hostname.toLowerCase()
  const found = /^\/@([^/]+)\/(.+)$/.exec(url.pathname)
  if (!DEVICE.test(deviceId) || found === null || !OWNER.test(found[1])) return null
  return { owner: found[1], deviceId, route: `${found[2]}${url.search}` }
}

export interface RoomGuestDoorDeps {
  readonly client: Pick<GuestClient, 'fetch'>
  /** The owner's lock is on: nothing is carried. */
  readonly locked: () => boolean
}

export interface RoomGuestDoor {
  readonly handle: (request: Request) => Promise<Response>
}

const refuse = (status: number, error: string): Response =>
  new Response(JSON.stringify({ error }), { status, headers: { 'content-type': 'application/json' } })

export function createRoomGuestDoor(deps: RoomGuestDoorDeps): RoomGuestDoor {
  const handle = async (request: Request): Promise<Response> => {
    const at = roomGuestAddressOf(request.url)
    const method = request.method.toUpperCase()
    if (at === null || (method !== 'GET' && method !== 'POST') || !isGuestRoute(method, at.route)) return refuse(404, 'not_found')
    if (deps.locked()) return refuse(423, 'locked')
    let body: string | undefined
    if (method === 'POST') {
      const bytes = new Uint8Array(await request.arrayBuffer())
      if (bytes.byteLength > BODY_MAX) return refuse(413, 'too_large')
      body = bytes.byteLength > 0 ? new TextDecoder().decode(bytes) : undefined
    }
    const answer = await deps.client.fetch({ owner: at.owner, deviceId: at.deviceId }, method, at.route, {
      ...(body !== undefined ? { body } : {}),
      accept: request.headers.get('accept') ?? 'application/json',
      signal: request.signal
    })
    return answer ?? refuse(502, 'offline')
  }
  return { handle }
}

/** The address of a room's route on the door: what the native window's client asks. */
export const roomGuestUrl = (owner: string, deviceId: string, route: string): string =>
  `${ROOM_GUEST_SCHEME}://${deviceId}/@${owner}/${route.replace(/^\//, '')}`
