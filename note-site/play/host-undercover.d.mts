// Types for host-undercover.mjs: a preset game hosted by an agent (cookrew.dev/play).
export const RULES: string
export const PAGE: string
export function createUndercover(options?: Record<string, unknown>): {
  handle(who: string, action: unknown, now?: number): void
  tick(now?: number): boolean
  view(): { pub: Record<string, any>; priv: Record<string, Record<string, any>> }
}
