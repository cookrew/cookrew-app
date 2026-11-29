import { FixedWindowLimiter } from '../../shared/fixed-window-limiter'
import { ROOM_RATE_PER_MIN, ROOM_TEXT_MAX, type RoomAuthor, type RoomInfo, type RoomMessage } from '../../shared/room'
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
  readonly about: () => { readonly name: string; readonly agentName: string; readonly agentStatus: string }
  readonly owner: () => string | null
  readonly diff: () => Promise<RoomDiff>
  readonly now?: () => number
}

export type PostAnswer = { readonly ok: true; readonly message: RoomMessage } | { readonly ok: false; readonly status: number; readonly error: string }

export interface RoomService {
  info(): Promise<RoomInfo>
  messages(after: number, limit?: number): readonly RoomMessage[]
  post(author: RoomAuthor, text: unknown): PostAnswer
  subscribe(listener: (message: RoomMessage) => void): () => void
  diff(): Promise<RoomDiff>
  readonly members: RoomMembers
  readonly agent: RoomAgent
}

export function createRoomService(deps: RoomServiceDeps): RoomService {
  const limiter = new FixedWindowLimiter(ROOM_RATE_PER_MIN, 60_000, deps.now ?? Date.now)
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
        members: await deps.members.members()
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
    diff: () => deps.diff(),
    members: deps.members,
    agent
  }
}
