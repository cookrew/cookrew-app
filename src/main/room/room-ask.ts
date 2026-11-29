import { askTerminal } from '../ask'
import { deliverAndConfirm, replyText, terminalDeliveryDeps } from '../ask-delivery'
import { migrationIdentityOf } from '../mark-migration'
import type { MarkPatch, MarkResult } from '../marks'
import type { PtySession } from '../pty'
import type { TurnTracker } from '../turn-tracker'
import type { RoomAuthor } from '../../shared/room'

/**
 * THE ROOM ASKS ITS AGENT THE WAY THE PHONE DOES (mobile-server ·
 * /api/terminal/:id/ask): askTerminal (ownerSubmit under the producer lease,
 * so the room waits its turn behind any other sender), confirmed against the
 * turn tracker by deliverAndConfirm. Then the exchange is marked with who in
 * the room asked (marks.ts `author`), so CHAT can say it.
 */

export interface RoomAskDeps {
  /** The card's session, woken if it was asleep. */
  readonly wake: (cardId: string) => Promise<PtySession | undefined>
  readonly turns: TurnTracker
  readonly nameOf: (cardId: string) => string
  readonly writeMark: (cardId: string, patch: MarkPatch) => MarkResult
}

/** How long the room waits for the agent's reply. */
export const ROOM_ASK_TIMEOUT_MS = 10 * 60_000

/**
 * WHAT THE AGENT ANSWERED: the completed turn's reply as the transcript holds
 * it (the text CHAT shows), never the screen around it when there is one —
 * the screen diff carries the previous turn and the room's own preamble
 * (found end to end 2026-11-29). The screen is the fallback for a harness
 * whose turns the tracker cannot read.
 */
export function roomReplyOf(last: { readonly reply: string } | undefined, screen: string, submitRetries: number): string {
  const said = last?.reply.trim() ?? ''
  return said.length > 0 ? said : replyText(screen, submitRetries)
}

export function roomAsk(deps: RoomAskDeps): (cardId: string, prompt: string, asker: RoomAuthor) => Promise<string> {
  return async (cardId, prompt, asker) => {
    const session = await deps.wake(cardId)
    if (!session) throw new Error('The room’s agent is not running.')
    const { reply, submitRetries } = await deliverAndConfirm({
      terminalId: cardId,
      agentName: deps.nameOf(cardId),
      prompt,
      deliver: () => askTerminal(session, prompt, { timeoutMs: ROOM_ASK_TIMEOUT_MS }),
      observe: terminalDeliveryDeps(deps.turns, (data) => session.write(data))
    })
    const last = deps.turns.history(cardId).at(-1)
    if (last !== undefined && asker.role !== 'agent') {
      try {
        deps.writeMark(cardId, { identity: migrationIdentityOf(last), author: asker.username })
      } catch (error) {
        console.error('[cookrew] room: who asked could not be marked:', error instanceof Error ? error.message : 'unknown')
      }
    }
    return roomReplyOf(last, reply, submitRetries)
  }
}
