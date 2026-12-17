import { AGENT_USERNAME, mentionsAgent, ROOM_TEXT_MAX, roomPromptLine, type RoomAuthor, type RoomMessage } from '../../shared/room'
import type { RoomLog } from './room-log'

/**
 * THE AGENT IN THE ROOM (S6, owner decision C): only a line that says
 * `@agent` goes to it. What it is sent is the chat since it last spoke (at
 * most 30 lines, `[@user] text` each), then the line that asked, AND NOTHING
 * ELSE (owner 2026-12-16: 「只包含 users 输入 prompt 聊天，不用特殊说明」): no head,
 * no room context, no exchange id. The ids of those messages go with the
 * dispatch (RoomAskOptions.said), and room-ask.ts marks the turn with them, so
 * a card draws each line as its own bubble without reading the prompt's text.
 * Its reply comes back into the chat as the agent's message.
 *
 * BY DEFAULT, ONLY THE OWNER ASKS IT, AND ONLY THE OWNER'S WORDS REACH IT
 * (security review of c0718e8c). The agent runs as the sandbox's own account
 * with every tool it has — a shell, the files, the account's keys, the
 * logged-in browsers — and nothing here can hold it to less. So a member's
 * line starts no turn and is put into no prompt, and the door refuses a
 * member's `@agent` before it is kept (routes.ts).
 *
 * UNLESS THE OWNER TURNED COLLABORATION ON (room-collab.ts, owner 2026-12-01):
 * then a member's `@agent` is queued like the owner's, the WHOLE room's
 * conversation goes into the prompt, each line signed by who said it, and the
 * room is the trust domain — every member gets the agent's full power, as the
 * owner was told before turning it on. Each task is checked again at its turn
 * (mayRun: consent, the member's standing, the room's state, now); a task the
 * check refuses is not run, and the room is told why.
 *
 * ONE AT A TIME. The delivery is the phone's /ask (index.ts · roomAsk: the
 * producer lease serializes every sender to that card); here a second ask
 * while one is out waits in a queue of three, and a fourth is answered at once
 * by the agent saying it is busy.
 *
 * A NOTE IS NOT AN ASK (room-work.ts): a line recorded as a thought, or a
 * task's event, starts no turn here whatever it says; work is started on
 * purpose, with only the lines its requester chose.
 *
 * A LINE IS A LINE. The prompt is pasted into a terminal, so a message's line
 * breaks become ` / ` (no guest can start a line that reads `[@owner] …`) and
 * every control character is dropped (no escape sequence reaches the pane).
 */

export const AGENT_QUEUE_MAX = 3
export const AGENT_CONTEXT_LINES = 30
export const AGENT_BUSY_TEXT = 'The agent is busy; try again in a moment'
export const AGENT_FAILED_TEXT = 'The agent could not answer just now.'
/** The whole prompt as sent at most: room-ask.ts sends these bytes as they are. */
export const ROOM_SENT_PROMPT_MAX = 24_000

/** What goes with one ask besides its words. */
export interface RoomAskOptions {
  /** The room's conversation is the trust domain (collaboration on): its reply is the room's to read (room-ask.ts). */
  readonly shared?: boolean
  /** The ids of the room messages the prompt carries, oldest first, the one that asked last: one line each. */
  readonly said?: readonly number[]
}

/** May this task run now, and is the room's conversation shared with the agent (collaboration on)? */
export type RunVerdict = { readonly ok: true; readonly shared: boolean } | { readonly ok: false; readonly why: NotRunWhy }
export type NotRunWhy = 'collaboration_off' | 'not_member' | 'unchecked' | 'room_ended'

export interface RoomAgentDeps {
  readonly log: RoomLog
  /**
   * Deliver the prompt to the room's agent and answer its reply; throws when it
   * could not. `shared`: the room's whole conversation is the trust domain
   * (collaboration on), so its reply is the room's to read (room-ask.ts).
   */
  readonly ask: (prompt: string, asker: RoomAuthor, options?: RoomAskOptions) => Promise<string>
  /**
   * Asked at each task's turn, just before it runs (room-service.ts): the
   * owner's consent now, the member's standing now, the room's state now.
   * Absent: the owner's tasks run, owner-only; a member's never does.
   */
  readonly mayRun?: (trigger: RoomMessage) => Promise<RunVerdict>
}

/** What the room is told when a queued task is not run. */
export function notRunText(why: NotRunWhy, username: string): string {
  switch (why) {
    case 'collaboration_off':
      return `Not run: @${username}'s request came while collaboration is off in this room.`
    case 'not_member':
      return `Not run: @${username} is no longer a member of this room.`
    case 'room_ended':
      return 'Not run: this room has ended.'
    default:
      return 'Not run: the sandbox could not check this room with cookrew.dev just now. Ask again in a moment.'
  }
}

export interface RoomAgent {
  /** Every message appended to the room, the agent's own included. */
  heard(message: RoomMessage): void
  /** True while a prompt is with the agent. */
  busy(): boolean
  /** Whose line the agent is answering right now; null when idle. */
  workingFor(): string | null
  /** Settles once nothing is in flight or waiting (tests, shutdown). */
  idle(): Promise<void>
}

/** One message as a line of the prompt (shared/room.ts · roomPromptLine, which a card's CHAT reads back). */
export function promptLine(message: RoomMessage): string {
  return roomPromptLine(message)
}

