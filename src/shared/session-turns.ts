// Session-file turn derivation, pure parts.
//
// For terminals bound to a Claude session id, the session JSONL under
// ~/.claude/projects is the SOURCE OF TRUTH for TurnRecords: index = real
// position of each user message, prompt/reply = exact session text,
// timestamps from session entries. PTY scraping remains only for the live
// phase and for agents without a session file. Reconciling against the file
// also handles truncation — after /rewind the rewound turns disappear.

import { endedOnModelError, modelFailureOf, type ModelErrorEntry } from './claude-failure'
import { createTurnInputsProof, type TurnInputs, type TurnInputsProofState } from './turn-inputs'
import type { TurnRecord } from './turn'

/** Longest reply text carried into a TurnRecord (head kept). */
const MAX_REPLY_CHARS = 4000

export const INTERRUPTED = '[Request interrupted'
/**
 * Claude's row for a stopped turn is these words and no more (69 of 69 in this machine's sessions, 2026-12-25);
 * a person who pastes the line and asks about it has said something.
 */
const INTERRUPTED_ROW = /^\s*\[Request interrupted by user[^\]\n]*\]\s*$/i
export const isInterruptRow = (text: string): boolean => INTERRUPTED_ROW.test(text)

/** A slash command as Claude Code writes it into its session file. */
export interface SlashCommand {
  /** Without the slash: 'goal', 'compact', 'code-review'. */
  name: string
  args: string
  /**
   * It asks the model for a turn, so it is an exchange like any prompt.
   * Claude writes a prompt command (a skill, a custom command, a workflow)
   * with `<command-message>` FIRST and its expansion as a meta record after
   * it; a local command (/model, /compact, /rename …) leads with
   * `<command-name>` and its output follows. `/goal` is written like a local
   * command and starts a turn only when its output says "Goal set:" — see
   * CheckpointAssigner, which decides on that output, not on the arguments.
   */
  prompts: boolean
}

const COMMAND_RECORD_RE = /^\s*<(?:command-name|command-message)>/
const COMMAND_NAME_RE = /<command-name>\s*\/?([^<\s]+)\s*<\/command-name>/
const COMMAND_ARGS_RE = /<command-args>([\s\S]*?)<\/command-args>/
/**
 * What /goal prints when it set a goal and a turn starts on it (every /goal
 * with that output in the owner's sessions, 2.1.312-2.1.322, ran one). Clearing
 * (clear, stop, off …), showing, an over-long or a refused goal print anything
 * else and run no turn — so the output decides, never a list of arguments.
 */
const GOAL_SET_RE = /^\s*<local-command-stdout>\s*Goal set:/

/** The slash command a record's text carries, or null when it carries none. */
export function slashCommandOf(text: string): SlashCommand | null {
  if (!COMMAND_RECORD_RE.test(text)) return null
  const name = COMMAND_NAME_RE.exec(text)?.[1]
  if (name === undefined) return null
  const args = (COMMAND_ARGS_RE.exec(text)?.[1] ?? '').trim()
  return { name, args, prompts: /^\s*<command-message>/.test(text) }
}

/** The command as it was typed: "/goal ship it", "/compact". */
export function commandLine(command: Pick<SlashCommand, 'name' | 'args'>): string {
  return command.args.length > 0 ? `/${command.name} ${command.args}` : `/${command.name}`
}

/**
 * User records that are UI/command noise, not conversation prompts:
 * local slash commands and their output, interruptions, caveats. A command
 * that asks the model for a turn is NOT noise: it opens its own checkpoint
 * (promptText), so the work it started is not filed under the turn before it.
 */
export function isNoisePrompt(text: string): boolean {
  if (slashCommandOf(text)?.prompts === true) return false
  return (
    /^\s*<(?:command-name|command-message|command-args|local-command-stdout)/.test(text) ||
    isInterruptRow(text) ||
    text.startsWith('Caveat: ')
  )
}

/**
 * Claude Code records a pasted prompt inside a wrapper:
 * `\n\n<pasted_content id="7914">\n<the text>\n</pasted_content id="7914">\n`.
 * Only a wrapper around the WHOLE prompt comes off, closed with its own id, so a
 * wrapper the sender typed (or forwarded) inside the text stays as written.
 */
