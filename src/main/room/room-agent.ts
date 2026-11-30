import { AGENT_USERNAME, mentionsAgent, ROOM_PROMPT_HEAD, ROOM_TEXT_MAX, roomPromptLine, type RoomAuthor, type RoomMessage } from '../../shared/room'
import type { RoomLog } from './room-log'

/**
 * THE AGENT IN THE ROOM (S6, owner decision C): only a line that says
 * `@agent` goes to it. What it is sent is the chat since it last spoke (at
 * most 30 lines, `[@user] text` each), then the line that asked; its reply
 * comes back into the chat as the agent's message.
 *
 * ONLY THE OWNER ASKS IT, AND ONLY THE OWNER'S WORDS REACH IT (security review
 * of c0718e8c). The agent runs as the sandbox's own account with every tool
 * it has — a shell, the files, the account's keys, the logged-in browsers —
 * and nothing here can hold it to less. So a member's line never starts a
 * turn, and no member's line is put into the prompt of the owner's turn
 * either (a member could otherwise write the instructions an owner's
 * innocent `@agent` then runs). Members chat; the owner decides what the
 * agent does. The door refuses a member's `@agent` before it is kept
 * (routes.ts); this is the second lock behind it.
 *
 * ONE AT A TIME. The delivery is the phone's /ask (index.ts · roomAsk: the
 * producer lease serializes every sender to that card); here a second ask
 * while one is out waits in a queue of three, and a fourth is answered at once
 * by the agent saying it is busy.
 *
 * A LINE IS A LINE. The prompt is pasted into a terminal, so a message's line
 * breaks become ` / ` (no guest can start a line that reads `[@owner] …`) and
 * every control character is dropped (no escape sequence reaches the pane).
 */

export const AGENT_QUEUE_MAX = 3
export const AGENT_CONTEXT_LINES = 30
export const AGENT_BUSY_TEXT = 'The agent is busy; try again in a moment'
export const AGENT_FAILED_TEXT = 'The agent could not answer just now.'
/** The whole prompt as sent at most, the exchange line room-ask.ts adds included (ROOM_EXCHANGE_LINE_MAX). */
export const ROOM_SENT_PROMPT_MAX = 24_000
/** `Room exchange: <uuid>` and its line break (room-ask.ts), reserved out of the prompt's budget. */
export const ROOM_EXCHANGE_LINE_MAX = 64
const PROMPT_MAX = ROOM_SENT_PROMPT_MAX - ROOM_EXCHANGE_LINE_MAX
const PROMPT_HEAD = ROOM_PROMPT_HEAD

export interface RoomAgentDeps {
  readonly log: RoomLog
  /** Deliver the prompt to the room's agent and answer its reply; throws when it could not. */
  readonly ask: (prompt: string, asker: RoomAuthor) => Promise<string>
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
 * The prompt for one ask: the lines since the agent last spoke, before the
 * trigger, newest 30, then the trigger. `notices` are the agent's own busy and
 * failure lines, which are not it speaking.
 */
export function buildAgentPrompt(history: readonly RoomMessage[], trigger: RoomMessage, notices: ReadonlySet<number> = new Set()): string {
  const before = history.filter((one) => one.id < trigger.id)
  const lastSpoke = before.reduce((at, one) => (one.author.role === 'agent' && !notices.has(one.id) ? one.id : at), 0)
  // The owner's own lines only: a member's words are never instructions to the agent.
  const since = before.filter((one) => one.id > lastSpoke && one.author.role === 'owner').slice(-AGENT_CONTEXT_LINES)
  const last = promptLine(trigger)
  const lines = since.map(promptLine)
  // Over the whole bound, the oldest lines go first; the trigger always stays.
  let total = PROMPT_HEAD.length + last.length + 2
  const kept: string[] = []
  for (const line of [...lines].reverse()) {
    if (total + line.length + 1 > PROMPT_MAX) break
    total += line.length + 1
    kept.unshift(line)
  }
  return [PROMPT_HEAD, ...kept, last].join('\n')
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

  const run = async (trigger: RoomMessage): Promise<void> => {
    const history = deps.log.latest(AGENT_CONTEXT_LINES * 4 + 50)
    const prompt = buildAgentPrompt(history, trigger, notices)
    let reply: string | null = null
    try {
      reply = await deps.ask(prompt, trigger.author)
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
      // The owner alone starts a turn: a member's `@agent` is a line of chat, never a command.
      if (message.author.role !== 'owner' || !mentionsAgent(message.text)) return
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
