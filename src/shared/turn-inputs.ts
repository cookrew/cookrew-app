/**
 * WHAT REACHED THE AGENT INSIDE ONE CLAUDE TURN, PROVED OR NOT (independent
 * reviews of 0d7fa9f3 and f574ab31). TurnRecord.inputs is `single` ONLY when
 * the session file itself shows, line by line, that the turn is one prompt's
 * own exchange and that it is over:
 *
 *   1. its prompt hangs off a previous turn Claude closed (its `turn_duration`
 *      written), with nothing foreign since — or it is the file's first line of
 *      conversation, hanging off nothing;
 *   2. every line inside it hangs off a line of THIS turn (parallel tool calls
 *      branch; nothing joins from elsewhere), and is an assistant line, a user
 *      line of tool results only, a `stop_hook_summary`, or a session record
 *      that never reaches the model (SESSION_RECORDS);
 *   3. it is closed by an assistant `end_turn` line that carries text, and then
 *      by Claude's own `turn_duration` — and nothing but session records after.
 *
 * Anything else is FOREIGN and makes the turn `mixed` for good: a queue line,
 * any attachment (queued words, task notices, hook output, goal status, edited
 * files…), a meta or non-prompt user line, any other system line, a line of a
 * type this file does not know, a line that cannot be parsed, a line that hangs
 * off another turn, a resend merged into the turn (a sibling), or more of the
 * agent after it closed. A turn neither proved nor shown foreign (lines with no
 * uuid chain to follow, a turn not yet closed) has no `inputs` at all: NOT
 * KNOWN, which every reader that must not show an answer to someone else's
 * words treats as no.
 *
 * WHAT THIS CANNOT PROVE: that Claude Code put into the model's context only
 * what its session file records. Context that never reaches the file (the
 * system prompt, CLAUDE.md, the earlier turns of the session) is not this
 * turn's input in the sense above and is not checked here; a future record type
 * is foreign until someone adds it here on evidence.
 */

/** The fields of a session line this proof reads. */
export interface ProofEntry {
  readonly type?: string
  readonly subtype?: string
  readonly isMeta?: boolean
  readonly uuid?: string
  readonly parentUuid?: string | null
  readonly message?: { readonly content?: unknown; readonly stop_reason?: string | null }
}

/**
 * Session records the harness writes about the session, never as model input
 * (measured over 40 real transcripts on 2026-12-01): bookkeeping, request logs,
 * titles, modes, file-history snapshots. Ignored wherever they fall.
 */
const SESSION_RECORDS: ReadonlySet<string> = new Set([
  'api-request',
  'api-request-blob',
  'api-request-shape',
  'last-prompt',
  'atis-latch',
  'mode',
  'permission-mode',
  'pr-link',
  'relocated',
  'worktree-state',
  'file-history-delta',
  'file-history-snapshot',
  'tools-used',
  'ai-title',
  'agent-name',
  'cost-state',
  'summary'
])

interface TurnProof {
  /** Something other than this prompt's own exchange reached it, or followed it: mixed for good. */
  foreign: boolean
  /** A line it could not follow (no uuid chain): not provable, not foreign. */
  unproven: boolean
  /** Its prompt hangs off a cleanly finished turn, or off nothing at the start. */
  readonly anchored: boolean
  /** Every uuid of this turn: a line inside it must hang off one of these. */
  readonly chain: Set<string>
  /** Closed by an assistant `end_turn` line carrying text. */
  closed: boolean
  /** …and then by Claude's own `turn_duration`. */
  finished: boolean
}

export type TurnInputs = 'single' | 'mixed' | undefined

const hasText = (content: unknown): boolean =>
  Array.isArray(content) && content.some((block) => typeof block === 'object' && block !== null && (block as { type?: unknown }).type === 'text' && typeof (block as { text?: unknown }).text === 'string' && ((block as { text: string }).text.trim() !== ''))