const WHOLE_PASTE = /^\s*<pasted_content id="([^"\s]+)">\n([\s\S]*)\n<\/pasted_content id="\1">\s*$/
/** Any whole pasted block inside a longer prompt: `owner's words` then the harness's paste, one message. */
const PASTED_BLOCK = /<pasted_content id="([^"\s]+)">\n([\s\S]*?)\n<\/pasted_content id="\1">/g

/** The body of every pasted block in a prompt that holds one (empty when it holds none). */
export function pastedContents(text: string): string[] {
  return [...text.matchAll(PASTED_BLOCK)].map((match) => match[2] ?? '')
}
/** The herdr boot command a prompt may follow on one input line: `clear; exec sh …/boot-cookrew_<card>.sh`. */
const BOOT_LINE = /^clear; exec sh \S+\/boot-[^\n]+\.sh\r?\n/

/**
 * The text that was pasted, for a prompt Claude Code wrapped; anything else as
 * it is. Without this the dispatch closer (exact bytes, promptAnswersDispatch)
 * never matched a long brief: on 12-07, 186 of 516 asks in 48 h timed out as
 * "interrupted: no outcome within 10 minutes" though the agent had answered,
 * and the agent read `busy` to every other caller for those ten minutes.
 */
export function unwrapPastedContent(text: string): string {
  // A prompt delivered while its herdr pane was still booting shared the input line with the boot
  // command (`clear; exec sh …/boot-cookrew_<card>.sh`), and Claude records both, the prompt pasted.
  const boot = BOOT_LINE.exec(text)
  if (boot !== null) {
    const whole = WHOLE_PASTE.exec(text.slice(boot[0].length))
    return whole === null ? text : whole[2]
  }
  const whole = WHOLE_PASTE.exec(text)
  return whole === null ? text : whole[2]
}

/** The prompt a prompt-bearing text stands for: a turn-starting command reads as typed. */
function promptOf(raw: string): string | null {
  const text = unwrapPastedContent(raw)
  const command = slashCommandOf(text)
  if (command?.prompts === true) return commandLine(command)
  return isNoisePrompt(text) ? null : text.trim()
}

/**
 * Minimal shape of a session prompt-bearing entry — shared so the trace-block
 * parser and this turn parser assign checkpoint identity from the SAME rule
 * (see CheckpointAssigner). Any record carrying these fields qualifies.
 */
export interface PromptEntryLike {
  type?: string
  /** A system record's kind: `local_command` carries a command or its output. */
  subtype?: string
  isMeta?: boolean
  uuid?: string
  parentUuid?: string
  message?: { content?: unknown }
  /** A system record's text. */
  content?: unknown
}

/**
 * The text of a record that can carry a local slash command or its output: a
 * user record, or the `local_command` system record newer Claude Code writes.
 */
export function commandRecordText(entry: PromptEntryLike): string | null {
  if (entry.isMeta === true) return null
  if (entry.type === 'system') return entry.subtype === 'local_command' && typeof entry.content === 'string' ? entry.content : null
  if (entry.type !== 'user') return null
  const content = entry.message?.content
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return null
  const blocks = content as ContentBlock[]
  if (blocks.some((b) => b?.type === 'tool_result')) return null
  return blocks
    .filter((b) => b?.type === 'text' && typeof b.text === 'string')
    .map((b) => b.text as string)
    .join('\n')
}

interface SessionEntry extends PromptEntryLike, Omit<ModelErrorEntry, 'message' | 'type'> {
  timestamp?: string
  message?: { content?: unknown; stop_reason?: string | null }
  /** An `attachment` record's body: `queued_command` hands words to a running turn (claude-queue.ts). */
  attachment?: { type?: string; prompt?: unknown; commandMode?: string; origin?: { kind?: string } }
}

/**
 * The words a record hands to the turn in progress, as a prompt record would
 * carry them (the paste wrapper off, trimmed); null for anything else. A
 * person's or a producer's typed words only: task notices and other sessions'
 * messages come with another origin.
 */
function absorbedWords(entry: SessionEntry): string | null {
  const attachment = entry.type === 'attachment' ? entry.attachment : undefined
  if (attachment?.type !== 'queued_command' || attachment.commandMode !== 'prompt') return null
  const origin = attachment.origin?.kind
  if (origin !== undefined && origin !== 'human') return null
  const prompt = attachment.prompt
  const text =
    typeof prompt === 'string'
      ? prompt
      : Array.isArray(prompt)
        ? (prompt as ContentBlock[]).filter((b) => b?.type === 'text' && typeof b.text === 'string').map((b) => b.text as string).join('\n')
        : ''
  const words = unwrapPastedContent(text).trim()
  return words.length > 0 ? words : null
}

