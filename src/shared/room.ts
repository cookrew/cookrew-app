/**
 * A ROOM ON A SANDBOX DEVICE (S6, 2026-11-29): the owner and the guests the
 * owner listed at the registry talk in one chat, and the sandbox's agent
 * answers a line that says `@agent` (owner decision C).
 *
 * Three readers of this file: the sandbox device that keeps the room
 * (main/room), the owner's desktop that reaches it through the machine call
 * path (shared/remote-machine-calls.ts), and a guest's desktop that reaches it
 * through the relay with a guest pass and a proof of its device key
 * (main/room/guest-client.ts).
 */

export type RoomRole = 'owner' | 'guest' | 'agent'

export interface RoomAuthor {
  readonly username: string
  readonly role: RoomRole
}

/** One line of chat.jsonl, and of every answer that lists messages. */
export interface RoomMessage {
  readonly id: number
  readonly at: number
  readonly author: RoomAuthor
  readonly text: string
}

export interface RoomMember {
  readonly username: string
  readonly role: 'owner' | 'guest'
}

/** `GET api/room`. */
export interface RoomInfo {
  readonly name: string
  readonly owner: string
  readonly agent: { readonly name: string; readonly status: string }
  readonly members: readonly RoomMember[]
}

/** A room a guest may enter, as `GET /v2/me/guest-of` lists it. */
export interface GuestRoom {
  readonly owner: string
  readonly deviceId: string
  readonly name: string
  readonly online?: boolean
}

/** The owner's PUT of a sandbox's guests (account-v2.ts · setSandboxGuests). `unknown`: names nobody holds. */
export type SandboxGuestsAnswer =
  | { readonly ok: true; readonly guests: readonly string[] }
  | { readonly ok: false; readonly error: string; readonly unknown?: readonly string[]; readonly message?: string }

/** What one message may hold. */
export const ROOM_TEXT_MAX = 4000
/** The most one page of messages carries. */
export const ROOM_PAGE_MAX = 200
/** Messages one author may post in a minute. */
export const ROOM_RATE_PER_MIN = 20
/** The most the diff tab carries. */
export const ROOM_DIFF_MAX = 1024 * 1024

/** The agent's name in the chat: the word a line says to ask it. */
export const AGENT_USERNAME = 'agent'
/** `@agent`, any case, as a word of its own: not `@agents`, not `me@agent.dev`. */
export const AGENT_MENTION = /(^|[^A-Za-z0-9_.@-])@agent(?![A-Za-z0-9_-])/i

export const mentionsAgent = (text: string): boolean => AGENT_MENTION.test(text)

/**
 * THE GUEST'S PROOF OF ITS DEVICE KEY, on every guest request: the pass says
 * which key (`jkt`), this header shows the key and a fresh signature by it.
 * `<unix-ms>.<base64url(public JWK JSON)>.<base64url(signature)>`, the
 * signature over `guestProofMessage(method, path, at)`.
 */
export const GUEST_PROOF_HEADER = 'x-cookrew-guest-proof'
/** The relay's hint of who the guest is (the pass is the authority, never this). */
export const GUEST_HINT_HEADER = 'x-cookrew-guest'
/** How far a proof's clock may be from the machine's. */
export const GUEST_PROOF_WINDOW_MS = 60_000

/** What the guest's device signs: the method, the machine's own path with its query, and when. */
export const guestProofMessage = (method: string, path: string, at: number): string => `cookrew-guest/1 ${method.toUpperCase()} ${path} ${at}`

/** The routes a guest may reach on the sandbox, exactly the relay's pattern (without the leading slash). */
export const ROOM_ROUTE = /^api\/room(\/[A-Za-z0-9_.-]+)*(\?[A-Za-z0-9_=&.-]*)?$/

/** A room route this client sends: the relay's pattern, and no `.` or `..` segment (which that pattern's characters allow). */
export const isRoomRoute = (route: string): boolean => ROOM_ROUTE.test(route) && !route.split('?')[0].split('/').some((segment) => segment === '.' || segment === '..')

