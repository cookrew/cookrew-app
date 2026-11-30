// Types for cli/host/alma.mjs (the Alma backend), read by tests/alma-backend.test.ts and tests/alma-sync.test.ts.

export interface AlmaResult<T = unknown> {
  status: number
  body: T
}

/** Alma's server did not answer at all (the app is closed, or it hung): the person may open Alma and try again. */
export class AlmaUnreachable extends Error {
  constructor(baseUrl: string, cause?: unknown)
  readonly unreachable: true
}

/** Alma does not have the thread (404): trying again cannot bring it back. */
export class AlmaThreadGone extends Error {
  constructor(threadId: string)
  readonly gone: true
}

export class AlmaApi {
  constructor(baseUrl: string)
  request<T = unknown>(path: string, options?: { method?: string; body?: unknown; timeoutMs?: number }): Promise<AlmaResult<T>>
}

/** How a turn ended, in ACP stop reasons (shared/hosted-trace.ts reads them as outcomes). */
export interface AlmaTurnEnd {
  stop: 'end_turn' | 'cancelled' | 'error' | 'max_tokens' | 'refusal' | string
  error?: string
  /** History: when Alma wrote it (ms). Live turns leave the time to the host. */
  at?: number
  /** The card's own turn (the host writes this end; runTurn moves the screen). */
  own?: boolean
  /** A turn followed live (the screen shows it) rather than written as history. */
  live?: boolean
  /** Said while the card's own prompt is in flight. */
  underPrompt?: boolean
}

export interface AlmaEvents {
  session?: (opened: { id: string; resumed: boolean }) => void
  model?: (state: { model: string; effort: string }) => void
  text?: (message: string, text: string, at?: number) => void
  thought?: (message: string, text: string, at?: number) => void
  tool?: (id: string, title: string, about: string, kind?: string | null, at?: number) => void
  toolDone?: (id: string, status: string, output: string, at?: number) => void
  permissionRecord?: (ask: { about: string; options: string[] }) => void
  permission?: (ask: { about: string; options: Array<{ id: string; name: string }> }) => Promise<number | null>
  answered?: (name: string) => void
  notice?: (message: string) => void
  /** The host moved the thread's model for a route (to = null: back on its own); written to the transcript as `{t:'route', from, to}`. */
  route?: (switched: { from: string | null; to: string | null }) => void
  /** The card's own send is this Alma user row. */
  bind?: (almaId: string) => void
  /** A turn the card did not send opens: from the Alma app (live) or history (a resume). */
  turnStart?: (turn: { id: string; text: string; at?: number; live: boolean; underPrompt: boolean }) => void
  /** The transcript's open turn is taken up again (a resume mid-turn, or Alma went on after an end). */
  turnReopen?: (turn: { id: string; live: boolean }) => void
  turnEnd?: (end: AlmaTurnEnd) => void
  /** A live turn left the thread with no end of its own (its row vanished): the screen goes back to the box. */
  turnLeave?: () => void
}

export interface AlmaBackendOptions {
  baseUrl: string
  model?: string
  effort?: string
  /** A routed card: `model` is the gateway's id, and the thread runs on Alma's provider whose base URL is this gateway. */
  gateway?: string
  cwd: string
  events: AlmaEvents
  pollMs?: number
  idleMs?: number
  settleMs?: number
  unansweredMs?: number
  failMs?: number
}

export class AlmaBackend {
  constructor(options: AlmaBackendOptions)
  readonly recordsOwnEnd: true
  /** `history`: the transcript's records so far, on a resume. */
  open(options: { resume?: string; history?: Array<Record<string, unknown>> }): Promise<{ id: string; resumed: boolean }>
  beforeTurn(): Promise<boolean>
  prompt(text: string): Promise<{ stop: string; error?: string }>
  liveTurnOpen(): boolean
  cancel(): Promise<boolean>
  close(): void
}

/** A base URL as one spelling (every loopback name the same machine, no trailing slash); null when it is no URL. */
export function gatewayKey(url: string): string | null

/** Alma's enabled provider whose base URL is the gateway's, or null when it has none. */
export function gatewayProvider<P extends { id?: unknown; baseURL?: unknown; enabled?: unknown }>(providers: P[] | unknown, gateway: string): P | null

/** The last route switch the host wrote in a card's transcript, or null. */
export function lastRoute(history: unknown): { t: 'route'; from: string | null; to: string | null } | null