/** A record with the open turn's proof (turn-inputs.ts): `inputs` set, or removed while it is not known. */
function withInputs(record: TurnRecord, inputs: TurnInputs): TurnRecord {
  if (record.inputs === inputs) return record
  const { inputs: _was, ...rest } = record
  return inputs === undefined ? rest : { ...rest, inputs }
}

interface ContentBlock {
  type?: string
  text?: string
}

/**
 * Claude's own record that the owner stopped the turn: "[Request interrupted
 * by user]", with " for tool use" when a tool's menu was refused (measured on
 * 2.1.316, Esc on a question and on a permission).
 */
export function stoppedByOwner(entry: PromptEntryLike): boolean {
  if (entry.type !== 'user' || entry.isMeta === true) return false
  const content = entry.message?.content
  const words = Array.isArray(content) ? (content as ContentBlock[]).find((b) => b?.type === 'text')?.text : content
  return typeof words === 'string' && isInterruptRow(words)
}

/**
 * The conversational prompt text of a user entry, or null when it is not a
 * prompt. Handles BOTH plain-string content and the [text, image] block array
 * an image-bearing prompt carries — so an image prompt still mints a
 * checkpoint. Tool-result arrays (which carry a tool_result block, no text)
 * and noise wrappers return null.
 */
export function promptText(entry: PromptEntryLike): string | null {
  if (entry.type !== 'user' || entry.isMeta === true) return null
  const content = entry.message?.content
  if (typeof content === 'string') return promptOf(content)
  if (Array.isArray(content)) {
    const blocks = content as ContentBlock[]
    if (blocks.some((b) => b?.type === 'tool_result')) return null
    const joined = blocks
      .filter((b) => b?.type === 'text' && typeof b.text === 'string')
      .map((b) => b.text as string)
      .join('\n')
      .trim()
    return joined.length > 0 ? promptOf(joined) : null
  }
  return null
}

function parseEntry(line: string): SessionEntry | null {
  try {
    const parsed: unknown = JSON.parse(line)
    return typeof parsed === 'object' && parsed !== null ? (parsed as SessionEntry) : null
  } catch {
    return null
  }
}

function entryTimeMs(entry: SessionEntry, fallback: number): number {
  const parsed = entry.timestamp === undefined ? NaN : Date.parse(entry.timestamp)
  return Number.isNaN(parsed) ? fallback : parsed
}

/**
 * One assigned checkpoint identity: the reconciled 1-based ordinal (after
 * sibling collapse + noise/image handling) plus the continuation uuid and
 * prompt text. This IS TurnRecord.index by construction.
 */
export interface CheckpointId {
  index: number
  uuid?: string
  prompt: string
}

export interface CheckpointStep {
  id: CheckpointId
  /** True when this prompt collapses into the current checkpoint (same submission). */
  sibling: boolean
  /** Opened by a command's output (/goal's "Goal set:"): the command record just before it is this turn's prompt. */
  command?: true
}

/** FNV-1a, 32-bit, hex — a short stable digest of a prompt. Not a hash for
 *  security, only for telling two exchanges apart. */
function digest(text: string): string {
  let hash = 0x811c9dc5
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return hash.toString(16).padStart(8, '0')
}

/**
 * The checkpoint's JOIN KEY — TurnRecord.uuid on one side, TraceBlock.id on
 * the other, and they must be the same string or the two records of the same
 * exchange cannot be paired.
 *
 * Normally that is the bound message uuid. Legacy session files predate the
 * uuid field, and a record left without one pairs with no trace block at all:
 * it renders as a phantom rail row that maps nowhere (the failure
 * mergeCheckpointRows clamps around). So the fallback is DERIVED — identical
 * on both sides because it is computed here, once, from data both sides hold.
 *
 * It carries the PROMPT digest, not just the ordinal, because an identity is a
 * claim that this is the same exchange: turn-tracker's matchPrior carries the
 * Sous title and the read marker across an exact uuid match without
 * re-checking the prompt. Ordinal-only ids would make a rewound turn and its
 * replacement look like one exchange and hand the old title to the new turn.
 */
export function checkpointIdentity(id: CheckpointId): string {
  return id.uuid ?? `claude-${id.index}-${digest(id.prompt)}`
}

