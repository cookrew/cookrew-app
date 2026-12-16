import { askTerminal } from '../ask'
import { deliverAndConfirm, terminalDeliveryDeps } from '../ask-delivery'
import { migrationIdentityOf } from '../mark-migration'
import type { MarkPatch, MarkResult } from '../marks'
import type { PtySession } from '../pty'
import type { TurnTracker } from '../turn-tracker'
import type { RoomAuthor } from '../../shared/room'
import type { TurnRecord } from '../../shared/turn'
import type { RoomAskOptions } from './room-agent'

/**
 * THE ROOM ASKS ITS AGENT THE WAY THE PHONE DOES (mobile-server ·
 * /api/terminal/:id/ask): askTerminal (ownerSubmit under the producer lease,
 * so the room waits its turn behind any other sender), confirmed against the
 * turn tracker by deliverAndConfirm. The prompt is sent AS IT IS — the room's
 * lines and nothing else (owner 2026-12-16): no head, no exchange id. As soon as
 * the turn's record is seen it is marked with the room messages it carries
 * (marks.ts `room`), which is how a card tells a room turn and draws each line
 * as its own bubble; once its reply is proved, with who asked (`author`).
 */

export interface RoomAskDeps {
  /** The card's session, woken if it was asleep. */
  readonly wake: (cardId: string) => Promise<PtySession | undefined>
  readonly turns: TurnTracker
  readonly nameOf: (cardId: string) => string
  readonly writeMark: (cardId: string, patch: MarkPatch) => MarkResult
  /** Test seams for the bounded wait for the turn's final record. */
  readonly sleep?: (ms: number) => Promise<void>
  readonly now?: () => number
}

/**
 * How long the room waits, after delivery is confirmed, for THIS submission's
 * final record: a session file is synced every 2 s, so the record that says
 * the turn ended often lands a moment after the turn count rose.
 */
export const ROOM_REPLY_WAIT_MS = 15_000
export const ROOM_REPLY_POLL_MS = 500
/**
 * How long a proved record must hold, unchanged, before it is published: longer
 * than one session sync (2 s), so a line that reopens or taints the turn just
 * after its close (a Stop hook's feedback, a scheduled task, a late text line)
 * is read before the reply leaves.
 */
export const ROOM_REPLY_SETTLE_MS = 2_500
/** Why no reply was published: room-agent.ts turns the throw into its failure notice, never into the agent's words. */
export const ROOM_REPLY_UNPROVEN = 'The room could not tell which reply was its own.'

type Correlated = { readonly kind: 'found'; readonly turn: TurnRecord } | { readonly kind: 'wait' }

/** Records with these exact bytes that were not there before the ask: the candidates for this submission's. */
const freshMatches = (history: readonly TurnRecord[], submitted: string, before: ReadonlySet<string>): TurnRecord[] =>
  history.filter((turn) => turn.prompt === submitted && !(turn.uuid !== undefined && before.has(turn.uuid)))

/**
 * THIS SUBMISSION'S RECORD, finished or not: the one record with these exact
 * bytes, a durable uuid no earlier record held, that was not there before the
 * ask. Its prompt is the room's lines (what its `room` mark says), whatever its
 * reply turns out to be. Null while there is none, or more than one.
 */
function ownRecord(history: readonly TurnRecord[], submitted: string, before: ReadonlySet<string>): TurnRecord | null {
  const matches = freshMatches(history, submitted, before)
  const turn = matches.length === 1 ? matches[0] : undefined
  if (turn === undefined || turn.uuid === undefined) return null
  return history.some((other) => other !== turn && other.uuid === turn.uuid) ? null : turn
}

/**
 * THE ONE RECORD THAT ANSWERS THIS SUBMISSION, or wait. Only a unique, final,
 * successful record whose prompt is these exact bytes, new since the ask, with
 * a durable uuid no earlier record held, and that its parser saw nothing else
 * reach (TurnRecord.inputs === 'single'), is this submission's. The prompt
 * carries no exchange id (owner 12-16: only the people's lines), so the same
 * words asked before are told apart by being there before; the same bytes
 * twice after the ask are never resolved in favour of either. The tail, the
 * screen and a near match are never evidence.
 */
function correlate(history: readonly TurnRecord[], submitted: string, before: ReadonlySet<string>, shared: boolean): Correlated {
  const matches = freshMatches(history, submitted, before)
  const turn = matches.length === 1 ? matches[0] : undefined
  if (turn === undefined || turn.uuid === undefined || turn.final !== true) return { kind: 'wait' }
  // Only a turn the parser saw nothing else reach: a reply to words queued into it (the owner's, a task notice,
  // another session's) is not the room's to show. Unknown (another harness, an older record) is not single.
  // A collaborative room is the exception: the owner opened the card's whole history to it (room-collab.ts), so
  // there is no private part of this high-powered session it claims to keep out — it only needs its own turn.
  if (!shared && turn.inputs !== 'single') return { kind: 'wait' }
  if (turn.outcome !== undefined && turn.outcome !== 'done') return { kind: 'wait' }
  if (before.has(turn.uuid) || history.some((other) => other !== turn && other.uuid === turn.uuid)) return { kind: 'wait' }
  return { kind: 'found', turn }
}

