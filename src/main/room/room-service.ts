import { FixedWindowLimiter } from '../../shared/fixed-window-limiter'
import { ROOM_RATE_PER_MIN, ROOM_TEXT_MAX, type RoomAuthor, type RoomInfo, type RoomMessage } from '../../shared/room'
import type { RoomState } from '../../shared/rooms'
import { createRoomAgent, type RoomAgent, type RoomAgentDeps } from './room-agent'
import type { RoomDiff } from './room-diff'
import type { RoomLog } from './room-log'
import type { RoomMembers } from './room-members'

/**
 * ONE ROOM ON THIS SANDBOX DEVICE (S6): what the routes ask (routes.ts), the
 * same for the owner and for a guest. Who is speaking is always the caller the
 * door authenticated, handed in by the route, never anything a body says.
 */

export interface RoomServiceDeps {
  readonly log: RoomLog
  readonly members: RoomMembers
  readonly ask: RoomAgentDeps['ask']
  /** The room's name, the agent's name and how it is doing just now. */
  readonly about: () => { readonly name: string; readonly agentName: string; readonly agentStatus: string; readonly cardId?: string | null }
  readonly owner: () => string | null
  /** The room's state as its device row says: the registry ends it with the sandbox. */
  readonly state?: () => Promise<RoomState>
  /** The same, or null when the row has not been read lately: a member changes nothing then (fail closed). */
  readonly stateKnown?: () => Promise<RoomState | null>
  readonly diff: () => Promise<RoomDiff>
  readonly now?: () => number
}

export type PostAnswer = { readonly ok: true; readonly message: RoomMessage } | { readonly ok: false; readonly status: number; readonly error: string }

export interface RoomService {
  info(): Promise<RoomInfo>
  messages(after: number, limit?: number): readonly RoomMessage[]
  post(author: RoomAuthor, text: unknown): PostAnswer
  subscribe(listener: (message: RoomMessage) => void): () => void
  /** A member asked for something just now: they are in the room (`present` for 60 s). */
  seen(username: string): void
  /** Open, or ended with its sandbox: a POST is refused 409 `room_ended`, a stream closes. */
  state(): Promise<RoomState>
  /** The state only as far as the registry said it lately; null: not known (a member's change is refused). */
  stateKnown(): Promise<RoomState | null>
  diff(): Promise<RoomDiff>
  readonly members: RoomMembers
  readonly agent: RoomAgent
}

/** How long a member counts as present after their last request. */
export const PRESENT_MS = 60_000
/** The most people remembered as seen: far past a room's members. */
const SEEN_MAX = 256

export function createRoomService(deps: RoomServiceDeps): RoomService {
  const now = deps.now ?? Date.now
  const state = (): Promise<RoomState> => (deps.state ? deps.state() : Promise.resolve('open'))
  const limiter = new FixedWindowLimiter(ROOM_RATE_PER_MIN, 60_000, now)
  let seenAt = new Map<string, number>()
  const presentNow = (): string[] => {
    const at = now()
    return [...seenAt].filter(([, when]) => at - when <= PRESENT_MS).map(([username]) => username)
  }
  const agent = createRoomAgent({ log: deps.log, ask: deps.ask })
  deps.log.subscribe((message) => agent.heard(message))

  return {
    info: async () => {
      const about = deps.about()
      const busy = agent.busy()
      return {
        name: about.name,
        owner: deps.owner() ?? '',
        agent: { name: about.agentName, status: busy ? 'answering' : about.agentStatus },
        members: await deps.members.members(),
        workspace: about.name,
        state: await state(),
        present: presentNow(),
        workingFor: agent.workingFor(),
        last: deps.log.latest(1)[0] ?? null,
        // The card whose CHAT is this room's conversation (shared/room.ts · RoomInfo.cardId).
        cardId: about.cardId ?? null
      }
    },
    messages: (after, limit) => deps.log.after(after, limit),
    post: (author, text) => {
      if (typeof text !== 'string' || text.trim() === '') return { ok: false, status: 400, error: 'A message needs words.' }
      if (text.length > ROOM_TEXT_MAX) return { ok: false, status: 413, error: `A message holds at most ${ROOM_TEXT_MAX} characters.` }
      if (!limiter.take(`${author.role}:${author.username}`)) return { ok: false, status: 429, error: 'Too many messages. Wait a minute.' }
      try {
        return { ok: true, message: deps.log.append(author, text.trim()) }
      } catch (error) {
        console.error('[cookrew] room: a message could not be kept:', error instanceof Error ? error.message : 'unknown')
        return { ok: false, status: 503, error: 'The room could not keep that message. Try again.' }
      }
    },
    subscribe: (listener) => deps.log.subscribe(listener),
    state,
    // Fail closed: a room that cannot say its state lately changes nothing.
    stateKnown: () => (deps.stateKnown ? deps.stateKnown() : Promise.resolve(null)),
    seen: (username) => {
      const at = now()
      const kept = [...seenAt].filter(([one, when]) => one !== username && at - when <= PRESENT_MS).slice(-(SEEN_MAX - 1))
      seenAt = new Map([...kept, [username, at]])
    },
    diff: () => deps.diff(),
    members: deps.members,
    agent
  }
}
