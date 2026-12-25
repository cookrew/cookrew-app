// Trace-sourced context blocks (note trace-sourced-context-final): the
// checkpoint context is traced DIRECTLY from the agent-owned session files —
// Claude's ~/.claude/projects JSONL, Codex's ~/.codex/sessions rollouts, and
// Pi's cwd-scoped JSONL in Cookrew's per-node session directories.
// Append-only and uneraseable, so blocks are exact and truncation-immune by
// construction. Pure parsers + the identity-keyed pager live here; file IO
// and caching are main-process (main/trace.ts).

import {
  CheckpointAssigner,
  checkpointIdentity,
  commandLine,
  commandRecordText,
  slashCommandOf,
  type HistoryDelta,
  type SessionTurnAccumulator,
  type StreamingTurnParser
} from './session-turns'
import { endedOnModelError, modelFailureOf, type ModelErrorEntry, type TurnFailure } from './claude-failure'
import type { TurnRecord } from './turn'
import type { TraceImage } from './prompt-images'
import { deliveredWords, queueAfter, queuedWords, type ClaudeAttachment } from './claude-queue'
import type { ClaudeCommandPlace, ClaudeTraceState } from './claude-trace-state'

/** One tool invocation inside a block, TUI-faithful (unified-scroll TODO). */
export interface TraceToolCall {
  tool: string
  /** Brief rendered args (head-capped). */
  args: string
  /** Result snippet (head-capped); '' when no output was captured. */
  result: string
  /**
   * Where in the block's `reply` the call was made (its length then): the chat
   * folds what came before the last step and shows the answer after it.
   * Absent where the reply is only the last message (codex): every call precedes it.
   */
  at?: number
}

/** One thinking block the agent wrote (head-capped), where in `reply` it fell, and after how many of the block's tool calls. */
export interface TraceThought {
  at: number
  calls: number
  text: string
}

/** Words you sent into the running turn, where the agent read them: `reply`'s length then, and how many calls and thoughts it held. */
export interface TraceAddedPrompt {
  at: number
  calls: number
  thoughts: number
  text: string
  /**
   * A slash command you ran here that asked the model for nothing (/compact,
   * /model, /rename …): `text` is the command as typed, `output` what it
   * printed (head-capped, plain text). It opens no checkpoint, like any words
   * you added; a command that starts a turn is a checkpoint of its own.
   */
  command?: true
  output?: string
}

export interface TraceBlock {
  /**
   * Stable identity: Claude/Pi prompt-entry id; Codex 'p<ordinal>' (1-based
   * user_message position — rollouts are append-only, ordinals never shift).
   */
  id: string
  /** 1-based checkpoint ordinal; aligns with TurnRecord.index for Claude. */
  index: number
  /** Exact prompt text, newlines included. */
  prompt: string
  /**
   * The pictures Claude Code pasted into the prompt itself ("[Image #N]"):
   * where their bytes sit in the session file, never the bytes. Absent when
   * it carried none (and for codex and pi, which record no such thing).
   */
  images?: TraceImage[]
  /** Joined assistant text for the block. */
  reply: string
  /** Tool invocations in TUI order, with matched results. */
  activity: TraceToolCall[]
  /** The agent's thinking, in order; absent when it wrote none (codex keeps its reasoning encrypted). */
  thoughts?: TraceThought[]
  /** What you said while this turn ran, in order (claude-queue.ts); absent when you said nothing. It opens no checkpoint. */
  added?: TraceAddedPrompt[]
  /** Words sent and not read yet, oldest first. Only the newest turn can be waiting (TranscriptRow). */
  queued?: string[]
  /** Slash commands run before this turn's prompt in a file that opened on them (a /model before the first words). */
  lead?: TraceAddedPrompt[]
  startedAt: number
  endedAt: number
  /**
   * POSITIVE end-of-turn evidence written by the harness itself into its own
   * file — codex's `task_complete` event, pi's assistant `stopReason: 'stop'`
   * (both verified on real session files, see the parsers). Absent means the
   * block has no self-proving tail: only a later user prompt (the next-user
   * boundary, applied in turnRecordsOf) can close it.
   */
  final?: boolean
  /**
   * UNSUCCESSFUL terminal evidence the harness itself wrote (Sol r3 P1):
   * codex `turn_aborted` → 'interrupted'; pi `stopReason: 'aborted'` →
   * 'interrupted', 'error'/'length' → 'failed'. Always paired with
   * `final: true` — an abort/error IS positive evidence the turn ended,
   * just not well. Successful finality leaves it absent (absent-on-final
   * means done, see TurnRecord.outcome). Claude's finality is read by
   * session-turns.ts, not here: a Claude block carries only 'failed', from
   * the model error its last record is, and never `final`.
   */
  outcome?: 'failed' | 'interrupted'
  /** Why it failed, when the harness's own record says (claude-failure.ts). */
  failure?: TurnFailure
}

/**
 * THE WORDS A TURN ENDS ON. `reply` is every message of the turn joined, which
 * is what a transcript reads; a card says the last of them, and the first line
 * of the joined text was "let me look at the code" under a finished turn
 * (owner, 2026-11-04). A step (its `at`) is what parts narration from the
 * answer, so a multi-part answer with no step inside it stays whole, and a turn
 * still on a step reads the last thing said before it. A reply with no placed
 * step (codex: the reply is already the last message) is returned whole.
 */
export function closingMessage(block: Pick<TraceBlock, 'reply' | 'activity'>): string {
  const end = block.reply.trimEnd().length
  const cut = block.activity.reduce((last, call) => (call.at !== undefined && call.at < end && call.at > last ? call.at : last), 0)
  return block.reply.slice(cut, end).trim()
}

/** Head of a tool input rendered into an activity line. */
const ACTIVITY_ARG_CHARS = 80
/** Head of a tool result snippet. */
const ACTIVITY_RESULT_CHARS = 160
/** Head of a thinking block: the chat shows it folded, as a glimpse of the reasoning. */
const THOUGHT_CHARS = 600
/** Head of what a slash command printed, shown under it in the chat. */
const COMMAND_OUTPUT_CHARS = 400

/**
 * The head of a text, as a string of its own. `text.slice()` alone is a view
 * into `text`, and with the "…" joined on it is a pair that points at that
 * view: either keeps the whole of `text` in the heap for as long as the head
 * is held. A tool result of 200 KB was kept by the 160 characters shown of
 * it: the blocks of 77 transcripts held 92.6 MB, and 27.6 MB with the heads
 * copied (measured 2026-12-25). The head is built from its code units,
 * so that it is a copy whatever the engine makes of a slice, and so that a
 * cut inside a surrogate pair leaves the half it always left.
 */
const head = (text: string, max: number): string => {
  if (text.length <= max) return text
  const units = new Array<number>(max)
  for (let i = 0; i < max - 1; i += 1) units[i] = text.charCodeAt(i)
  units[max - 1] = 0x2026
  return String.fromCharCode(...units)
}

/**
 * The reply's length once a message's texts so far are joined on: messages
 * part with a blank line, a message's own texts with a newline (as the
 * parsers join them), so a step taken mid-message falls after its words.
 */
export const replyAt = (reply: string, pending: readonly string[]): number =>
  pending.length === 0 ? reply.length : (reply.length > 0 ? reply.length + 2 : 0) + pending.join('\n').length

function timeMs(value: unknown, fallback: number): number {
  const parsed = typeof value === 'string' ? Date.parse(value) : NaN
  return Number.isNaN(parsed) ? fallback : parsed
}

function parseLine(line: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(line)
    return typeof parsed === 'object' && parsed !== null
      ? (parsed as Record<string, unknown>)
      : null
  } catch {
    return null
  }
}

// ---- Claude session trace ----