/**
 * What a CheckpointAssigner stands on between two records: the count, the
 * submission the current checkpoint collapses siblings into, and a `/goal`
 * still waiting for its answer. A session's first record has a null parent,
 * and that is kept as it was read.
 */
export interface CheckpointAssignerState {
  count: number
  currentParent?: string | null
  boundUuid?: string
  goal: string | null
}

/**
 * Single-pass checkpoint identity assigner, SHARED by parseSessionTurns and
 * the trace-block parser so the two coordinate systems cannot diverge (the
 * phantom-offset bug: a positional trace counter vs the reconciled turn
 * count). Feed EVERY session entry in order; a prompt entry returns its
 * CheckpointStep (new checkpoint, or a sibling collapse into the current one),
 * a non-prompt returns null without touching state. Identity assignment —
 * image-aware prompt detection, noise/command skipping, and same-parentUuid
 * sibling collapse — lives here ONCE.
 */
export class CheckpointAssigner {
  private count = 0

  /** Checkpoints assigned so far — lets boundary scanners (compact markers)
   * position themselves relative to the checkpoint stream without their own
   * counter. */
  get assigned(): number {
    return this.count
  }
  /** parentUuid of the current checkpoint's FIRST sibling (collapse anchor). */
  private currentParent: string | undefined
  /** uuid the current checkpoint is bound to (its continuation sibling). */
  private boundUuid: string | undefined
  /** A `/goal <objective>` as typed, until the record after it says whether it set a goal. */
  private goal: string | null = null

  /** The last record fed was a `/goal <objective>`: the next one says whether it opens a turn. */
  get awaitingGoal(): boolean {
    return this.goal !== null
  }

  /** With `from`, it goes on where the assigner that gave that state stopped. */
  constructor(from?: CheckpointAssignerState) {
    if (from === undefined) return
    this.count = from.count
    this.currentParent = from.currentParent as string | undefined
    this.boundUuid = from.boundUuid
    this.goal = from.goal
  }

  /** Everything the next record is judged by, as plain values. */
  state(): CheckpointAssignerState {
    return { count: this.count, currentParent: this.currentParent, boundUuid: this.boundUuid, goal: this.goal }
  }

  feed(entry: PromptEntryLike): CheckpointStep | null {
    const goal = this.goal
    if (entry.type === 'user' || entry.type === 'assistant' || entry.type === 'system') this.goal = null
    const said = commandRecordText(entry)
    if (said !== null) {
      const command = slashCommandOf(said)
      if (command !== null && command.name === 'goal' && !command.prompts && command.args.length > 0) {
        this.goal = commandLine(command)
        return null
      }
      // The goal is set and the agent starts on it: the command was a prompt.
      if (goal !== null && GOAL_SET_RE.test(said)) return { ...this.open(entry, goal), command: true }
    }
    const prompt = promptText(entry)
    if (prompt === null) return null
    // Same submission as the current checkpoint (Claude's string mirror +
    // text/image record, or an edit/resend chain) — collapse, re-bind to
    // this later sibling; the ordinal does NOT advance.
    if (
      this.count > 0 &&
      typeof entry.parentUuid === 'string' &&
      entry.parentUuid === this.currentParent
    ) {
      if (typeof entry.uuid === 'string') this.boundUuid = entry.uuid
      return { id: this.idOf(prompt), sibling: true }
    }
    return this.open(entry, prompt)
  }

  private open(entry: PromptEntryLike, prompt: string): CheckpointStep {
    this.count += 1
    this.currentParent = entry.parentUuid
    this.boundUuid = typeof entry.uuid === 'string' ? entry.uuid : undefined
    return { id: this.idOf(prompt), sibling: false }
  }

  private idOf(prompt: string): CheckpointId {
    return {
      index: this.count,
      ...(this.boundUuid !== undefined ? { uuid: this.boundUuid } : {}),
      prompt
    }
  }
}

/** Joined text blocks of an assistant entry, or null when it has none. */
function assistantText(entry: SessionEntry): string | null {
  if (entry.type !== 'assistant' || !Array.isArray(entry.message?.content)) return null
  const joined = (entry.message.content as Array<{ type?: string; text?: string }>)
    .filter((block) => block.type === 'text' && typeof block.text === 'string')
    .map((block) => block.text as string)
    .join('\n')
    .trim()
  return joined.length > 0 ? joined : null
}

