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
  /**
   * 'agent': the ordinary handoff (an agent paused on a page); its sign-ins are
   * shared to the account's other cards when it is handed back, as before.
   * 'signin': the person signs in to the ORIGINAL Mac browser themselves (e.g.
   * from the phone, over the remote view); the session stays in that one browser
   * and is NEVER exported to other cards on hand-back.
   */
  readonly kind: HandoffKind
}

export type HandoffKind = 'agent' | 'signin'

export type HandBack = 'done' | 'declined'

/** A kind absent (an older machine) or unknown reads as the ordinary 'agent'. */
export function handoffKind(raw: unknown): HandoffKind {
  return raw === 'signin' ? 'signin' : 'agent'
}

/**
 * Whether handing this one back shares its sign-ins to the account's other
 * cards. A 'signin' handoff never does: its session is the one browser's own.
 */
export function handoffSharesSignins(kind: HandoffKind): boolean {
  return kind !== 'signin'
}

/** The list the stream carries, read defensively: a frame from an older or newer machine never breaks the bar. */
export function readHandoffs(raw: unknown): BrowserHandoff[] {
  if (!Array.isArray(raw)) return []
  return raw
    .filter((h): h is BrowserHandoff => !!h && typeof h === 'object' &&
      typeof (h as BrowserHandoff).cardId === 'string' && typeof (h as BrowserHandoff).reason === 'string' &&
      typeof (h as BrowserHandoff).agentName === 'string' && typeof (h as BrowserHandoff).cardName === 'string')
    .map((h) => ({ ...h, kind: handoffKind((h as BrowserHandoff).kind) }))
}