interface ClaudeEntry extends Omit<ModelErrorEntry, 'message' | 'type'> {
  type?: string
  subtype?: string
  isMeta?: boolean
  /** The N of each "[Image #N]" Claude Code numbered, in the order of the record's image blocks. */
  imagePasteIds?: unknown
  uuid?: string
  parentUuid?: string
  timestamp?: string
  message?: { content?: unknown; stop_reason?: string | null }
  compactMetadata?: { preTokens?: number; postTokens?: number }
  /** A `queue-operation` record's move and its words (claude-queue.ts). */
  operation?: string
  content?: unknown
  /** An `attachment` record's body. */
  attachment?: ClaudeAttachment
}

interface ClaudeContentBlock {
  type?: string
  text?: string
  thinking?: string
  name?: string
  id?: string
  input?: unknown
  tool_use_id?: string
  content?: unknown
}

/**
 * Short HUMAN summary of a tool_use input (bare-parens fix): prefer the
 * input.description Claude Code writes for most calls, else the first
 * string value (command, file_path, pattern, …), head-capped. Never JSON.
 */
function claudeToolArgs(input: unknown): string {
  if (typeof input !== 'object' || input === null) return ''
  const record = input as Record<string, unknown>
  const description = record.description
  if (typeof description === 'string' && description.trim().length > 0) {
    return head(description.trim(), ACTIVITY_ARG_CHARS)
  }
  for (const value of Object.values(record)) {
    if (typeof value === 'string' && value.trim().length > 0) {
      return head(value.trim(), ACTIVITY_ARG_CHARS)
    }
  }
  return ''
}

/** The tool-call summary every parser shows: a description, else the first string value, head-capped. */
export const traceToolArgs = (input: unknown): string => claudeToolArgs(input)

/** A tool result's text, head-capped the way every parser caps it. */
export const traceResultHead = (text: string): string => head(text, ACTIVITY_RESULT_CHARS)

/** Text head of a tool_result content (string, or [{type:'text',text}]). */
function claudeResultText(content: unknown): string {
  if (typeof content === 'string') return head(content, ACTIVITY_RESULT_CHARS)
  if (Array.isArray(content)) {
    const texts = (content as Array<{ type?: string; text?: string }>)
      .filter((c) => typeof c.text === 'string')
      .map((c) => c.text as string)
    return head(texts.join('\n'), ACTIVITY_RESULT_CHARS)
  }
  return ''
}

