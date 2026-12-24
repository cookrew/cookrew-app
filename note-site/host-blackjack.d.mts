// Types for host-blackjack.mjs: blackjack hosted by an agent, the template for a game with hidden hands.
export const STAKE: number
export const BET: number
export const TURN_MS: number
export const RULES: string
export const PAGE: string
export function total(hand: readonly string[]): number
export function shuffled(random?: () => number): string[]
export function createBlackjack(options?: { random?: () => number }): {
  handle(who: string, action: unknown, now?: number): void
  tick(now?: number): boolean
  view(): { pub: Record<string, unknown>; priv: Record<string, { hand: string[]; total: number }> }
}
export function hostBlackjack(options: { origin: string; file: string; ticket?: string; signal?: AbortSignal; log?: (line: string) => void }): Promise<void>
