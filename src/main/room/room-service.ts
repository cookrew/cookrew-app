import { FixedWindowLimiter } from '../../shared/fixed-window-limiter'
import {
  ROOM_CONTEXT_HEAD,
  ROOM_RATE_PER_MIN,
  ROOM_TEXT_MAX,
  roomContextLine,
  roomHasMembers,
  type RoomAuthor,
  type RoomContextFacts,
  type RoomInfo,
  type RoomMessage
} from '../../shared/room'
import type { RoomState } from '../../shared/rooms'
import { createRoomAgent, type RoomAgent, type RoomAgentDeps, type RunVerdict } from './room-agent'
import type { CollabSet, RoomCollab, RoomCollabState } from './room-collab'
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
  /** Room collaboration (room-collab.ts); absent: never on. */
  readonly collab?: RoomCollab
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
  /** Whether a task of this author's may run now (consent, standing, the room's state): the agent's own check, at a task's turn. */
  mayRunAs(author: RoomAuthor): Promise<RunVerdict>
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
  /** Collaboration now: consent and hosted, read fresh; null where this room has none (never on). */
  collab(): Promise<RoomCollabState | null>
  /** The owner's switch (routes.ts checks it is the owner); no collaboration here: 404. */
  setCollab(on: boolean, by: string, ack: unknown): Promise<CollabSet>
  /**
   * The owner's own words to a card, as they go (mobile-server /input and /ask, the owner's pairing): to the
   * room's card, while the room has members, under its context line (shared/room.ts · roomContextLine), the
   * owner speaking. Any other card, a room of the owner alone, or words already headed: as they are.
   */
  ownerPrompt(cardId: string, text: string): Promise<string>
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
  const collab = (): Promise<RoomCollabState | null> => (deps.collab ? deps.collab.state().catch(() => null) : Promise.resolve(null))
  const stateKnown = (options?: StateReadOptions): Promise<RoomStateRead> =>
    deps.stateKnown ? deps.stateKnown(options) : Promise.resolve({ unknown: 'missing' } as const)
  /**
   * EACH TASK, AT ITS TURN (room-agent.ts): the owner's run as before, with the
   * room shared when collaboration is on; a member's only while collaboration
   * is on now, the member is on a list read for this check, and the registry
   * says now that the room is open. Any doubt: not run.
   */
  const mayRunAs = async (author: RoomAuthor): Promise<RunVerdict> => {
    const now = await collab()
    if (author.role === 'owner') return { ok: true, shared: now?.on === true }
    if (author.role !== 'guest' || now?.on !== true) return { ok: false, why: 'collaboration_off' }
    const [standing, read] = await Promise.all([
      deps.members.confirmWrite(author.username, deps.members.readMark()).catch(() => 'unknown' as const),
      stateKnown({ refresh: true }).catch((): RoomStateRead => ({ unknown: 'unreachable' }))
    ])
    if (standing === 'out') return { ok: false, why: 'not_member' }
    if (standing !== 'in' || 'unknown' in read) return { ok: false, why: 'unchecked' }
    if (read.state === 'ended') return { ok: false, why: 'room_ended' }
    return { ok: true, shared: true }
  }
  const mayRun = (trigger: RoomMessage): Promise<RunVerdict> => mayRunAs(trigger.author)
  /** The Room as a prompt names it: its workspace, its owner and its members now (a list at most 60 s old). */
  const context = async (): Promise<RoomContextFacts | null> => {
    const owner = deps.owner()
    if (owner === null) return null
    return { workspace: deps.about().name, owner, members: await deps.members.members() }
  }
  const ownerPrompt = async (cardId: string, text: string): Promise<string> => {
    const owner = deps.owner()
    if (owner === null || deps.about().cardId !== cardId) return text
    if (text.startsWith(ROOM_CONTEXT_HEAD)) return text
    const facts = await context().catch(() => null)
    return facts !== null && roomHasMembers(facts) ? `${roomContextLine(facts, owner)}\n${text}` : text
  }
  // The room's own ask carries no context line (owner 12-16): each of its lines says who spoke it.
  const agent = createRoomAgent({ log: deps.log, ask: deps.ask, mayRun })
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
        cardId: about.cardId ?? null,
        ...(deps.collab ? { collab: await collab().then((now) => ({ on: now?.on === true, hosted: now?.hosted ?? 'unknown' })) } : {})
      }
    },
    messages: (after, limit) => deps.log.after(after, limit),
    admitPost: (author) => limiter.take(`${author.role}:${author.username}`),
    mayRunAs,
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
    stateKnown,
    collab,
    setCollab: (on, by, ack) => (deps.collab ? deps.collab.set(on, by, ack) : Promise.resolve({ ok: false, status: 404, error: 'no_collaboration' } as const)),
    ownerPrompt,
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