// eslint-disable-next-line no-control-regex
const ANSI_RE = /\u001b\[[0-9;?]*[ -/]*[@-~]/g
const COMMAND_OUTPUT_RE = /^\s*<local-command-(stdout|stderr)>([\s\S]*?)(?:<\/local-command-\1>\s*)?$/

/** What a local command printed, as plain text ('' when it printed nothing), or null when the text is not command output. */
function commandOutputOf(text: string): string | null {
  const match = COMMAND_OUTPUT_RE.exec(text)
  if (match === null) return null
  return head(match[2].replace(ANSI_RE, '').trim(), COMMAND_OUTPUT_CHARS)
}

/** The image blocks of a prompt record, as where they are: never their bytes. */
function claudeImagesOf(entry: ClaudeEntry): TraceImage[] {
  const content = entry.message?.content
  if (typeof entry.uuid !== 'string' || !Array.isArray(content)) return []
  const ids = Array.isArray(entry.imagePasteIds) ? entry.imagePasteIds : []
  const images: TraceImage[] = []
  for (const [i, raw] of (content as ClaudeContentBlock[]).entries()) {
    if (raw?.type !== 'image') continue
    const n = ids[images.length]
    images.push({ uuid: entry.uuid, i, ...(typeof n === 'number' ? { n } : {}) })
  }
  return images
}

/** Shows the queue on the turn it is waiting on; a new list each time, never one grown in place. */
function showQueue(block: TraceBlock, queue: readonly string[]): void {
  const words = queuedWords(queue)
  if (words.length > 0) block.queued = words
  else delete block.queued
}

/**
 * Full-trace blocks from a Claude session file: one block per real checkpoint,
 * reply joined from assistant text, tool_use calls as structured activity.
 *
 * CHECKPOINT IDENTITY comes from the SHARED CheckpointAssigner — the SAME
 * image-aware, noise-skipping, sibling-collapsing rule parseSessionTurns
 * uses — so trace-block.index === TurnRecord.index by construction (the
 * two are no longer independent positional counters). block.id stays the
 * bound message uuid so records-union-trace pairs by real identity.
 */
export function parseClaudeTraceDocument(lines: string[]): {
  blocks: TraceBlock[]
  markers: TraceBoundaryMarker[]
  /**
   * Where each block OPENED, as an index into `lines` (T5 QA 2026-09-07).
   *
   * The finality question is a question about ONE exchange, and answering it
   * from a fixed 256 KB tail was wrong for exactly the turns that need it: on
   * a tool-heavy turn the window held 19 records and reached neither the
   * block's own prompt nor its `stop_reason: end_turn`, so a finished Claude
   * turn read as OPEN forever. Knowing which line an exchange starts on is
   * what lets a caller read that exchange and nothing more.
   *
   * A LINE INDEX, NOT A BYTE OFFSET, because this parser is pure and is
   * handed lines, not bytes — and because measuring the bytes costs: a
   * forward `Buffer.byteLength` prefix over a 142 MB transcript is 1.5 s
   * (measured 2026-09-07), which is not a price every ingest can pay. The
   * caller that owns the bytes (trace.ts) turns the LAST of these into a byte
   * span by summing backwards over that block's own lines, which is O(one
   * exchange).
   *
   * Parallel to `blocks`: `blockLines[i]` opens `blocks[i]`. A sibling
   * collapse does NOT move the start — the exchange begins at its first
   * submission, which is where its records begin.
   */
  blockLines: number[]
} {
  const accumulator = createClaudeTraceAccumulator()
  accumulator.feed(lines)
  return { blocks: accumulator.blocks(), markers: accumulator.markers(), blockLines: accumulator.blockLines() }
}

/** The Claude trace parser as a resumable accumulator — see createClaudeTraceAccumulator. */
export interface ClaudeTraceAccumulator extends TraceBlockAccumulator {
  /** The compact boundaries fed so far, positioned in the checkpoint stream. */
  markers(): TraceBoundaryMarker[]
  /** Where each block opened, as an index into EVERYTHING fed so far — the
   *  line numbering runs across feeds, so a caller holding every line can
   *  still turn the last of these into the tail's byte span. */
  blockLines(): number[]
  /**
   * Everything the fold stands on, to be written down AT ONCE: the lists are
   * the accumulator's own and the next feed changes them. Another accumulator
   * made from what was written goes on from the same line (claude-trace-state.ts).
   */
  state(): ClaudeTraceState
}

/**
 * THE CLAUDE PARSER, RESUMABLE (perf, 2026-10-04).
 *
 * Codex and Pi have had this shape since their parsers were written: feed the
 * lines in any chunking, read the blocks so far, identical to a whole-file
 * parse by construction. Claude's parser was the same single forward fold —
 * one CheckpointAssigner, one open block, one map of pending tool calls, no
 * look-ahead anywhere — but it was only ever offered as a whole-file function,
 * so trace.ts re-ran it over EVERY retained line on every append: "incremental
 * I/O, not incremental parse". On the owner's live card that was a 20 MB,
 * 5,264-line transcript parsed from the top for each poll that saw it grow —
 * 300 to 600 ms of main-thread time per second, measured 2026-10-04, for one
 * subscriber on one card.
 *
 * Nothing about the fold changed here. The state that used to be locals of
 * parseClaudeTraceDocument is the closure's state, `feed` is its loop, and
 * parseClaudeTraceDocument is a single feed of it — so the two cannot
 * diverge, and tests/trace-incremental-ingest.test.ts holds them to that at
 * every possible split point.
 *
 * WITH `from`, the fold goes on from the line another accumulator gave that
 * state at (`state()`), read back from where it was written down: the lists in
 * it are this accumulator's from then on. tests/claude-trace-state.test.ts
 * holds the two to the same blocks at every line of a transcript.
 */
export function createClaudeTraceAccumulator(from?: ClaudeTraceState): ClaudeTraceAccumulator {
  // EVERYTHING THE FOLD REMEMBERS BETWEEN TWO LINES IS DECLARED HERE, and all
  // of it is in `state()` below. A value added here goes there too, and into
  // ClaudeTraceState: an accumulator made from a state without it would go on
  // differently from the one that gave it.
  const blocks: TraceBlock[] = from?.blocks ?? []
  const blockLines: number[] = from?.blockLines ?? []
  const markers: TraceBoundaryMarker[] = from?.markers ?? []
  let current: TraceBlock | null = blocks[blocks.length - 1] ?? null
  const assigner = new CheckpointAssigner(from?.assigner)
  // tool_use id → its call object, for filling results (tool_use_id match).
  const pendingCalls = new Map<string, TraceToolCall>()
  for (const [id, place] of from?.pending ?? []) {
    const call = current?.activity[place]
    if (call !== undefined) pendingCalls.set(id, call)
  }
  // Claude Code's prompt queue, as its records have moved it (claude-queue.ts).
  let queue: readonly string[] = from?.queue ?? []
  // Local slash commands run before the first prompt: they wait for the turn they precede.
  let lead: readonly TraceAddedPrompt[] = from?.lead ?? []
  // The command line the next output record belongs to: only the record right after it.
  let lastCommand: TraceAddedPrompt | null = commandAt(from?.lastCommand ?? null, current, lead)
  // The open block's last message closed its turn: an error after it takes nothing back.
  let answered = from?.answered ?? false
  let at = from?.at ?? -1
  return {
    feed(lines: string[]): void {
      for (const line of lines) {
        at += 1
        const entry = parseLine(line) as ClaudeEntry | null
        if (entry === null || typeof entry.type !== 'string') continue
        const content = entry.message?.content
        const commandBefore = lastCommand
        if (entry.type === 'user' || entry.type === 'assistant' || entry.type === 'system') lastCommand = null
        const step = assigner.feed(entry)
        if (entry.type === 'system' && entry.subtype === 'compact_boundary') {
          const meta = entry.compactMetadata
          markers.push({
            kind: 'compact',
            afterIndex: assigner.assigned,
            ...(typeof meta?.preTokens === 'number' ? { preTokens: meta.preTokens } : {}),
            ...(typeof meta?.postTokens === 'number' ? { postTokens: meta.postTokens } : {})
          })
        }
        if (step !== null) {
          const images = claudeImagesOf(entry)
          if (step.sibling && current !== null) {
            // Same submission — collapse: adopt the continuation identity/prompt,
            // keep the accumulated reply/activity (siblings precede any reply).
            current.id = checkpointIdentity(step.id)
            current.prompt = step.id.prompt
            // Claude writes the words and their pasted images as one more record of the same submission.
            if (images.length > 0) current.images = [...(current.images ?? []), ...images]
            continue
          }
          // A /goal that set a goal is this turn's prompt, not a line in the one before.
          if (step.command === true && commandBefore !== null) {
            if (current?.added?.includes(commandBefore) === true) {
              const rest = current.added.filter((x) => x !== commandBefore)
              if (rest.length > 0) current.added = rest
              else delete current.added
            } else lead = lead.filter((x) => x !== commandBefore)
          }
          // A new turn drains the queue. Whatever a dead session left in line
          // would otherwise wait on this turn for ever; a prompt really still
          // waiting comes back as a delivery.
          queue = []
          if (current !== null) showQueue(current, queue)
          const startedAt = timeMs(entry.timestamp, current?.endedAt ?? 0)
          current = {
            id: checkpointIdentity(step.id),
            index: step.id.index,
            prompt: step.id.prompt,
            ...(images.length > 0 ? { images } : {}),
            reply: '',
            activity: [],
            ...(lead.length > 0 ? { lead: [...lead] } : {}),
            startedAt,
            endedAt: startedAt
          }
          lead = []
          answered = false
          pendingCalls.clear()
          blocks.push(current)
          blockLines.push(at)
          continue
        }
        if (entry.type === 'queue-operation') {
          queue = queueAfter(queue, entry)
          if (current !== null) showQueue(current, queue)
          continue
        }
        // A local slash command stands in the chat where you ran it, and what
        // it printed under it; one that started a turn was a step above.
        const said = commandRecordText(entry)
        const command = said === null ? null : slashCommandOf(said)
        if (command !== null && !command.prompts) {
          const place = current === null
            ? { at: 0, calls: 0, thoughts: 0 }
            : { at: current.reply.length, calls: current.activity.length, thoughts: current.thoughts?.length ?? 0 }
          const ran: TraceAddedPrompt = { ...place, text: commandLine(command), command: true }
          if (current === null) lead = [...lead, ran]
          else current.added = [...(current.added ?? []), ran]
          lastCommand = ran
          continue
        }
        const output = said === null ? null : commandOutputOf(said)
        if (output !== null) {
          if (commandBefore !== null && output.length > 0) {
            const printed: TraceAddedPrompt = { ...commandBefore, output }
            const swap = (list: readonly TraceAddedPrompt[]): TraceAddedPrompt[] => list.map((x) => (x === commandBefore ? printed : x))
            if (current?.added?.includes(commandBefore) === true) current.added = swap(current.added)
            else lead = swap(lead)
          }
          continue
        }
        if (!current) continue
        if (entry.type === 'attachment') {
          const words = deliveredWords(entry.attachment)
          if (words === null) continue
          const added = { at: current.reply.length, calls: current.activity.length, thoughts: current.thoughts?.length ?? 0, text: words }
          current.added = [...(current.added ?? []), added]
          continue
        }
        // tool_result entries arrive as user records with array content.
        if (entry.type === 'user' && Array.isArray(content)) {
          for (const raw of content as ClaudeContentBlock[]) {
            if (raw.type !== 'tool_result' || typeof raw.tool_use_id !== 'string') continue
            const call = pendingCalls.get(raw.tool_use_id)
            if (call && call.result === '') call.result = claudeResultText(raw.content)
          }
          current.endedAt = timeMs(entry.timestamp, current.endedAt)
          continue
        }
        if (entry.type !== 'assistant' || !Array.isArray(content)) continue
        const failed = endedOnModelError(entry)
        if (!failed || !answered) {
          delete current.outcome
          delete current.failure
          if (failed) {
            current.outcome = 'failed'
            current.failure = modelFailureOf(entry)
          }
          answered = entry.message?.stop_reason === 'end_turn'
        }
        const texts: string[] = []
        const block = current
        for (const raw of content as ClaudeContentBlock[]) {
          if (raw.type === 'text' && typeof raw.text === 'string' && raw.text.trim().length > 0) {
            texts.push(raw.text)
          } else if (raw.type === 'thinking' && typeof raw.thinking === 'string' && raw.thinking.trim().length > 0) {
            block.thoughts = [...(block.thoughts ?? []), { at: replyAt(block.reply, texts), calls: block.activity.length, text: head(raw.thinking.trim(), THOUGHT_CHARS) }]
          } else if (
            raw.type === 'tool_use' &&
            typeof raw.name === 'string' &&
            raw.name.trim().length > 0
          ) {
            // Empty-name blocks are SKIPPED — a bare "()" line is worse than
            // nothing (user screenshot evidence).
            const call: TraceToolCall = {
              tool: raw.name.trim(),
              args: claudeToolArgs(raw.input),
              result: '',
              at: replyAt(block.reply, texts)
            }
            block.activity.push(call)
            if (typeof raw.id === 'string') pendingCalls.set(raw.id, call)
          }
        }
        // Each message the agent sends is its own paragraph: a single newline
        // is a soft break in Markdown, and the chat read three messages as one.
        if (texts.length > 0) {
          current.reply = current.reply.length > 0 ? `${current.reply}\n\n${texts.join('\n')}` : texts.join('\n')
        }
        current.endedAt = timeMs(entry.timestamp, current.endedAt)
      }
    },
    blocks: () => blocks,
    markers: () => markers,
    blockLines: () => blockLines,
    state: () => ({
      blocks,
      blockLines,
      markers,
      assigner: assigner.state(),
      pending: pendingPlaces(pendingCalls, current),
      queue: [...queue],
      lead: [...lead],
      lastCommand: placeOfCommand(lastCommand, current, lead),
      answered,
      at
    })
  }
}

/**
 * The calls still waiting for a result, each with its place in the open
 * block's activity: a call waits only while its block is open, and stands
 * there. One that has its result takes no other, so it is left out. In the
 * order of the activity: an id used twice keeps its first place in the map,
 * which says nothing about what the fold does next.
 */
function pendingPlaces(pending: ReadonlyMap<string, TraceToolCall>, open: TraceBlock | null): [string, number][] {
  const places = new Map<TraceToolCall, number>()
  open?.activity.forEach((call, at) => places.set(call, at))
  const waiting: [string, number][] = []
  for (const [id, call] of pending) {
    if (call.result === '') waiting.push([id, places.get(call) ?? -1])
  }
  return waiting.sort((a, b) => a[1] - b[1])
}

/** Where a command line stands, or null for none (and for one no list holds any more: nothing finds it either). */
function placeOfCommand(
  command: TraceAddedPrompt | null,
  open: TraceBlock | null,
  lead: readonly TraceAddedPrompt[]
): ClaudeCommandPlace | null {
  if (command === null) return null
  const added = open?.added?.indexOf(command) ?? -1
  if (added >= 0) return { in: 'added', at: added }
  const led = lead.indexOf(command)
  return led >= 0 ? { in: 'lead', at: led } : null
}

/** The command line standing at a place: the object the lists hold, not a copy of it. */
function commandAt(
  place: ClaudeCommandPlace | null,
  open: TraceBlock | null,
  lead: readonly TraceAddedPrompt[]
): TraceAddedPrompt | null {
  if (place === null) return null
  return (place.in === 'added' ? open?.added?.[place.at] : lead[place.at]) ?? null
}

/** Whole-file compatibility projection; TraceReader keeps the markers too. */
export function parseClaudeTrace(lines: string[]): TraceBlock[] {
  return parseClaudeTraceDocument(lines).blocks
}

/**
 * Whether a line of a Claude transcript, written after the turns were read,
 * leaves every turn record as it stood: no turn opens, none takes a word, a
 * time, an outcome or its end from it, and no compaction is declared.
 *
 * Claude Code keeps writing to a session long after its last message: the
 * stop hooks' summary, the turn's duration, the last prompt, the cost, the
 * mode. Measured 2026-12-25 over 360 transcripts at rest: 358 end on such
 * records, a median 4 KB of them. A reader that kept what it derived
 * (main/kept-turns.ts) asks this of each line written since, instead of
 * reading the whole transcript again to learn that nothing was said.
 *
 * It is a statement about the fold above and about parseSessionTurns, which
 * settles a turn's end, and tests/claude-line-keeps-turns.test.ts holds it to
 * both at every line of its fixtures. What it speaks for is the TURN RECORD:
 * a block's `added` and `queued`, which a delivery and a queue move change,
 * are not in one. A line it cannot read keeps nothing: it could be anything.
 */
export function claudeLineKeepsTurnRecords(line: string): boolean {
  // Blank lines never reach a parser (main/trace.ts · readLines).
  if (line.trim().length === 0) return true
  const entry = parseLine(line) as ClaudeEntry | null
  if (entry === null) return false
  if (typeof entry.type !== 'string') return true
  // A prompt, a tool's result, a stop, the agent's words: all of them are these two.
  if (entry.type === 'user' || entry.type === 'assistant') return false
  if (entry.type === 'system' && entry.subtype === 'compact_boundary') return false
  // A local command's record can set a goal, and the record after it open a turn.
  return commandRecordText(entry) === null
}

// ---- Codex rollout trace ----

interface CodexRecord {
  type?: string
  timestamp?: string
  payload?: {
    type?: string
    role?: string
    name?: string
    message?: string
    phase?: string
    session_id?: string
    cwd?: string
    timestamp?: string
    call_id?: string
    arguments?: string
    input?: string
    output?: unknown
    /** New rollout format (codex-cli ≥ ~0.147): completed conversation items. */
    item?: { type?: string; content?: unknown; phase?: string }
    /** A response_item message's content blocks. */
    content?: unknown
    /** `task_complete` carries the closing reply verbatim. */
    last_agent_message?: string
    /**
     * session_meta of a CONTINUATION rollout (codex-cli paginated history):
     * this file carries on from the first `end_byte_offset` bytes of an
     * earlier rollout of the same thread. Written when a backtrack (Esc-Esc
     * edit) drops the tail of the conversation — see main/codex-lineage.ts.
     */
    history_base?: unknown
  }
}

export interface CodexSessionMeta {
  sessionId: string
  cwd: string
  timestampMs: number
}

/** Where a continuation rollout's history starts: a prefix of another file. */
export interface CodexHistoryBase {
  threadId: string
  /** Codex's own ordinal of the first record NOT carried over. */
  endOrdinalExclusive: number
  /** Bytes of the base rollout this one carries on from. */
  endByteOffset: number
}

/** The history_base of a session_meta line, or null for an ordinary rollout. */
export function parseCodexHistoryBase(line: string): CodexHistoryBase | null {
  const record = parseLine(line) as CodexRecord | null
  if (!record || record.type !== 'session_meta') return null
  const base = record.payload?.history_base as Record<string, unknown> | null | undefined
  if (!base || typeof base !== 'object') return null
  const { thread_id: threadId, end_ordinal_exclusive: ordinal, end_byte_offset: bytes } = base
  if (typeof threadId !== 'string' || threadId.length === 0) return null
  if (!Number.isSafeInteger(ordinal) || (ordinal as number) < 0) return null
  if (!Number.isSafeInteger(bytes) || (bytes as number) < 0) return null
  return {
    threadId,
    endOrdinalExclusive: ordinal as number,
    endByteOffset: bytes as number
  }
}

/** The binder's key: rollout line 1 is {type:'session_meta', payload:{...}}. */
export function parseCodexSessionMeta(line: string): CodexSessionMeta | null {
  const record = parseLine(line) as CodexRecord | null
  if (!record || record.type !== 'session_meta') return null
  const payload = record.payload
  if (!payload || typeof payload.session_id !== 'string' || typeof payload.cwd !== 'string') {
    return null
  }
  return {
    sessionId: payload.session_id,
    cwd: payload.cwd,
    timestampMs: timeMs(payload.timestamp ?? record.timestamp, 0)
  }
}

/** response_item payload types that are conversation noise, not activity. */
const CODEX_SILENT_ITEMS = new Set(['message', 'reasoning'])

const CODEX_USER_GOAL = '<codex_internal_context source="user_goal">'
const CODEX_GOAL_SET_RE = /User set the goal: "([\s\S]*?)"\s*(?:\n|<\/codex_internal_context>|$)/

/**
 * The objective of a goal you set with /goal, from the user message codex
 * writes for it (measured on real rollouts, 2026-11): it carries no
 * `user_message` event, then the turn it starts runs on. Null for anything
 * else, a goal's status change included.
 */
function codexGoalOf(payload: CodexRecord['payload']): string | null {
  if (payload?.type !== 'message' || payload.role !== 'user' || !Array.isArray(payload.content)) return null
  const text = (payload.content as Array<{ text?: unknown }>).map((c) => (typeof c?.text === 'string' ? c.text : '')).join('\n')
  if (!text.trimStart().startsWith(CODEX_USER_GOAL)) return null
  const objective = CODEX_GOAL_SET_RE.exec(text)?.[1]?.trim()
  return objective === undefined || objective.length === 0 ? null : objective
}

/** A resumable trace parser: feed rollout/session lines in any chunking and
 *  read the blocks so far — identical to a whole-file parse by construction
 *  (the whole-file parsers below are single-feed uses of these). */
export interface TraceBlockAccumulator {
  feed(lines: string[]): void
  blocks(): TraceBlock[]
}

/** Joined text of a new-format item's content blocks. Codex writes the type
 *  tag as 'text' on UserMessage items and 'Text' on AgentMessage items
 *  (verified on real 0.147 rollouts) — accept both. */
function codexItemText(content: unknown): string | null {
  if (!Array.isArray(content)) return null
  return (content as Array<{ type?: string; text?: string }>)
    .filter((c) => typeof c.type === 'string' && c.type.toLowerCase() === 'text' && typeof c.text === 'string')
    .map((c) => c.text as string)
    .join('\n')
}

/**
 * Streaming Codex rollout parser. A user prompt opens a block, the agent
 * reply closes it (final_answer phase wins, else the last one), non-message
 * response_items render as activity lines. Block identity is
 * `<session_id>:p<ordinal>` — namespaced by the rollout's own session_id so
 * a TurnRecord.uuid can never collide across sessions (a bare positional
 * 'p<N>' would defeat the uuid carryover guard on rebind).
 *
 * BOTH rollout generations are read (verified against the real corpus under
 * ~/.codex/sessions, 851 old / 12 new / 7 transitional files):
 *  - old:  event_msg `user_message` / `agent_message` events;
 *  - new (codex-cli ≥ ~0.147): event_msg `item_completed` whose item.type is
 *    'UserMessage' / 'AgentMessage' — the old events are gone entirely.
 *    Transitional builds emit item_completed only for 'Plan' items, so the
 *    two prompt shapes never co-occur and cannot double-open a block.
 *
 * FINALITY: `task_complete` is codex's own end-of-turn marker — present in
 * both generations, written once per completed turn with the closing reply
 * as `last_agent_message`. An interrupted turn writes `turn_aborted`
 * instead — ALSO terminal evidence (final, outcome 'interrupted'): the turn
 * ended, unsuccessfully, and a dispatch waiting on it must not strand until
 * the sweep. Either marker lets the TAIL block claim final; everything else
 * waits for the next-user boundary in turnRecordsOf.
 *
 * CONTINUATIONS (Codex backtrack, 2026-11-13). A rollout whose session_meta
 * carries `history_base` continues a PREFIX of an earlier rollout of the same
 * thread; main/codex-lineage.ts feeds that prefix in first, so numbering runs
 * on. The blocks the continuation itself opens are namespaced by an explicit
 * BRANCH KEY the caller derives from the rollout's own name
 * (`<thread>:<branch>:p<N>`): the base rollout still holds the exchanges the
 * backtrack dropped, under the very same `p<N>`, and one identity must never
 * name two exchanges — not even two continuations born in the same
 * millisecond. Blocks carried in from the prefix keep the identities their
 * own file gave them. Only the FIRST session_meta owns the namespace.
 */
export interface CodexTraceAccumulator extends TraceBlockAccumulator {
  /** Called by the file reader before feeding each verified base/file segment. */
  startFile(branch: string | null): void
}

export function createCodexTraceAccumulator(): CodexTraceAccumulator {
  const blocks: TraceBlock[] = []
  let current: TraceBlock | null = null
  let sawFinal = false
  let sessionId: string | null = null
  let branch: string | null = null
  /** Each explicitly started file has one header, supplied by the reader. */
  let headerSeen = false
  const codexPending = new Map<string, TraceToolCall>()
  // Typed prompts so far: their `p<N>` stays what it was before a /goal turn
  // could open a block of its own (`g<N>`), so no identity already handed out moves.
  let typed = 0

  const open = (prompt: string, at: number, goal = false): void => {
    const namespace = `${sessionId ?? 'session'}${branch === null ? '' : `:${branch}`}`
    if (!goal) typed += 1
    current = {
      id: goal ? `${namespace}:g${blocks.length + 1}` : `${namespace}:p${typed}`,
      index: blocks.length + 1,
      prompt,
      reply: '',
      activity: [],
      startedAt: at,
      endedAt: at
    }
    sawFinal = false
    blocks.push(current)
  }

  const reply = (text: string, phase: string | undefined, at: number): void => {
    if (current === null) return
    if (!sawFinal || phase === 'final_answer') {
      current.reply = text
      if (phase === 'final_answer') sawFinal = true
    }
    // A reply arriving REOPENS a block: whatever finality (and terminal
    // outcome) it had earned no longer describes the tail of the exchange
    // (parity with the Claude accumulator's latest-assistant-entry rule).
    delete current.final
    delete current.outcome
    current.endedAt = at
  }

  const feedLine = (line: string): void => {
    const record = parseLine(line) as CodexRecord | null
    if (!record || !record.payload) return
    const at = timeMs(record.timestamp, current?.endedAt ?? 0)
    const payload = record.payload
    if (record.type === 'session_meta' && typeof payload.session_id === 'string') {
      // The FIRST session_meta is the header; any later one is a foreign
      // record and must never rewrite the namespace (review #2).
      if (!headerSeen) {
        headerSeen = true
        sessionId = payload.session_id
      }
      return
    }
    if (record.type === 'event_msg' && payload.type === 'user_message') {
      if (typeof payload.message === 'string') open(payload.message, at)
      return
    }
    // A goal set with /goal starts a turn with no prompt event: it opens its own block.
    if (record.type === 'response_item') {
      const goal = codexGoalOf(payload)
      if (goal !== null) {
        open(`/goal ${goal}`, at, true)
        return
      }
    }
    if (record.type === 'event_msg' && payload.type === 'item_completed') {
      const item = payload.item
      if (item?.type === 'UserMessage') {
        const prompt = codexItemText(item.content)
        if (prompt !== null && !prompt.trimStart().startsWith(CODEX_USER_GOAL)) open(prompt, at)
      } else if (item?.type === 'AgentMessage') {
        const text = codexItemText(item.content)
        if (text !== null) reply(text, item.phase, at)
      }
      return
    }
    if (!current) return
    if (record.type === 'event_msg' && payload.type === 'agent_message') {
      if (typeof payload.message === 'string') reply(payload.message, payload.phase, at)
      else current.endedAt = at
      return
    }
    if (record.type === 'event_msg' && payload.type === 'task_complete') {
      // The turn ended and codex said so — a FINALITY marker and nothing
      // more. It must NOT move endedAt when a reply event landed: the
      // previous derivation ignored this event entirely, so the block's
      // endedAt is the last agent message's timestamp, and the stored
      // ledger rows built on that are ground truth (the event lands
      // 100-500ms after the reply; adopting its clock drifted 12/163 real
      // agents on rebuild). The event also carries the closing reply
      // verbatim — used only when no reply event landed at all (truncated
      // reads, transitional formats), where the old parser had nothing
      // either. In THAT fallback there is no prior-derivation ground truth
      // to preserve — endedAt still sat at the prompt time, fabricating a
      // zero-duration completed turn (Sol r3 P2) — so the task_complete
      // timestamp, the only closing clock the file holds, becomes endedAt.
      if (current.reply === '' && typeof payload.last_agent_message === 'string') {
        current.reply = payload.last_agent_message
        current.endedAt = at
      }
      current.final = true
      delete current.outcome
      return
    }
    if (record.type === 'event_msg' && payload.type === 'turn_aborted') {
      // Codex's own record that the turn was cut short — positive TERMINAL
      // evidence, not quiet (Sol r3 P1: discarding it stranded the dispatch
      // until the ten-minute sweep). The turn ended, unsuccessfully: final,
      // with the outcome named. Like task_complete, the marker never moves a
      // clock that prior reply/tool activity supplied — the previous
      // derivation ignored the event entirely, so the stored ledger rows
      // built on those clocks are ground truth. But a prompt aborted before
      // ANY activity landed has no clock at all: endedAt still equals the
      // prompt time, and closing there fabricated a zero-duration
      // interrupted turn (Sol r4 P2). In that shape the abort marker is the
      // only closing clock the file holds — the task_complete fallback's
      // exact twin — so its timestamp becomes endedAt.
      if (current.endedAt === current.startedAt) current.endedAt = at
      current.final = true
      current.outcome = 'interrupted'
      return
    }
    if (record.type === 'response_item' && payload.type && !CODEX_SILENT_ITEMS.has(payload.type)) {
      // Tool call open: function_call {name, arguments} / custom_tool_call
      // {name, input}; outputs match back by call_id.
      if (payload.type === 'function_call' || payload.type === 'custom_tool_call') {
        const tool = (payload.name ?? '').trim() || payload.type
        const args = head(payload.arguments ?? payload.input ?? '', ACTIVITY_ARG_CHARS)
        const call: TraceToolCall = { tool, args, result: '' }
        current.activity.push(call)
        if (typeof payload.call_id === 'string') codexPending.set(payload.call_id, call)
      } else if (
        payload.type === 'function_call_output' ||
        payload.type === 'custom_tool_call_output'
      ) {
        const call =
          typeof payload.call_id === 'string' ? codexPending.get(payload.call_id) : undefined
        if (call && call.result === '') call.result = codexOutputText(payload.output)
      } else {
        current.activity.push({ tool: payload.type, args: payload.name ?? '', result: '' })
      }
      current.endedAt = at
    }
  }

  return {
    startFile(nextBranch: string | null): void {
      branch = nextBranch
      headerSeen = false
    },
    feed(lines: string[]): void {
      for (const line of lines) feedLine(line)
    },
    blocks(): TraceBlock[] {
      return blocks
    }
  }
}

/** Whole-rollout parse — a single feed of the accumulator, so incremental
 *  and whole-file parsing cannot diverge. */
export function parseCodexTrace(lines: string[]): TraceBlock[] {
  const accumulator = createCodexTraceAccumulator()
  accumulator.feed(lines)
  return accumulator.blocks()
}

/** Text head of a codex output (string, or [{type:'input_text', text}]). */
function codexOutputText(output: unknown): string {
  if (typeof output === 'string') return head(output, ACTIVITY_RESULT_CHARS)
  if (Array.isArray(output)) {
    const texts = (output as Array<{ text?: string }>)
      .filter((c) => typeof c.text === 'string')
      .map((c) => c.text as string)
    return head(texts.join(''), ACTIVITY_RESULT_CHARS)
  }
  return ''
}

// ---- Pi session trace ----

interface PiContentBlock {
  type?: string
  text?: string
  name?: string
  id?: string
  arguments?: unknown
}

interface PiMessage {
  role?: string
  content?: unknown
  timestamp?: number
  toolCallId?: string
  /** Assistant messages carry the model's stop reason ('stop' | 'toolUse' |
   *  'aborted' | 'error' | 'length' — verified on real pi session files). */
  stopReason?: string
}

interface PiEntry {
  type?: string
  id?: string
  parentId?: string | null
  timestamp?: string
  message?: PiMessage
}

function piEntryTime(entry: PiEntry, fallback: number): number {
  if (typeof entry.message?.timestamp === 'number' && Number.isFinite(entry.message.timestamp)) {
    return entry.message.timestamp
  }
  return timeMs(entry.timestamp, fallback)
}

function piText(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return (content as PiContentBlock[])
    .filter((block) => block.type === 'text' && typeof block.text === 'string')
    .map((block) => block.text as string)
    .join('\n')
}

/**
 * Pi stores a tree in one JSONL file. Follow the last context-bearing leaf to
 * the root so `/tree` branch switches expose only the active conversation,
 * not abandoned sibling branches.
 */
function activePiEntries(entries: readonly PiEntry[]): PiEntry[] {
  const byId = new Map(entries.map((entry) => [entry.id as string, entry]))
  const leaf = [...entries].reverse().find((entry) =>
    entry.type === 'message' || entry.type === 'compaction' || entry.type === 'branch_summary' ||
    entry.type === 'custom_message'
  )
  if (!leaf) return []
  const branch: PiEntry[] = []
  const seen = new Set<string>()
  let current: PiEntry | undefined = leaf
  while (current?.id && !seen.has(current.id)) {
    seen.add(current.id)
    branch.push(current)
    current = typeof current.parentId === 'string' ? byId.get(current.parentId) : undefined
  }
  return branch.reverse()
}

/**
 * Streaming builder over ONE active branch: feed branch entries in order and
 * read the blocks so far. The extracted loop body of the old buildPiBlocks,
 * so the incremental accumulator (extend-the-suffix) and the full rebuild
 * (branch switch) run the SAME code and cannot diverge.
 */
interface PiBlockBuilder {
  add(entry: PiEntry): void
  blocks(): TraceBlock[]
}

function createPiBlockBuilder(): PiBlockBuilder {
  const blocks: TraceBlock[] = []
  const pending = new Map<string, TraceToolCall>()
  let current: TraceBlock | null = null
  const add = (entry: PiEntry): void => {
    if (entry.type !== 'message' || !entry.message) return
    const message = entry.message
    const at = piEntryTime(entry, current?.endedAt ?? 0)
    if (message.role === 'user') {
      const prompt = piText(message.content)
      if (prompt.length === 0) return
      current = {
        id: entry.id as string,
        index: blocks.length + 1,
        prompt,
        reply: '',
        activity: [],
        startedAt: at,
        endedAt: at
      }
      pending.clear()
      blocks.push(current)
      return
    }
    if (!current) return
    if (message.role === 'assistant' && Array.isArray(message.content)) {
      const texts: string[] = []
      for (const block of message.content as PiContentBlock[]) {
        if (block.type === 'text' && typeof block.text === 'string' && block.text.trim()) {
          texts.push(block.text)
        } else if (block.type === 'toolCall' && typeof block.name === 'string' && block.name.trim()) {
          const call: TraceToolCall = {
            tool: block.name.trim(),
            args: claudeToolArgs(block.arguments),
            result: '',
            at: replyAt(current.reply, texts)
          }
          current.activity.push(call)
          if (typeof block.id === 'string') pending.set(block.id, call)
        }
      }
      if (texts.length > 0) {
        const text = texts.join('\n')
        current.reply = current.reply ? `${current.reply}\n\n${text}` : text
      }
      // FINALITY tracks the LATEST assistant message's stopReason, exactly
      // like Claude's stop_reason rule (verified on real session files):
      //  - 'stop'    — pi's own end-of-turn marker: final, successful
      //                (outcome absent = done);
      //  - 'toolUse' — more of this turn is coming: open;
      //  - 'aborted' — the turn was cut short: TERMINAL, 'interrupted';
      //  - 'error'   — the model errored out: TERMINAL, 'failed';
      //  - 'length'  — the context/output limit cut the turn: TERMINAL,
      //                'failed' — the turn ENDED, unsuccessfully. Quiet
      //                stays non-terminal everywhere, but a native
      //                abort/error/length marker IS positive evidence the
      //                exchange is over (Sol r3 P1: treating it as
      //                non-final stranded dispatches until the sweep).
      if (message.stopReason === 'stop') {
        current.final = true
        delete current.outcome
      } else if (message.stopReason === 'aborted') {
        current.final = true
        current.outcome = 'interrupted'
      } else if (message.stopReason === 'error' || message.stopReason === 'length') {
        current.final = true
        current.outcome = 'failed'
      } else {
        delete current.final
        delete current.outcome
      }
      current.endedAt = at
      return
    }
    if (message.role === 'toolResult' && typeof message.toolCallId === 'string') {
      const call = pending.get(message.toolCallId)
      if (call && call.result === '') call.result = claudeResultText(message.content)
      current.endedAt = at
    }
  }
  return { add, blocks: () => blocks }
}

/** Active-branch blocks from already-parsed pi entries (full walk). */
function buildPiBlocks(entries: readonly PiEntry[]): TraceBlock[] {
  const builder = createPiBlockBuilder()
  for (const entry of activePiEntries(entries)) builder.add(entry)
  return builder.blocks()
}

/** Entry types that can be the active-branch leaf (mirrors activePiEntries). */
const PI_LEAF_TYPES = new Set(['message', 'compaction', 'branch_summary', 'custom_message'])

/** Parse-work counters for the incremental gate (tests/pi-incremental.test.ts):
 *  the eval instrument that keeps Pi observation from regressing to O(total). */
export interface PiTraceStats {
  /** Entries pushed through the block builder since construction. */
  entriesWalked: number
  /** Branch switches paid as full branch rebuilds — the explicit exception. */
  fullRebuilds: number
}

/** A Pi accumulator additionally exposes its parse-work counters. */
export interface PiTraceAccumulator extends TraceBlockAccumulator {
  stats(): PiTraceStats
}

/**
 * Streaming Pi session parser. Pi stores a TREE, and the active branch is
 * derived from the LAST context-bearing leaf backwards — a new entry can
 * re-root the whole visible conversation. Observation is INCREMENTAL in the
 * common case (Sol r3 P1 — I3 promises cost independent of history size,
 * not merely O(Δ) disk reads): an appended entry whose parent IS the
 * current leaf extends the active branch, so it is fed straight into the
 * retained block builder — O(1) per entry, O(suffix) per feed.
 *
 * THE EXPLICIT EXCEPTION: a context-bearing entry whose parent is NOT the
 * current leaf re-roots the branch (a `/tree` switch, a rewind resume, an
 * adopted mid-tree fork). The old branch suffix cannot be un-fed from a
 * streaming builder, so this pays one full branch rebuild — O(entries) —
 * and is counted in stats().fullRebuilds. Branch switches are human-rate
 * events; appends are token-rate, and only appends are on the hot path.
 * All entries stay retained (parsed, not bytes) precisely so the rebuild
 * needs no re-read.
 */
export function createPiTraceAccumulator(): PiTraceAccumulator {
  const entries: PiEntry[] = []
  const known = new Set<string>()
  let builder = createPiBlockBuilder()
  /** Id of the current active-branch leaf the builder is synced to. */
  let leafId: string | null = null
  let entriesWalked = 0
  let fullRebuilds = 0

  const rebuild = (): void => {
    builder = createPiBlockBuilder()
    for (const entry of activePiEntries(entries)) {
      entriesWalked += 1
      builder.add(entry)
    }
    fullRebuilds += 1
  }

  const feedEntry = (entry: PiEntry): void => {
    entries.push(entry)
    if (typeof entry.type !== 'string' || !PI_LEAF_TYPES.has(entry.type)) {
      // Not a context-bearing entry: it cannot be the leaf and is not part
      // of any branch walk until something parents onto it (which the
      // extend check below then sees as a re-root).
      known.add(entry.id as string)
      return
    }
    const parent = typeof entry.parentId === 'string' ? entry.parentId : null
    const extendsBranch =
      leafId !== null ? parent === leafId : parent === null || !known.has(parent)
    known.add(entry.id as string)
    leafId = entry.id as string
    if (extendsBranch) {
      entriesWalked += 1
      builder.add(entry)
      return
    }
    rebuild()
  }

  return {
    feed(lines: string[]): void {
      for (const line of lines) {
        const entry = parseLine(line) as PiEntry | null
        if (entry !== null && typeof entry.id === 'string') feedEntry(entry)
      }
    },
    blocks(): TraceBlock[] {
      return builder.blocks()
    },
    stats(): PiTraceStats {
      return { entriesWalked, fullRebuilds }
    }
  }
}

/** Active-branch transcript blocks from Pi's cwd-scoped JSONL session —
 *  a single feed of the accumulator, so the two paths cannot diverge. */
export function parsePiTrace(lines: string[]): TraceBlock[] {
  const accumulator = createPiTraceAccumulator()
  accumulator.feed(lines)
  return accumulator.blocks()
}

// ---- cheap identity+title listing (fan / timeline full range) ----

/** A boundary event on the checkpoint rail. 'compact' is parsed from the
 * session file itself; 'clear' is a lineage segment boundary emitted by the
 * trace reader (a /clear starts a new FILE — nothing marks it in-file). */
export interface TraceBoundaryMarker {
  kind: 'compact' | 'clear' | 'rewind'
  /** Checkpoint ordinal the boundary sits AFTER (0 = before the first). */
  afterIndex: number
  /** compact_metadata when the boundary record carries it. */
  preTokens?: number
  postTokens?: number
  /**
   * Session id the previous lineage segment ran on. On a 'clear' marker, and
   * on the root 'compact' of a rotation-born file (an auto-compact starts a
   * NEW file whose own ◆ IS the segment boundary — no duplicate ⇥ beside it).
   */
  previousSessionId?: string
  /** 'rewind' only: checkpoint the agent was rewound TO. */
  toIndex?: number
}

/**
 * Compact markers from ONE session file: feed every entry through the SHARED
 * CheckpointAssigner so afterIndex matches rail ordinals BY CONSTRUCTION
 * (the same identity rule that keeps trace-block.index === TurnRecord.index),
 * and record each compact_boundary system entry where it lands.
 */
export function compactMarkersOf(lines: string[]): TraceBoundaryMarker[] {
  const markers: TraceBoundaryMarker[] = []
  const assigner = new CheckpointAssigner()
  for (const line of lines) {
    // Assistant/tool-result lines dominate large sessions and can carry tens of
    // kilobytes each. Neither can move the checkpoint assigner or add a compact
    // marker, so reject them before JSON.parse.
    if (!/"type"\s*:\s*"user"/.test(line) && !line.includes('compact_boundary')) continue
    const entry = parseLine(line) as (ClaudeEntry & {
      subtype?: string
      compactMetadata?: { preTokens?: number; postTokens?: number }
    }) | null
    if (entry === null || typeof entry.type !== 'string') continue
    assigner.feed(entry)
    if (entry.type === 'system' && entry.subtype === 'compact_boundary') {
      const meta = entry.compactMetadata
      markers.push({
        kind: 'compact',
        afterIndex: assigner.assigned,
        ...(typeof meta?.preTokens === 'number' ? { preTokens: meta.preTokens } : {}),
        ...(typeof meta?.postTokens === 'number' ? { postTokens: meta.postTokens } : {})
      })
    }
  }
  return markers
}

/** A lightweight trace listing entry — identity + a display title/snippet. */
export interface TraceIndexEntry {
  index: number
  title: string
  /**
   * The block's stable identity (TraceBlock.id — the prompt entry's message
   * uuid). This is the join key that survives compaction renumbering: after a
   * /compact the ledger continues its indices while the trace restarts at T1
   * (checkpoint-session-alignment), so any consumer pairing records to rows
   * needs the uuid, not the number. Optional so listings from an older remote
   * server still typecheck; consumers fall back to index pairing when absent.
   */
  id?: string
}

/** Cursor for the cheap identity/title listing. Omitted returns the full index. */
export interface TraceIndexRequest {
  /** Return only identities newer than this checkpoint. */
  afterIndex?: number
}

/** Snippet length for index titles (one row in the fan). */
const INDEX_TITLE_CHARS = 80

/**
 * Identity + title listing over parsed blocks: the fan/timeline spans the
 * WHOLE trace (T1..N incl. identities below the record cap) without paying
 * for full bodies. Title = first non-empty prompt line, head-capped.
 */
export function traceIndexOf(blocks: readonly TraceBlock[]): TraceIndexEntry[] {
  return blocks.map((block) => {
    const line = block.prompt.split('\n').find((l) => l.trim().length > 0)?.trim() ?? ''
    return {
      index: block.index,
      id: block.id,
      title: line.length > 0 ? head(line, INDEX_TITLE_CHARS) : '(empty prompt)'
    }
  })
}

// ---- identity-keyed paging (review BLOCK 2: never array positions) ----

export interface TracePageRequest {
  /** The `limit` blocks OLDER than this TraceBlock.index (scroll-up). */
  beforeIndex?: number
  /** The `limit` blocks NEWER than this TraceBlock.index. */
  afterIndex?: number
  /** Window centered on this TraceBlock.index (checkpoint click). */
  aroundIndex?: number
  /** Window size; default 20. */
  limit?: number
}

export interface TracePage {
  blocks: TraceBlock[]
  /** Full trace length — sizes the transcript virtualizer. */
  total: number
}

const TRACE_PAGE_DEFAULT_LIMIT = 20

/**
 * Window a trace by block IDENTITY (TraceBlock.index), never array offsets:
 * identities survive caps and non-contiguous histories. End windows come
 * back SHORT rather than shifted, so virtualizers never get duplicates.
 */
export function pageTraceBlocks(blocks: TraceBlock[], request: TracePageRequest = {}): TracePage {
  const count = blocks.length
  // total is the CEILING IDENTITY (last block's index), not the array length:
  // the fan/timeline spans floor..ceiling by real identity so Conductor's
  // past-cap span works without clamping to the record count.
  const total = count === 0 ? 0 : blocks[count - 1].index
  const limit = Math.max(1, request.limit ?? TRACE_PAGE_DEFAULT_LIMIT)
  if (count === 0) return { blocks: [], total: 0 }

  if (request.beforeIndex !== undefined) {
    const older = blocks.filter((b) => b.index < (request.beforeIndex as number))
    return { blocks: older.slice(Math.max(0, older.length - limit)), total }
  }
  if (request.afterIndex !== undefined) {
    const newer = blocks.filter((b) => b.index > (request.afterIndex as number))
    return { blocks: newer.slice(0, limit), total }
  }
  if (request.aroundIndex !== undefined) {
    const at = blocks.findIndex((b) => b.index === request.aroundIndex)
    if (at >= 0) {
      const start = Math.max(0, Math.min(at - Math.floor((limit - 1) / 2), count - limit))
      return { blocks: blocks.slice(start, start + limit), total }
    }
    // Unknown checkpoint → tail fallback.
  }
  return { blocks: blocks.slice(Math.max(0, count - limit)), total }
}

// ---- harness session → TurnRecord derivation (harness-integration-contract) ----
//
// The durable turn history (endpoint rail titles, card pager) is derived from
// the SAME trace blocks the checkpoint rail reads, so TurnRecord.index ===
// TraceBlock.index BY CONSTRUCTION for every harness — the phantom-offset
// class cannot re-enter through a second parser.

/** Longest reply text carried into a TurnRecord (parity with session-turns). */
const MAX_TURN_REPLY_CHARS = 4000

/** Trace blocks → TurnRecords: same identity, prompt, reply, timestamps.
 *
 * FINALITY (Sol round-2 P0 — a file-backed dispatch must be closable): every
 * NON-TAIL record is final, because a later user prompt in an append-only
 * file is positive evidence the earlier exchange ended (the same next-user
 * rule the Claude accumulator applies). The TAIL record claims final only
 * from a marker the harness itself wrote (TraceBlock.final — codex
 * `task_complete`/`turn_aborted`, pi's terminal stopReasons); a tail
 * mid-stream stays open. An unsuccessful terminal marker (block.outcome)
 * rides along on final records only — outcome without finality would be a
 * verdict on an exchange still running. */
export function turnRecordsOf(blocks: TraceBlock[]): TurnRecord[] {
  const tail = blocks.length - 1
  return blocks.map((block, at) => turnRecordOf(block, at === tail))
}

/** One block's TurnRecord projection — `tail` says whether it currently sits
 *  at the end of the history (positional finality applies to everything
 *  else). Extracted from turnRecordsOf so the delta path below can project a
 *  SUFFIX without mapping the whole array. */
function turnRecordOf(block: TraceBlock, tail: boolean): TurnRecord {
  const final = !tail || block.final === true
  return {
    index: block.index,
    prompt: block.prompt,
    reply: block.reply.slice(0, MAX_TURN_REPLY_CHARS),
    uuid: block.id,
    startedAt: block.startedAt,
    endedAt: block.endedAt,
    ...(final ? { final: true } : {}),
    ...(final && block.outcome !== undefined ? { outcome: block.outcome } : {}),
    ...(final && block.failure !== undefined ? { failure: block.failure } : {})
  }
}

/** Field equality over everything a parser-derived TurnRecord carries — the
 *  delta cursor's change detector. Trace blocks are extended in place by the
 *  streaming parsers, so (unlike the Claude accumulator's replaced records)
 *  reference identity cannot stand in for it. */
function sameTurnRecord(a: TurnRecord, b: TurnRecord): boolean {
  return (
    a.index === b.index &&
    a.uuid === b.uuid &&
    a.prompt === b.prompt &&
    a.reply === b.reply &&
    a.startedAt === b.startedAt &&
    a.endedAt === b.endedAt &&
    a.final === b.final &&
    a.outcome === b.outcome
  )
}

/** A TraceBlockAccumulator wrapped as the SessionTurnAccumulator shape
 *  SessionTurnSync resumes — records() re-derives finality positionally, so
 *  a block that stops being the tail becomes final exactly on the feed that
 *  brought the next prompt.
 *
 *  takeDelta (Sol r4 P1) rides the same invariant the parsers guarantee: a
 *  NON-TAIL block never changes again (Codex's late tool outputs touch only
 *  `activity`, which no TurnRecord field reads), so the change since the
 *  last take is the tail plus whatever appended — projected as a SUFFIX,
 *  O(delta). The one exception is Pi's branch-switch rebuild, which swaps
 *  the builder and with it the identity of the blocks() array; a changed
 *  array is the 'reset' signal (Codex and the linear Pi path keep one array
 *  for the accumulator's lifetime). */
export function turnAccumulatorOver(blockAccumulator: TraceBlockAccumulator): SessionTurnAccumulator {
  /** takeDelta cursor: blocks projected by the last take… */
  let emittedCount = 0
  /** …the tail record exactly as it was handed out… */
  let emittedTail: TurnRecord | undefined
  /** …and the blocks() array it was projected from (rebuild detection). */
  let emittedBlocks: TraceBlock[] | undefined

  return {
    feed: (lines) => blockAccumulator.feed(lines),
    records: () => turnRecordsOf(blockAccumulator.blocks()),
    takeDelta(): HistoryDelta {
      const blocks = blockAccumulator.blocks()
      const count = blocks.length
      if (emittedBlocks !== undefined && blocks !== emittedBlocks) {
        // A rebuilt branch re-wrote history at arbitrary depth — nothing
        // previously emitted can be trusted, so the consumer re-projects.
        emittedBlocks = blocks
        emittedCount = count
        emittedTail = count > 0 ? turnRecordOf(blocks[count - 1], true) : undefined
        return { kind: 'reset' }
      }
      emittedBlocks = blocks
      // The last emitted record, projected for its CURRENT position — when
      // blocks appended behind it, positional finality lands here (the same
      // rule turnRecordsOf applies), which is exactly the rewrite the delta
      // must carry. A stale tail goes out ALONE (partial advance, see
      // HistoryDelta): queued appends follow on the immediate next take.
      const prior =
        emittedCount > 0 ? turnRecordOf(blocks[emittedCount - 1], emittedCount === count) : undefined
      if (prior !== undefined && emittedTail !== undefined && !sameTurnRecord(prior, emittedTail)) {
        emittedTail = prior
        return { kind: 'tail', record: prior }
      }
      const records = blocks
        .slice(emittedCount)
        .map((block, at, span) => turnRecordOf(block, at === span.length - 1))
      emittedCount = count
      if (records.length > 0) emittedTail = records[records.length - 1]
      return { kind: 'append', records }
    }
  }
}

/** Codex rollout JSONL → durable turn history (resumable: O(Δ) reconcile). */
export const parseCodexTurns: StreamingTurnParser = Object.assign(
  function parseCodexTurns(lines: string[]): TurnRecord[] {
    return turnRecordsOf(parseCodexTrace(lines))
  },
  { createAccumulator: () => turnAccumulatorOver(createCodexTraceAccumulator()) }
)

/** Pi session JSONL (active branch) → durable turn history (resumable). */
export const parsePiTurns: StreamingTurnParser = Object.assign(
  function parsePiTurns(lines: string[]): TurnRecord[] {
    return turnRecordsOf(parsePiTrace(lines))
  },
  { createAccumulator: () => turnAccumulatorOver(createPiTraceAccumulator()) }
)
