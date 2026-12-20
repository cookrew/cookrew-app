import type http from 'node:http'
import { respondJson } from '../mobile-http'
import type { RoomService } from './room-service'

/**
 * A MEMBER MAKES AN AGENT FOR THEMSELVES (owner 2026-12-20: 「@之后可以prompt对应的agent或者新建agent给自己干活」).
 * The owner's box makes an agent with POST /api/terminals, a route no member may reach. A member's `@` + NEW AGENT
 * pick reaches the same maker through the room's own message route, which the guest table already opens
 * (shared/room-guest-routes.ts), so the relay and the registry learn nothing new:
 *
 *   POST /api/room/messages {make:'agent', preset, text, tune?, loose?}   201 { id, name, madeBy }
 *
 * Who made it is the door's answer (the caller's user id), never the body's; the card keeps it (`madeBy`) and every
 * view's agent row says it. A member's agent runs with the agent's full power in the room's workspace, so it stands
 * under the owner's collaboration switch (room-collab.ts) and the member's standing now, as a member's @agent does.
 * The sandbox is small (2 GB; three agents and an idle Chrome hold 728 MB): at ROOM_AGENTS_MOST live agents, the
 * owner's and the members' together, a make is refused and says the number.
 *
 * ONE ASK, ONE AGENT (QA 0.8.195: the member's request died on the way back while the sandbox was still starting the agent;
 * the member asked again and the words went twice). A make that names a `requestId` is answered at once — 202
 * `{ making: true }` — and the agent is made right after; the same caller asking again with the same id is told how that
 * one stands (201 with its id when made, 202 while making, its refusal) and nothing is made again. A make with no id
 * (an older app) is made and answered in one go, as before.
 */

/** Live agents in one sandbox at most, after which a room make is refused (`agents_full`). */
export const ROOM_AGENTS_MOST = 5
/** The harnesses a member may pick: the ones the sandbox template installs (sandbox/template/build.mjs). */
export const ROOM_HARNESSES: readonly string[] = ['Claude Code', 'Codex']
/** A first prompt longer than this is refused (the chat's own limit is far under the body cap). */
export const ROOM_MAKE_TEXT_MAX = 8_000

/** How long a make's answer is kept for the same ask, and how many are kept at most. */
export const ROOM_MAKE_KEEP_MS = 10 * 60_000
const ROOM_MAKE_KEPT_MOST = 200
const REQUEST_ID = /^[A-Za-z0-9_-]{8,64}$/u

type MadeEntry =
  | { readonly at: number; readonly state: 'making' }
  | { readonly at: number; readonly state: 'made'; readonly id: string; readonly name: string; readonly madeBy: string }
  | { readonly at: number; readonly state: 'refused'; readonly error: string }

/** Each room's makes by caller and request id (one sandbox, one room: kept with its service). */
const ledgers = new WeakMap<RoomService, Map<string, MadeEntry>>()

function ledgerOf(room: RoomService, now: number): Map<string, MadeEntry> {
  let ledger = ledgers.get(room)
  if (!ledger) {
    ledger = new Map()
    ledgers.set(room, ledger)
  }
  for (const [key, entry] of ledger) if (entry.state !== 'making' && now - entry.at > ROOM_MAKE_KEEP_MS) ledger.delete(key)
  while (ledger.size > ROOM_MAKE_KEPT_MOST) ledger.delete(ledger.keys().next().value as string)
  return ledger
}

function answerEntry(response: http.ServerResponse, entry: MadeEntry): void {
  if (entry.state === 'made') respondJson(response, 201, { id: entry.id, name: entry.name, madeBy: entry.madeBy })
  else if (entry.state === 'making') respondJson(response, 202, { making: true })
  else respondJson(response, 409, { error: entry.error })
}

/** What the sandbox lets the room do to make an agent. */
export interface RoomMaker {
  /** The workspace the room works in; null while it has none. */
  readonly workspaceId: () => string | null
  /** Agents with a running session in that workspace. */
  readonly liveAgents: (workspaceId: string) => number
  /** Harnesses a member may pick: an agent's, never a bare shell. */
  readonly harnesses: () => readonly string[]
  /** Make it: its card in the workspace, its first prompt given, marked as made by `madeBy`. */
  readonly make: (ask: RoomMakeAsk) => { readonly id: string; readonly name: string }
}