/**
 * What changed in an accumulator's records() since the last takeDelta() —
 * the O(delta) handoff that keeps downstream from re-projecting the whole
 * history on every append (Sol r4 P1: incremental byte READS were not I3;
 * every growth still handed TurnTracker/TurnStore the complete array). Only
 * the TAIL record of a history can ever change in place (reply growth,
 * finality landing, outcome landing, a sibling resend); everything earlier
 * is immutable, so three kinds cover every legal transition:
 *
 *  - 'append': records STRICTLY NEW since the last take, index-contiguous
 *    past the consumer's tail (a record never emitted before, complete or
 *    the freshly-opened tail). An empty records array is the no-op take.
 *  - 'tail': the last-emitted record's in-place rewrite (open turn growing,
 *    finality landing, outcome landing, a sibling resend).
 *  - 'reset': prior emissions are invalid (a Pi branch switch re-rooting the
 *    conversation) — the consumer must re-project from records() whole.
 *
 * A take is a PARTIAL-ADVANCE cursor: when the emitted tail was rewritten
 * AND new records queued behind it in the same span (the next-user boundary
 * lands finality and the next prompt in one feed), takeDelta hands out the
 * 'tail' rewrite ALONE and leaves the append for the immediate next call —
 * so every delta lands on a consumer history of exactly the matching shape
 * and no record is ever emitted twice. Callers drain: take until the
 * returned kind is not 'tail' (bounded — a 'tail' take syncs the tail
 * cursor, so at most two takes drain any span).
 *
 * APPLY CONTRACT (the replay tests/history-delta.test.ts property-checks,
 * and the shape TurnTracker.applyHistoryDelta implements): given history H,
 *   append → concat after H (records[0].index === |H| + 1);
 *   tail   → replace H's last record (same index/uuid);
 *   reset  → discard H, take records() whole.
 * Draining every take this way reconstructs records() exactly.
 */
export type HistoryDelta =
  | { kind: 'append'; records: TurnRecord[] }
  | { kind: 'tail'; record: TurnRecord }
  | { kind: 'reset' }

/**
 * Resumable turn parser: feed session JSONL lines in any number of chunks
 * (split anywhere at LINE granularity — byte-level partial lines are the
 * caller's carry buffer) and read the records so far. Output is identical to
 * feeding every line at once; already-fed lines are never re-read, so
 * observing one appended turn costs the appended lines only.
 */
export interface SessionTurnAccumulator {
  feed(lines: string[]): void
  records(): TurnRecord[]
  /**
   * Consume the change since the previous take (see HistoryDelta). OPTIONAL
   * — the retained-lines fallback in session-sync has no O(delta) story and
   * omits it honestly, which keeps it on the full replaceHistory path; the
   * three harness accumulators (Claude here, Codex/Pi in trace-blocks) all
   * implement it.
   */
  takeDelta?(): HistoryDelta
  /**
   * Everything a later accumulator needs to go on from here, as plain values
   * that survive JSON. OPTIONAL: only a parser that can also go on from it
   * (StreamingTurnParser.resumeAccumulator) has one.
   */
  state?(): unknown
}

/**
 * A turn parser that can also hand out a SessionTurnAccumulator — the
 * capability SessionTurnSync checks for to reconcile in O(Δbytes). Parsers
 * without it are re-run over retained lines instead (correct, but O(file)).
 */
export interface StreamingTurnParser {
  (lines: string[]): TurnRecord[]
  createAccumulator: () => SessionTurnAccumulator
  /**
   * An accumulator that goes on where the one that gave `state` stopped: fed
   * the lines after it, it says what one accumulator fed every line says. Null
   * for a state this parser did not give. A whole transcript is then parsed
   * once, and not again by the next daemon (main/kept-sync.ts).
   */
  resumeAccumulator?: (state: unknown) => SessionTurnAccumulator | null
}

/** What a Claude accumulator stands on between two lines: its records, and what the next line is judged by. */
export interface SessionTurnAccumulatorState {
  turns: TurnRecord[]
  assigner: CheckpointAssignerState
  proof: TurnInputsProofState
}

const isRecordOf = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const isFlag = (value: unknown): boolean => typeof value === 'boolean'