/** A machine path (`/api/room/...`) the relay would carry to a guest. */
export const isRoomPath = (pathname: string): boolean => pathname === '/api/room' || pathname.startsWith('/api/room/')

/** A cookrew.dev username (v2-call-token.ts · V2_USERNAME, restated for the renderer). */
export const ROOM_USERNAME = /^[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])?$/
const DEVICE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

type Row = Record<string, unknown>
const isRow = (value: unknown): value is Row => typeof value === 'object' && value !== null && !Array.isArray(value)
const ROLES: readonly RoomRole[] = ['owner', 'guest', 'agent']

export function parseRoomMessage(raw: unknown): RoomMessage | null {
  if (!isRow(raw) || !isRow(raw.author)) return null
  const { id, at, text } = raw
  const { username, role } = raw.author
  if (typeof id !== 'number' || !Number.isSafeInteger(id) || id < 1) return null
  if (typeof at !== 'number' || !Number.isFinite(at)) return null
  if (typeof text !== 'string' || text.length > ROOM_TEXT_MAX) return null
  if (typeof username !== 'string' || username.length === 0 || username.length > 64) return null
  if (!ROLES.includes(role as RoomRole)) return null
  return { id, at, author: { username, role: role as RoomRole }, text }
}

export const parseRoomMessages = (raw: unknown): RoomMessage[] => {
  const list = isRow(raw) && Array.isArray(raw.messages) ? raw.messages : []
  return list.flatMap((one) => {
    const message = parseRoomMessage(one)
    return message ? [message] : []
  })
}

export function parseRoomInfo(raw: unknown): RoomInfo | null {
  if (!isRow(raw) || !isRow(raw.agent) || !Array.isArray(raw.members)) return null
  if (typeof raw.name !== 'string' || typeof raw.owner !== 'string') return null
  const members = raw.members.flatMap((one): RoomMember[] =>
    isRow(one) && typeof one.username === 'string' && (one.role === 'owner' || one.role === 'guest') ? [{ username: one.username, role: one.role }] : []
  )
  return {
    name: raw.name,
    owner: raw.owner,
    agent: { name: typeof raw.agent.name === 'string' ? raw.agent.name : AGENT_USERNAME, status: typeof raw.agent.status === 'string' ? raw.agent.status : 'unknown' },
    members
  }
}

export function parseGuestRooms(raw: unknown): GuestRoom[] {
  const list = isRow(raw) && Array.isArray(raw.rooms) ? raw.rooms : []
  return list.flatMap((one): GuestRoom[] => {
    if (!isRow(one) || typeof one.owner !== 'string' || !ROOM_USERNAME.test(one.owner)) return []
    if (typeof one.deviceId !== 'string' || !DEVICE_ID.test(one.deviceId)) return []
    const name = typeof one.name === 'string' && one.name.trim() !== '' ? one.name.trim().slice(0, 60) : one.deviceId.slice(0, 8)
    return [{ owner: one.owner, deviceId: one.deviceId, name, ...(typeof one.online === 'boolean' ? { online: one.online } : {}) }]
  })
}

/** A room as the IPC names it: whose, and which sandbox. Null for anything else. */
export function roomKeyOf(owner: unknown, deviceId: unknown): { owner: string; deviceId: string } | null {
  if (typeof owner !== 'string' || !ROOM_USERNAME.test(owner)) return null
  if (typeof deviceId !== 'string' || !DEVICE_ID.test(deviceId.toLowerCase())) return null
  return { owner, deviceId: deviceId.toLowerCase() }
}

/** Guest usernames as a person typed them: lowercased, `@` dropped, split on blanks and commas, deduplicated. */
export function guestNamesOf(typed: string): string[] {
  const names = typed
    .split(/[\s,]+/)
    .map((one) => one.trim().replace(/^@/, '').toLowerCase())
    .filter((one) => one !== '')
  return [...new Set(names)]
}