export interface RoomMakeAsk {
  readonly workspaceId: string
  readonly preset: string
  readonly prompt: string
  readonly madeBy: string
  readonly tune?: unknown
  /** The words waiting on the room's Active board go into its first prompt, as the owner's new agent takes them. */
  readonly loose: boolean
}

type MakeCaller = { readonly role: 'owner' | 'guest'; readonly username: string }

interface MakeBody {
  readonly make?: unknown
  readonly preset?: unknown
  readonly text?: unknown
  readonly tune?: unknown
  readonly loose?: unknown
  readonly requestId?: unknown
}

/** Is this body a make? */
export function isMakeOp(body: unknown): boolean {
  return typeof body === 'object' && body !== null && !Array.isArray(body) && (body as MakeBody).make !== undefined
}

/** POST /api/room/messages with `make`: an agent made in the room's workspace for the caller. */
export async function makeWrite(
  response: http.ServerResponse,
  room: RoomService,
  caller: MakeCaller,
  body: MakeBody,
  maker: RoomMaker | null | undefined,
  now: () => number = Date.now
): Promise<void> {
  const workspace = maker?.workspaceId() ?? null
  if (!maker || workspace === null) {
    respondJson(response, 404, { error: 'no_room_workspace' })
    return
  }
  const ask = readAsk(response, maker, body)
  if (ask === null) return
  const requestId = typeof body.requestId === 'string' && REQUEST_ID.test(body.requestId) ? body.requestId : null
  const ledger = ledgerOf(room, now())
  // The caller's own id only: another member's id answers nothing of theirs.
  const key = requestId === null ? null : `${caller.role}:${caller.username}\u0000${requestId}`
  const asked = key === null ? undefined : ledger.get(key)
  if (asked) {
    answerEntry(response, asked)
    return
  }
  if (caller.role === 'guest' && !(await mayMake(response, room, caller))) return
  if (!room.admitPost({ username: caller.username, role: caller.role })) {
    respondJson(response, 429, { error: 'Too many messages. Wait a minute.' })
    return
  }
  // Agents still being made count: two makes at once never pass the ceiling together.
  const making = [...ledger.values()].filter((entry) => entry.state === 'making').length
  if (maker.liveAgents(workspace) + making >= ROOM_AGENTS_MOST) {
    respondJson(response, 409, { error: 'agents_full', most: ROOM_AGENTS_MOST })
    return
  }
  const make = (): MadeEntry => {
    try {
      const made = maker.make({ ...ask, workspaceId: workspace, madeBy: caller.username })
      return { at: now(), state: 'made', id: made.id, name: made.name, madeBy: caller.username }
    } catch (error) {
      return { at: now(), state: 'refused', error: error instanceof Error ? error.message : String(error) }
    }
  }
  if (key === null) {
    answerEntry(response, make())
    return
  }
  // Answered before the agent starts: its start may hold the sandbox for a while, and the asker hears nothing meanwhile.
  ledger.set(key, { at: now(), state: 'making' })
  respondJson(response, 202, { making: true })
  setImmediate(() => ledger.set(key, make()))
}

function readAsk(response: http.ServerResponse, maker: RoomMaker, body: MakeBody): Omit<RoomMakeAsk, 'workspaceId' | 'madeBy'> | null {
  if (body.make !== 'agent') {
    respondJson(response, 400, { error: 'unknown_make' })
    return null
  }
  if (typeof body.preset !== 'string' || !maker.harnesses().includes(body.preset)) {
    respondJson(response, 400, { error: 'unknown_harness' })
    return null
  }
  const text = typeof body.text === 'string' ? body.text.trim() : ''
  if (!text || text.length > ROOM_MAKE_TEXT_MAX) {
    respondJson(response, 400, { error: 'bad_text' })
    return null
  }
  return { preset: body.preset, prompt: text, loose: body.loose === true, ...(body.tune !== undefined ? { tune: body.tune } : {}) }
}

/** A member makes an agent only while the owner's collaboration is on, and while still on the room's list. */
async function mayMake(response: http.ServerResponse, room: RoomService, caller: MakeCaller): Promise<boolean> {
  if ((await room.collab())?.on !== true) {
    respondJson(response, 403, { error: 'agent_owner_only' })
    return false
  }
  const standing = await room.members.confirmWrite(caller.username, room.members.readMark())
  if (standing === 'in') return true
  respondJson(response, standing === 'out' ? 401 : 503, standing === 'out' ? { error: 'removed' } : { error: 'members_unknown' })
  return false
}