/** A turn as this accumulator numbers them: the `at`-th, with the words and the times every record has. */
const isTurnAt = (value: unknown, at: number): boolean =>
  isRecordOf(value) &&
  value.index === at + 1 &&
  typeof value.prompt === 'string' &&
  typeof value.reply === 'string' &&
  Number.isFinite(value.startedAt) &&
  Number.isFinite(value.endedAt)

const isProofState = (value: unknown): value is TurnInputsProofState => {
  if (!isRecordOf(value) || !isFlag(value.preambleForeign)) return false
  const current = value.current
  if (current === null) return true
  return (
    isRecordOf(current) &&
    [current.foreign, current.unproven, current.anchored, current.closed, current.finished].every(isFlag) &&
    Array.isArray(current.chain) &&
    current.chain.every((uuid) => typeof uuid === 'string')
  )
}

const isAssignerState = (value: unknown): value is CheckpointAssignerState =>
  isRecordOf(value) &&
  Number.isInteger(value.count) &&
  (value.currentParent === undefined || value.currentParent === null || typeof value.currentParent === 'string') &&
  (value.boundUuid === undefined || typeof value.boundUuid === 'string') &&
  (value.goal === null || typeof value.goal === 'string')

/**
 * A state as createSessionTurnAccumulator gives it, or null for anything else:
 * a file cut short, another shape, a count its own records contradict. Every
 * prompt opens exactly one record, so the two always agree.
 */
export function sessionTurnAccumulatorStateOf(value: unknown): SessionTurnAccumulatorState | null {
  if (!isRecordOf(value) || !Array.isArray(value.turns)) return null
  if (!isAssignerState(value.assigner) || !isProofState(value.proof)) return null
  if (value.assigner.count !== value.turns.length || !value.turns.every(isTurnAt)) return null
  return { turns: value.turns as TurnRecord[], assigner: value.assigner, proof: value.proof }
}