/** How long the room waits for the agent's reply. */
export const ROOM_ASK_TIMEOUT_MS = 10 * 60_000

/** What a room says when the turn ran and its transcript holds no reply. */
export const ROOM_EMPTY_REPLY = '(the agent ran but said nothing a room can show)'

/**
 * WHAT THE AGENT ANSWERED: the completed turn's reply as the transcript holds
 * it (the text CHAT shows), and NOTHING ELSE. The screen is never a fallback
 * for a room (security review 2026-11-30): it is the terminal around the turn,
 * which can hold a previous turn's output, a prompt, or a command's result
 * the room was never meant to see. A turn with no reply says so.
 */
export function roomReplyOf(last: { readonly reply: string } | undefined, _screen = '', _submitRetries = 0): string {
  const said = last?.reply.trim() ?? ''
  return said.length > 0 ? said : ROOM_EMPTY_REPLY
}

/** The same record, read again: nothing a reopen, a taint or a late line would change has changed. */
const sameRecord = (a: TurnRecord, b: TurnRecord): boolean =>
  a.uuid === b.uuid && a.prompt === b.prompt && a.reply === b.reply && a.final === b.final && a.outcome === b.outcome && a.inputs === b.inputs

/**
 * THE RECORD, ONCE IT HAS HELD (the reopen race): proved, then read again
 * unchanged for ROOM_REPLY_SETTLE_MS. A change starts the settle again; a read
 * that no longer proves it drops it. Null when nothing held by the deadline.
 */
async function settled(
  read: () => Correlated,
  clock: { readonly sleep: (ms: number) => Promise<void>; readonly now: () => number; readonly deadline: number }
): Promise<TurnRecord | null> {
  let candidate: { readonly turn: TurnRecord; readonly since: number } | null = null
  for (;;) {
    const found = read()
    if (found.kind !== 'found') candidate = null
    else if (candidate === null || !sameRecord(candidate.turn, found.turn)) candidate = { turn: found.turn, since: clock.now() }
    else if (clock.now() - candidate.since >= ROOM_REPLY_SETTLE_MS) return candidate.turn
    if (clock.now() >= clock.deadline) return null
    await clock.sleep(Math.min(ROOM_REPLY_POLL_MS, Math.max(1, clock.deadline - clock.now())))
  }
}

export function roomAsk(deps: RoomAskDeps): (cardId: string, prompt: string, asker: RoomAuthor, options?: RoomAskOptions) => Promise<string> {
  return async (cardId, prompt, asker, options) => {
    const shared = options?.shared === true
    const said = options?.said ?? []
    const session = await deps.wake(cardId)
    if (!session) throw new Error('The room’s agent is not running.')
    // The room's lines, as they are: nothing is added to what the agent reads.
    const submitted = prompt
    const before = new Set(deps.turns.history(cardId).flatMap((turn) => (turn.uuid === undefined ? [] : [turn.uuid])))
    await deliverAndConfirm({
      terminalId: cardId,
      agentName: deps.nameOf(cardId),
      prompt: submitted,
      deliver: () => askTerminal(session, submitted, { timeoutMs: ROOM_ASK_TIMEOUT_MS }),
      observe: terminalDeliveryDeps(deps.turns, (data) => session.write(data))
    })
    // Delivery confirms that *some* turn advanced, not which reply belongs to
    // this submission. Wait, bounded, for this submission's own final record;
    // none proven by the deadline is a failure (a notice), never a reply.
    const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms).unref?.()))
    const now = deps.now ?? Date.now
    const deadline = now() + ROOM_REPLY_WAIT_MS
    const mark = (patch: MarkPatch, what: string): void => {
      try {
        deps.writeMark(cardId, patch)
      } catch (error) {
        console.error(`[cookrew] room: ${what} could not be marked:`, error instanceof Error ? error.message : 'unknown')
      }
    }
    // The lines it carries, marked once, the moment its record is seen: the card draws them while it runs.
    const lines: { marked: TurnRecord | null } = { marked: null }
    const read = (): Correlated => {
      const history = deps.turns.history(cardId)
      if (lines.marked === null && said.length > 0) {
        const own = ownRecord(history, submitted, before)
        if (own !== null) {
          lines.marked = own
          mark({ identity: migrationIdentityOf(own), room: said }, 'its lines')
        }
      }
      return correlate(history, submitted, before, shared)
    }
    const turn = await settled(read, { sleep, now, deadline })
    if (turn === null) {
      // The record marked is no longer this submission's alone (a twin came): the mark is taken back, never left on either.
      const held = lines.marked
      if (held !== null && ownRecord(deps.turns.history(cardId), submitted, before)?.uuid !== held.uuid) mark({ identity: migrationIdentityOf(held), room: null }, 'its lines')
      throw new Error(ROOM_REPLY_UNPROVEN)
    }
    if (asker.role !== 'agent') mark({ identity: migrationIdentityOf(turn), author: asker.username }, 'who asked')
    return roomReplyOf(turn)
  }
}
