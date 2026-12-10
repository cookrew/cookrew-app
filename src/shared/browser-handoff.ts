/**
 * A browser card an agent handed to the person (src/main/browser-handoff.ts):
 * what the HITL bar and the card itself show, on the desktop and the console.
 */
export interface BrowserHandoff {
  readonly id: string
  readonly cardId: string
  readonly cardName: string
  readonly workspaceId: string
  readonly agentId: string
  readonly agentName: string
  /** What the person should do, one line, in the agent's words. */
  readonly reason: string
  readonly startedAt: number
  readonly expiresAt: number
}

export type HandBack = 'done' | 'declined'

/** The list the stream carries, read defensively: a frame from an older or newer machine never breaks the bar. */
export function readHandoffs(raw: unknown): BrowserHandoff[] {
  if (!Array.isArray(raw)) return []
  return raw.filter((h): h is BrowserHandoff => !!h && typeof h === 'object' &&
    typeof (h as BrowserHandoff).cardId === 'string' && typeof (h as BrowserHandoff).reason === 'string' &&
    typeof (h as BrowserHandoff).agentName === 'string' && typeof (h as BrowserHandoff).cardName === 'string')
}
