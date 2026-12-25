import type { IncomingMessage, Server, ServerResponse } from 'node:http'
import type { Snapshot } from './local.mjs'
import type { Doc, Result } from './board.mjs'

/** One agent of the workspace as the sheet shows it (page.html · Agents). */
export interface NoteAgent {
  /** Its name on the sheet (todo-board.ts · boardName). */
  name: string
  /** waiting: it needs the owner; working: its turn runs; replied; idle; offline: no live pane. */
  state: 'waiting' | 'working' | 'replied' | 'idle' | 'offline'
  harness: string
  role: string | null
  orch: boolean
  /** The workspace whose sheet lists it (the Board's row said where it lives). */
  workspace: string | null
  turns: number
  /** When its state last changed (ms since the epoch), or null when not known. */
  since: number | null
  /** Its latest output in a line: the status, a tool, a message. */
  tail: string | null
  /** What it waits on the owner for, while waiting. */
  ask: string | null
}

export function createLocalNoteServer(options: {
  data: string
  assets?: string
  browserOnly?: boolean
  agentIds?: (doc: string) => Record<string, string>
  agents?: (doc: string) => NoteAgent[]
  saveCloud?: (snapshot: Snapshot) => Promise<{ status: number; body: { id?: string; url?: string; msg?: string } }>
  /** Answers `/t/…`, the tables an agent hosts on this computer; false when the address is none of them. */
  tables?: (request: IncomingMessage, response: ServerResponse, url: URL) => boolean
}): Server & {
  /** An agent's new name on a workspace's sheet: the lines kept under its card id, and its kind, follow. */
  renameAgent(doc: string, id: string, was: string, name: string): void
  /** A workspace's sheet as its page shows it (the document, and the machine's crew beside it); null for a bad name. */
  sheet(doc: string): (Doc & { agentIds?: Record<string, string>; agents?: NoteAgent[] }) | null
  /** One command applied to a workspace's sheet, from the daemon itself: it may carry the person's mark. */
  apply(doc: string, op: { input: string; value: string; owner?: boolean }): Result
}