/**
 * The messages one ask carries: the lines since the agent last spoke, before
 * the trigger, newest 30, then the trigger. `notices` are the agent's own busy
 * and failure lines, which are not it speaking. Over the whole bound the
 * oldest go first; the trigger always stays.
 */
export function buildAgentLines(
  history: readonly RoomMessage[],
  trigger: RoomMessage,
  notices: ReadonlySet<number> = new Set(),
  options: { readonly shared?: boolean } = {}
): readonly RoomMessage[] {
  // A task's events are the room's work (room-work.ts), never chat: not context, and not the agent speaking.
  const before = history.filter((one) => one.id < trigger.id && one.task === undefined)
  const lastSpoke = before.reduce((at, one) => (one.author.role === 'agent' && !notices.has(one.id) ? one.id : at), 0)
  // Collaboration on: the whole room's conversation, each line signed. Off: the owner's own lines only.
  const shared = options.shared === true
  const since = before.filter((one) => one.id > lastSpoke && (shared ? one.author.role !== 'agent' : one.author.role === 'owner')).slice(-AGENT_CONTEXT_LINES)
  let total = promptLine(trigger).length
  const kept: RoomMessage[] = []
  for (const one of [...since].reverse()) {
    const size = promptLine(one).length + 1
    if (total + size > ROOM_SENT_PROMPT_MAX) break
    total += size
    kept.unshift(one)
  }
  return [...kept, trigger]
}

/** The prompt for one ask: its messages, one `[@user] words` line each, and nothing else. */
export function buildAgentPrompt(
  history: readonly RoomMessage[],
  trigger: RoomMessage,
  notices: ReadonlySet<number> = new Set(),
  options: { readonly shared?: boolean } = {}
): string {
  return buildAgentLines(history, trigger, notices, options).map(promptLine).join('\n')
}

const AGENT: RoomAuthor = { username: AGENT_USERNAME, role: 'agent' }
const cutReply = (reply: string): string => (reply.length > ROOM_TEXT_MAX ? `${reply.slice(0, ROOM_TEXT_MAX - 1)}…` : reply)

export function createRoomAgent(deps: RoomAgentDeps): RoomAgent {
  let inFlight = false
  let asker: string | null = null
  let waiting: readonly RoomMessage[] = []
  /** The agent's busy and failure lines: they are not the agent speaking. */
  let notices: ReadonlySet<number> = new Set()
  let settled: Promise<void> = Promise.resolve()
  let release: (() => void) | null = null

  const notice = (text: string): void => {
    const said = deps.log.append(AGENT, text)
    notices = new Set([...notices, said.id])
  }

  /** The owner's tasks run as before; a member's only with a gate that says so now (fail closed). */
  const verdict = async (trigger: RoomMessage): Promise<RunVerdict> => {
    if (deps.mayRun === undefined) return trigger.author.role === 'owner' ? { ok: true, shared: false } : { ok: false, why: 'collaboration_off' }
    return deps.mayRun(trigger).catch((): RunVerdict => (trigger.author.role === 'owner' ? { ok: true, shared: false } : { ok: false, why: 'unchecked' }))
  }

  const run = async (trigger: RoomMessage): Promise<void> => {
    // No gate: decided here and now, so the owner's ask goes out as it always did (no extra tick).
    const allowed = deps.mayRun === undefined ? (trigger.author.role === 'owner' ? ({ ok: true, shared: false } as const) : ({ ok: false, why: 'collaboration_off' } as const)) : await verdict(trigger)
    if (!allowed.ok) {
      notice(notRunText(allowed.why, trigger.author.username))
      return
    }
    const history = deps.log.latest(AGENT_CONTEXT_LINES * 4 + 50)
    const lines = buildAgentLines(history, trigger, notices, { shared: allowed.shared })
    let reply: string | null = null
    try {
      reply = await deps.ask(lines.map(promptLine).join('\n'), trigger.author, { shared: allowed.shared, said: lines.map((one) => one.id) })
    } catch (error) {
      console.error('[cookrew] room: the agent did not answer:', error instanceof Error ? error.message : 'unknown')
    }
    if (reply === null) notice(AGENT_FAILED_TEXT)
    else deps.log.append(AGENT, cutReply(reply))
  }

  const pump = async (first: RoomMessage): Promise<void> => {
    inFlight = true
    let next: RoomMessage | undefined = first
    while (next !== undefined) {
      asker = next.author.username
      await run(next)
      next = waiting[0]
      waiting = waiting.slice(1)
    }
    inFlight = false
    asker = null
    release?.()
    release = null
  }

  return {
    heard: (message) => {
      // The owner's `@agent`, or a member's: a member's is checked at its turn (mayRun), and runs only then.
      // A recorded thought or a task's event is never an ask, whatever its words (room-work.ts starts work explicitly).
      if (message.author.role === 'agent' || message.thought === true || message.task !== undefined || !mentionsAgent(message.text)) return
      if (inFlight) {
        if (waiting.length >= AGENT_QUEUE_MAX) notice(AGENT_BUSY_TEXT)
        else waiting = [...waiting, message]
        return
      }
      settled = new Promise<void>((resolve) => {
        release = resolve
      })
      void pump(message)
    },
    busy: () => inFlight,
    workingFor: () => asker,
    idle: () => (inFlight ? settled : Promise.resolve())
  }
}