/** With `from`, it goes on where the accumulator that gave that state stopped. */
export function createSessionTurnAccumulator(from?: SessionTurnAccumulatorState): SessionTurnAccumulator {
  const turns: TurnRecord[] = from === undefined ? [] : [...from.turns]
  // Identity (index + sibling collapse + uuid binding) comes from the SHARED
  // assigner so trace-block.index === TurnRecord.index by construction.
  const assigner = new CheckpointAssigner(from?.assigner)
  // What reached each turn, PROVED from its lines or not (turn-inputs.ts); it only ever speaks for the last turn.
  const proof = createTurnInputsProof(from?.proof)
  const settle = (): void => {
    const last = turns[turns.length - 1]
    if (last !== undefined) turns[turns.length - 1] = withInputs(last, proof.verdict())
  }
  /** takeDelta cursor: how much of `turns` the last take handed out… */
  let emittedCount = 0
  /** …and the exact tail object it handed out. Records are REPLACED, never
   *  mutated (see feedLine), so reference identity IS change detection. */
  let emittedTail: TurnRecord | undefined

  const feedLine = (line: string): void => {
    if (line.trim().length === 0) return
    const entry = parseEntry(line)
    if (entry === null) {
      // A line nobody can read could have been anything: the open turn is not provably its prompt's alone.
      proof.broken()
      settle()
      return
    }
    feedEntry(entry)
    settle()
  }

  const feedEntry = (entry: SessionEntry): void => {
    const step = assigner.feed(entry)
    if (step !== null) {
      const last = turns[turns.length - 1]
      proof.prompt(entry, step.sibling && last !== undefined)
      if (step.sibling && last !== undefined) {
        // Same submission — collapse: adopt the continuation prompt/identity,
        // keep the accumulated reply and timestamps. A resend REOPENS the
        // exchange, so any finality the superseded sibling earned is dropped.
        const { final: _reopened, outcome: _outcome, failure: _failure, ...kept } = last
        turns[turns.length - 1] = {
          ...kept,
          prompt: step.id.prompt,
          uuid: checkpointIdentity(step.id)
        }
        return
      }
      // A later user prompt is POSITIVE evidence the previous exchange is
      // over — the only finality a record without an end-of-turn marker gets.
      if (last !== undefined && last.final !== true) {
        turns[turns.length - 1] = { ...last, final: true }
      }
      const startedAt = entryTimeMs(entry, last?.endedAt ?? 0)
      turns.push({
        index: step.id.index,
        prompt: step.id.prompt,
        reply: '',
        uuid: checkpointIdentity(step.id),
        startedAt,
        endedAt: startedAt
      })
      return
    }
    proof.line(entry)
    const current = turns[turns.length - 1]
    if (current === undefined) return
    const endedAt = Math.max(current.endedAt, entryTimeMs(entry, current.endedAt))
    if (entry.type === 'assistant') {
      // Tail finality tracks the LATEST assistant entry's stop_reason:
      // "end_turn" is the explicit end-of-turn marker Claude writes on the
      // closing entry; "tool_use"/null mean more of this turn is coming — a
      // nonempty reply text is NOT completion evidence (the same record keeps
      // extending with later tool/result entries).
      //
      // FAILURE outcomes: a turn the model service failed ends on Claude's own
      // record of it (endedOnModelError), an INTERRUPTED one on another (see
      // stoppedByOwner below). More from the agent after either reopens the
      // turn. Codex (`turn_aborted`) and pi ('aborted'/'error'/'length') have
      // markers of their own, classified in trace-blocks.ts.
      const failed = endedOnModelError(entry)
      // An error after a finished answer (seen in the same instant as its
      // end_turn) takes nothing back: the answer stands.
      if (failed && current.final === true && current.outcome === undefined && current.reply.trim().length > 0) return
      const reply = assistantText(entry)
      const closed = entry.message?.stop_reason === 'end_turn'
      const { final: _open, outcome: _outcome, failure: _failure, ...rest } = current
      turns[turns.length - 1] = {
        ...rest,
        endedAt,
        reply: reply !== null ? reply.slice(0, MAX_REPLY_CHARS) : current.reply,
        ...(failed ? { final: true, outcome: 'failed' as const, failure: modelFailureOf(entry) } : closed ? { final: true } : {})
      }
      return
    }
    // Words taken in mid-turn open no turn of their own: this one answers them.
    const taken = absorbedWords(entry)
    if (taken !== null) {
      turns[turns.length - 1] = { ...current, endedAt, absorbed: [...(current.absorbed ?? []), { words: taken, at: entryTimeMs(entry, endedAt) }] }
      return
    }
    // Positive evidence, not quiet: nothing after it closes the turn, since
    // Claude rests here and a dispatch would wait out its ten-minute sweep.
    turns[turns.length - 1] = stoppedByOwner(entry) ? { ...current, endedAt, final: true, outcome: 'interrupted' } : { ...current, endedAt }
  }

  return {
    feed(lines: string[]): void {
      for (const line of lines) feedLine(line)
    },
    records(): TurnRecord[] {
      return [...turns]
    },
    takeDelta(): HistoryDelta {
      // `turns` never shrinks and only its LAST element is ever replaced, so
      // the change since the last take is fully described by the count and
      // the tail's identity. A stale tail goes out ALONE — even when new
      // records queued behind it (the next-user boundary landing finality
      // and the next prompt in one feed) — advancing only the tail cursor;
      // the queued records arrive on the immediately following take. Never a
      // whole-history replay, never a record emitted twice.
      const tailStale = emittedCount > 0 && turns[emittedCount - 1] !== emittedTail
      if (tailStale) {
        emittedTail = turns[emittedCount - 1]
        return { kind: 'tail', record: emittedTail }
      }
      const records = turns.slice(emittedCount)
      emittedCount = turns.length
      emittedTail = turns[turns.length - 1]
      return { kind: 'append', records }
    },
    state(): SessionTurnAccumulatorState {
      return { turns: [...turns], assigner: assigner.state(), proof: proof.state() }
    }
  }
}

/**
 * Derive TurnRecords from session JSONL lines: one record per real user
 * prompt, reply = the LAST assistant text of the turn (the conclusion),
 * endedAt = the latest entry timestamp inside the turn. Malformed lines are
 * skipped; assistant entries before any prompt are ignored. Single-feed use
 * of the accumulator, so whole-file and incremental parsing cannot diverge.
 */
export const parseSessionTurns: StreamingTurnParser = Object.assign(
  function parseSessionTurns(lines: string[]): TurnRecord[] {
    const accumulator = createSessionTurnAccumulator()
    accumulator.feed(lines)
    return accumulator.records()
  },
  {
    createAccumulator: () => createSessionTurnAccumulator(),
    resumeAccumulator: (state: unknown): SessionTurnAccumulator | null => {
      const from = sessionTurnAccumulatorStateOf(state)
      return from === null ? null : createSessionTurnAccumulator(from)
    }
  }
)
