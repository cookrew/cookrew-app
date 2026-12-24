/**
 * THE ANSWER TO AN ASK IS THE TURN'S OWN REPLY, NOT THE SCREEN.
 *
 * A blocking `cookrew ask` used to return the mirror diff: the text the pane
 * painted between the prompt and quiet. For a short turn that is the reply.
 * For a long one (seven minutes of tool calls in a Telegram card, 2026-12-18)
 * it is the tail of a redrawn TUI, and the caller printed nothing it could
 * use, while the transcript held the agent's real answer. The dispatch route
 * already answers from the transcript; this gives the blocking ask the same
 * source, with the screen as the fallback for an agent that has none.
 *
 * The answering turn is found by its prompt, never by "the newest turn": an
 * agent can take a turn of its own (a monitor event) in the same minutes, and
 * that turn's reply is not the answer to this ask.
 */
import type { TurnRecord } from '../shared/turn'

/** How much of a prompt identifies it: a harness may wrap or trim a long one. */
const HEAD = 120

function squeeze(text: string): string {
  return text.replace(/\s+/g, ' ').trim()
}

/** Does this recorded prompt carry the prompt we sent? */
export function promptMatches(recorded: string, sent: string): boolean {
  const want = squeeze(sent).slice(0, HEAD)
  if (want.length === 0) return false
  const got = squeeze(recorded)
  return got.includes(want) || (got.length >= 20 && want.startsWith(got.slice(0, HEAD)))
}

/**
 * The reply of the newest FINISHED turn our prompt started, at or after `since`;
 * null when there is none, or it said nothing (the caller falls back).
 */
export function transcriptReply(history: readonly TurnRecord[], sent: string, since: number): string | null {
  for (let i = history.length - 1; i >= 0; i -= 1) {
    const turn = history[i]
    if (turn.endedAt < since) break
    if (turn.startedAt < since - 5_000) continue
    if (turn.final !== true || !promptMatches(turn.prompt, sent)) continue
    return turn.reply.trim().length > 0 ? turn.reply : null
  }
  return null
}

/**
 * Wait briefly for the transcript to catch up with the pane: the turn has ended
 * on screen, and its record lands when the transcript is read next.
 */
export async function awaitTranscriptReply(
  history: () => readonly TurnRecord[],
  sent: string,
  since: number,
  opts: { waitMs?: number; stepMs?: number } = {}
): Promise<string | null> {
  const stepMs = opts.stepMs ?? 250
  let deadline: number | null = null
  for (;;) {
    let found: string | null = null
    try {
      const turns = history()
      found = transcriptReply(turns, sent, since)
      // Only a transcript-backed agent (records carry the session uuid) is worth
      // waiting for; a screen-scraped one answers with the screen at once.
      deadline ??= Date.now() + (turns.some((t) => t.uuid !== undefined) ? (opts.waitMs ?? 3_000) : 0)
    } catch {
      return null
    }
    if (found !== null || Date.now() >= deadline) return found
    await new Promise((resolve) => setTimeout(resolve, stepMs))
  }
}

/**
 * The first line of what a caller gets when the wait is over and the turn is
 * not: a pane quiet long enough (or a caller out of time) reads as the end of
 * a turn, and the screen came back as if it were the answer. Null unless our
 * prompt's own turn stands open in the agent's transcript.
 */
export function stillWorkingLine(history: readonly TurnRecord[], sent: string, since: number, agentName: string, now: number): string | null {
  const own = history.findLast((turn) => turn.startedAt >= since - 5_000 && promptMatches(turn.prompt, sent))
  if (own === undefined || own.uuid === undefined || own.final === true) return null
  const minutes = Math.floor((now - since) / 60_000)
  return `(${agentName} is still working${minutes > 0 ? ` after ${minutes} min` : ''}: this is not its answer, only its screen so far)`
}