const toolResultsOnly = (content: unknown): boolean =>
  Array.isArray(content) && content.length > 0 && content.every((block) => typeof block === 'object' && block !== null && (block as { type?: unknown }).type === 'tool_result')

/** A proof as plain values, its chain as a list: what a later proof goes on from (createTurnInputsProof). */
export interface TurnInputsProofState {
  current: (Omit<TurnProof, 'chain'> & { chain: string[] }) | null
  preambleForeign: boolean
}

export interface TurnInputsProof {
  /** A new turn's prompt line. A `sibling` (a resend merged into the open turn) makes the open turn foreign instead. */
  prompt(entry: ProofEntry, sibling: boolean): void
  /** Any other parsed line. */
  line(entry: ProofEntry): void
  /** A line that could not be parsed. */
  broken(): void
  /** The open turn's verdict, after the lines so far. */
  verdict(): TurnInputs
  /** Everything the next line is judged by. */
  state(): TurnInputsProofState
}

/** With `from`, it goes on where the proof that gave that state stopped. */
export function createTurnInputsProof(from?: TurnInputsProofState): TurnInputsProof {
  let current: TurnProof | null = from?.current ? { ...from.current, chain: new Set(from.current.chain) } : null
  /** Something foreign before the first prompt: the first turn cannot be anchored. */
  let preambleForeign = from?.preambleForeign ?? false

  const foreign = (): void => {
    if (current === null) preambleForeign = true
    else current.foreign = true
  }

  /** The line hangs off this turn: its uuid joins the chain. A line with no uuid chain is unproven; one off elsewhere, foreign. */
  const joins = (entry: ProofEntry): boolean => {
    if (current === null) return false
    if (typeof entry.uuid !== 'string' || typeof entry.parentUuid !== 'string') {
      current.unproven = true
      return false
    }
    if (!current.chain.has(entry.parentUuid)) {
      current.foreign = true
      return false
    }
    current.chain.add(entry.uuid)
    return true
  }

  return {
    prompt: (entry, sibling) => {
      if (sibling) {
        // The same submission written again: what it collapses into is not provably this prompt's alone.
        foreign()
        return
      }
      const previous = current
      const parent = entry.parentUuid
      const anchored =
        previous === null
          ? !preambleForeign && (parent === null || parent === undefined)
          : previous.finished && !previous.foreign && typeof parent === 'string' && previous.chain.has(parent)
      const chain = new Set<string>(typeof entry.uuid === 'string' ? [entry.uuid] : [])
      current = { foreign: false, unproven: typeof entry.uuid !== 'string', anchored, chain, closed: false, finished: false }
    },
    line: (entry) => {
      const type = entry.type
      if (typeof type === 'string' && SESSION_RECORDS.has(type)) return
      if (current === null) {
        // Before any prompt: anything that is not a session record could be context for the first turn.
        foreign()
        return
      }
      if (type === 'assistant') {
        // More of the agent after it closed is a reopened turn (a hook, a goal, a scheduled task): foreign.
        if (current.closed) return foreign()
        if (!joins(entry)) return
        if (entry.message?.stop_reason === 'end_turn' && hasText(entry.message?.content)) current.closed = true
        return
      }
      if (type === 'user') {
        if (current.closed || entry.isMeta === true || !toolResultsOnly(entry.message?.content)) return foreign()
        joins(entry)
        return
      }
      if (type === 'system') {
        if (entry.subtype === 'stop_hook_summary' && !current.finished) {
          joins(entry)
          return
        }
        if (entry.subtype === 'turn_duration' && current.closed && !current.finished) {
          if (joins(entry)) current.finished = true
          return
        }
        return foreign()
      }
      // A queue line, any attachment, or a type this file does not know.
      foreign()
    },
    broken: () => foreign(),
    verdict: () => {
      if (current === null) return undefined
      if (current.foreign) return 'mixed'
      return current.anchored && !current.unproven && current.closed && current.finished ? 'single' : undefined
    },
    state: () => ({ current: current === null ? null : { ...current, chain: [...current.chain] }, preambleForeign })
  }
}
