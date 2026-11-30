import { askTerminal } from '../ask'
import { deliverAndConfirm, terminalDeliveryDeps } from '../ask-delivery'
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
