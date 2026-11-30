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
  /** The state the registry said, or why it is not known; absent: not known (`missing`), so a member acts on nothing. */
  readonly stateKnown?: (options?: StateReadOptions) => Promise<RoomStateRead>
  readonly stateMark?: () => number
  readonly diff: () => Promise<RoomDiff>
  readonly now?: () => number
}

/**
 * The room's state as a member may act on it: one the registry said, or why
 * it is not known (`missing`: the row says none; `unreachable`: cookrew.dev
 * did not answer). Either unknown is a refusal for a member, said as itself.
 */
/** A commit check must use a registry read started after the request body arrived. */
export type StateReadOptions = {
  readonly refresh?: boolean
  /** With `refresh`: a read that started after this mark (stateMark, taken when the body arrived) answers too. */
  readonly after?: number
}

export type RoomStateRead = { readonly state: RoomState } | { readonly unknown: 'missing' | 'unreachable' }

export type PostAnswer = { readonly ok: true; readonly message: RoomMessage } | { readonly ok: false; readonly status: number; readonly error: string }

export interface RoomService {
  info(): Promise<RoomInfo>
  messages(after: number, limit?: number): readonly RoomMessage[]
  /**
   * Take one of this author's messages for the minute, before anything costly
   * is done for it (routes.ts asks the registry after this); false: over the rate.
   */
  admitPost(author: RoomAuthor): boolean
  /** `admitted`: admitPost already counted this message. */
  post(author: RoomAuthor, text: unknown, options?: { readonly admitted?: boolean }): PostAnswer
  subscribe(listener: (message: RoomMessage) => void): () => void
  /** A member asked for something just now: they are in the room (`present` for 60 s). */
  seen(username: string): void
  /** Open, or ended with its sandbox: a POST is refused 409 `room_ended`, a stream closes. */
  state(): Promise<RoomState>
  /** The state only as the registry said it lately, or why it is not known: a member acts only on a state. */
  stateKnown(options?: StateReadOptions): Promise<RoomStateRead>
  /** How many reads of the room's state have started so far: taken when a change's body arrives. */
  stateMark(): number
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
    admitPost: (author) => limiter.take(`${author.role}:${author.username}`),
    post: (author, text, options) => {
      if (typeof text !== 'string' || text.trim() === '') return { ok: false, status: 400, error: 'A message needs words.' }
      if (text.length > ROOM_TEXT_MAX) return { ok: false, status: 413, error: `A message holds at most ${ROOM_TEXT_MAX} characters.` }
      if (options?.admitted !== true && !limiter.take(`${author.role}:${author.username}`)) return { ok: false, status: 429, error: 'Too many messages. Wait a minute.' }
      try {
        return { ok: true, message: deps.log.append(author, text.trim()) }
      } catch (error) {
        console.error('[cookrew] room: a message could not be kept:', error instanceof Error ? error.message : 'unknown')
        return { ok: false, status: 503, error: 'The room could not keep that message. Try again.' }
      }
    },
    subscribe: (listener) => deps.log.subscribe(listener),
    state,
    // Fail closed: a room that cannot say its state lately lets a member do nothing that needs one.
    stateMark: () => deps.stateMark?.() ?? 0,
    stateKnown: (options) => (deps.stateKnown ? deps.stateKnown(options) : Promise.resolve({ unknown: 'missing' } as const)),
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
