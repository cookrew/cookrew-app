import { createHash } from 'node:crypto'
import { roomPromptLine, type RoomMessage } from '../../shared/room'
import { ROOM_WORK_RESULT_MAX, ROOM_WORK_SOURCES_MAX, ROOM_WORK_TEXT_MAX, type RoomTask, type RoomTaskVersion } from '../../shared/room-work'

/**
 * WHAT A ROOM TASK SAYS AND READS (room-work.ts): the task's id, the prompt
 * its agent is sent, the agent's reply read back as a version or a question,
 * and a task snapshot read back from chat.jsonl. Pure: no I/O.
 *
 * THE PROMPT CARRIES ONLY WHAT WAS CHOSEN: the lines the requester selected
 * (each `user: words`, one line, no control character: shared/room.ts ·
 * roomPromptLine), what they asked for and what they expect. Nothing else of
 * the room's conversation goes with it.
 *
 * A QUESTION IS A MARKER, NEVER A GUESS: a reply whose last line is
 * `ROOM_QUESTION {"text": …, "options": […]}` asks the people; any other reply
 * is a version of the result, as it was said.
 */

/**
 * EVERY EVENT CARRIES THE TASK WHOLE, so its versions are bounded twice: at
 * most TASK_VERSIONS_KEPT, and at most TASK_VERSIONS_BYTES of words together
 * (the newest always kept). An older version leaves later snapshots; the
 * events that held it keep it.
 */
export const TASK_VERSIONS_KEPT = 5
export const TASK_VERSIONS_BYTES = 48_000
/** One version's words at most (shared/room-work.ts); a longer reply is cut and says so. */
export const TASK_VERSION_TEXT_MAX = ROOM_WORK_RESULT_MAX
export const TASK_INSTRUCTION_MAX = ROOM_WORK_TEXT_MAX
export const TASK_EXPECTED_MAX = 256
export const TASK_SOURCES_MAX = ROOM_WORK_SOURCES_MAX
export const TASK_QUESTION_MAX = 500
export const TASK_OPTIONS_MAX = 6
export const TASK_OPTION_MAX = 120
export const TASK_ERROR_MAX = 500
/** The marker line a reply ends with to ask the people instead of answering. */
export const ROOM_QUESTION_MARKER = 'ROOM_QUESTION'
const CUT_NOTE = '\n\n…(cut: the reply was longer than a room keeps)'

/** A task's id: stable for one requester's requestId, safe in any URL or attribute, saying nothing of either. */
export function taskIdOf(username: string, requestId: string): string {
  return `task-${createHash('sha256').update(`${username}\n${requestId}`).digest('hex').slice(0, 24)}`
}

/** One line: no line break, no control character, bounded. */
export function oneLine(text: string, max: number): string {
  const flat = text
    .replace(/\r\n|\r|\n/g, ' / ')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f-\u009f]/g, '')
    .trim()
  return flat.length > max ? `${flat.slice(0, max)}…` : flat
}

const RULES = [
  'Reply with the result itself, in Markdown.',
  `If you cannot go on without a person's decision, reply with one last line and nothing after it: ${ROOM_QUESTION_MARKER} {"text":"<your question>","options":["<choice>","<choice>"]}`
]

/** The first ask of a task: who asked, the lines they chose, what to do and what they expect. */
export function startPrompt(task: RoomTask, sources: readonly Pick<RoomMessage, 'author' | 'text'>[], room: string): string {
  return [
    `@${oneLine(task.requestedBy, 64)} asks you, from the room "${oneLine(room, 80)}" (${task.id}):`,
    `Task: ${oneLine(task.instruction, TASK_INSTRUCTION_MAX)}`,
    ...(task.expected.trim() === '' ? [] : [`Expected result: ${oneLine(task.expected, TASK_EXPECTED_MAX)}`]),
    ...(sources.length === 0 ? [] : ['The room notes they chose:', ...sources.map((one) => roomPromptLine(one))]),
    ...RULES
  ].join('\n')
}

/** A later ask of the same task, in the same card's session: a person's answer to its question, or a revision asked for. */
export function followUpPrompt(task: RoomTask, kind: 'answer' | 'revise', by: string, text: string): string {
  const said = oneLine(text, TASK_INSTRUCTION_MAX)
  const head =
    kind === 'answer'
      ? `@${oneLine(by, 64)} answered your question on ${task.id}: ${said}`
      : `@${oneLine(by, 64)} asks for a revision of ${task.id} (after v${task.versions.at(-1)?.number ?? 0}): ${said}`
  return [head, kind === 'revise' ? 'Reply with the whole updated result, in Markdown.' : RULES[0], RULES[1]].join('\n')
}

export type ReadReply =
  | { readonly kind: 'version'; readonly text: string }
  | { readonly kind: 'question'; readonly text: string; readonly options: readonly string[] }
  | { readonly kind: 'empty' }

const strings = (raw: unknown, most: number, max: number): string[] =>
  Array.isArray(raw) ? raw.filter((one): one is string => typeof one === 'string').map((one) => oneLine(one, max)).filter((one) => one !== '').slice(0, most) : []

/** The agent's reply: a question when its last line is the marker with a question in it; else the version as said. */
export function readReply(reply: string, empty: string): ReadReply {
  const said = reply.trim()
  if (said === '' || said === empty) return { kind: 'empty' }
  const lines = said.split('\n')
  const last = lines[lines.length - 1].trim()
  if (last.startsWith(`${ROOM_QUESTION_MARKER} `) || last.startsWith(`${ROOM_QUESTION_MARKER}:`)) {
    try {
      const asked: unknown = JSON.parse(last.slice(ROOM_QUESTION_MARKER.length + 1).trim())
      const text = typeof asked === 'object' && asked !== null && typeof (asked as { text?: unknown }).text === 'string' ? oneLine((asked as { text: string }).text, TASK_QUESTION_MAX) : ''
      if (text !== '') return { kind: 'question', text, options: strings((asked as { options?: unknown }).options, TASK_OPTIONS_MAX, TASK_OPTION_MAX) }
    } catch {
      // Not the protocol after all: the reply is a version, as it was said.
    }
  }
  return { kind: 'version', text: said.length > TASK_VERSION_TEXT_MAX ? `${said.slice(0, TASK_VERSION_TEXT_MAX - CUT_NOTE.length)}${CUT_NOTE}` : said }
}

/** A task's versions with one more, within both bounds; the newest always stays. */
export function withVersion(versions: readonly RoomTaskVersion[], version: RoomTaskVersion): RoomTaskVersion[] {
  const all = [...versions, version].slice(-TASK_VERSIONS_KEPT)
  let total = 0
  const kept: RoomTaskVersion[] = []
  for (const one of [...all].reverse()) {
    total += one.text.length
    if (kept.length > 0 && total > TASK_VERSIONS_BYTES) break
    kept.unshift(one)
  }
  return kept
}
