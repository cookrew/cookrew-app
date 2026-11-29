import type { TrustOutcome } from './claude-trust'
import type { LaunchFailure } from '../shared/launch-failure'

/**
 * A CARD HELD FOR ITS FOLDER STARTS ONCE THE FOLDER IS TRUSTED (2026-11-29: in a
 * sandbox, a card held for `folder-untrusted` was trusted and then never spawned,
 * and agent:recover answered spawned:false). The person's yes is the start: when
 * the trust took and nothing else stands in the way, the card boots, and the
 * first prompt it was made with goes in once its composer is drawn.
 */

export interface AfterTrust {
  readonly outcome: TrustOutcome
  /** The card's block, looked at again after the trust. */
  readonly failure: LaunchFailure | null
  /** It has a pane already. */
  readonly live: boolean
  /** A close of it is under way. */
  readonly closing: boolean
  /** Its workspace boots its terminals now (index.ts · bootsTerminalsFor). */
  readonly resident: boolean
}

/** Should the card be spawned now that its folder was trusted? */
export function spawnAfterTrust(card: AfterTrust): boolean {
  const took = card.outcome === 'trusted' || card.outcome === 'already-trusted'
  return took && card.failure === null && !card.live && !card.closing && card.resident
}

/** Was this card stopped by its folder's trust question, and nothing else? */
export const heldForTrust = (failure: Pick<LaunchFailure, 'kind'> | null | undefined): boolean => failure?.kind === 'folder-untrusted'

/**
 * The first prompts of cards that could not start for their folder, by card id:
 * one each, taken once, dropped with the card.
 */
export class HeldPrompts {
  private readonly held = new Map<string, string>()

  hold(cardId: string, words: string): void {
    if (words.trim() !== '') this.held.set(cardId, words)
  }

  /** The words, once: a second take is null. */
  take(cardId: string): string | null {
    const words = this.held.get(cardId) ?? null
    this.held.delete(cardId)
    return words
  }

  drop(cardId: string): void {
    this.held.delete(cardId)
  }

  has(cardId: string): boolean {
    return this.held.has(cardId)
  }
}
