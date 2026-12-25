import { promptFingerprint, type DispatchRecord, type FinalTurnAnswer } from './dispatch'
import type { TurnRecord } from '../shared/turn'

/**
 * AN ASK LEFT OPEN BY THE LAST RUN, TAKEN UP AGAIN. The app updates itself
 * several times a day; the agents live on in herdr and answer, and their
 * askers were told "app quit" (28 of 283 asks in nine days, 17 of them
 * answered). The row keeps the time it was armed and the hash of its exact
 * bytes; the agent's own file keeps the turn. Same bytes, same bound as the
 * live closer (turn-tracker.ts · answersDispatch), read once at the start.
 *
 * A WRONG "DONE" IS WORSE THAN AN HONEST "INTERRUPTED": whatever is not proven
 * here is null, and the row is stamped as it always was.
 */

/** The turn that took an ask in: its prompt as delivered, and how it ended; `final` absent while it is open. */
export interface OwnTurn {
  readonly prompt: string
  readonly final?: FinalTurnAnswer
}

/** The harness's clock against ours, as the live closer allows it. */
const ARM_SLACK_MS = 5_000

/** The words of this ask in a turn: its prompt, or words it took in while it ran. */
function wordsOf(turn: TurnRecord, hash: string, since: number): string | null {
  const ours = (words: string): boolean => words.length > 0 && promptFingerprint(words) === hash
  if (turn.startedAt >= since && ours(turn.prompt)) return turn.prompt
  return turn.absorbed?.find((taken) => taken.at >= since && ours(taken.words))?.words ?? null
}

/**
 * The one turn of `history` (the agent's own file) that answers the row, or
 * null: none, more than one (the same words sent again), or one whose end is
 * only a guess. A turn closed by nothing but the next prompt counts as done
 * while one process ran it; when the agent's process began after its last
 * line, it may have been cut off.
 */
export function ownTurnOf(
  history: readonly TurnRecord[],
  row: Pick<DispatchRecord, 'promptHash' | 'createdAt'>,
  processStartedAt: number | null
): OwnTurn | null {
  const hash = row.promptHash
  if (hash === undefined) return null
  const since = row.createdAt - ARM_SLACK_MS
  const found = history.flatMap((turn) => {
    const prompt = wordsOf(turn, hash, since)
    return prompt === null ? [] : [{ turn, prompt }]
  })
  if (found.length !== 1) return null
  const [{ turn, prompt }] = found
  if (turn.final !== true) return { prompt }
  const newest = turn === history[history.length - 1]
  if (!newest && turn.outcome === undefined && processStartedAt !== null && processStartedAt > turn.endedAt) return null
  return {
    prompt,
    final: {
      turnIndex: turn.index,
      ...(turn.uuid !== undefined ? { uuid: turn.uuid } : {}),
      ...(turn.outcome !== undefined ? { outcome: turn.outcome } : {}),
      ...(turn.reply.length > 0 ? { reply: turn.reply } : {})
    }
  }
}

export interface TakeUpDeps {
  /** The rows the last run left open. */
  held(): readonly DispatchRecord[]
  /** Watch the agent's own file; false when it has none that proves an end. */
  watch(agentId: string): boolean
  /** That file has been read whole. */
  read(agentId: string): boolean
  history(agentId: string): readonly TurnRecord[]
  /** When the agent's process began; null when not known. */
  processStartedAt(agentId: string): number | null
  /** An open turn still moves (TurnTracker.ownTurnMoving). */
  moving(row: DispatchRecord, prompt: string): boolean
  /** Close the row with the turn's end, watch it on, or (null) stamp it. */
  settle(dispatchId: string, turn: OwnTurn | null): void
  sleep?(ms: number): Promise<void>
}

const LOOK_MS = 1_000
/** How long a file may take to be read after a start, with every other agent's beside it. */
const READ_WITHIN_MS = 90_000

/** Settle every row the last run left open, each by its own agent's file. */
export async function takeUpAsks(deps: TakeUpDeps): Promise<void> {
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)))
  const one = async (row: DispatchRecord): Promise<OwnTurn | null> => {
    if (!deps.watch(row.agentId)) return null
    for (let waited = 0; !deps.read(row.agentId); waited += LOOK_MS) {
      if (waited >= READ_WITHIN_MS) return null
      await sleep(LOOK_MS)
    }
    const turn = ownTurnOf(deps.history(row.agentId), row, deps.processStartedAt(row.agentId))
    return turn === null || turn.final !== undefined || deps.moving(row, turn.prompt) ? turn : null
  }
  await Promise.all(
    deps.held().map(async (row) => {
      const turn = await one(row).catch((error: unknown) => {
        console.error(`An ask left open was not taken up (${row.id}):`, error)
        return null
      })
      deps.settle(row.id, turn)
    })
  )
}
