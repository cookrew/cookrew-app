// Types for board.mjs, so the app's tests can read the board's rules.
export type Kind = 'coordinator' | 'orchestrator' | 'executor'
export interface Line {
  id: string
  text: string
  lane: 'work' | 'test' | 'release'
  parent: string | null
  for: string | null
  claim: string | null
  /** The card id of the agent that holds it, when the machine knew it; what a rename goes by. */
  claimId?: string | null
  status: 'open' | 'doing' | 'waiting' | 'review' | 'done'
  by: string | null
  /** 'cookrew': added by the app from the agent's turn. */
  via: 'cookrew' | null
  localOnly?: boolean
  result: string | null
  doneBy: string | null
  doneById?: string | null
  note: string | null
  /** The cards the agent's turn made, shown in the result (board-turns.ts). */
  artifacts?: Artifact[]
}
export interface Artifact { id: string; kind: 'browser' | 'note'; name: string; url: string | null }
export interface LogEntry { at: number; by: string; ok: boolean; code?: number; msg: string; line: string | null; via: 'cookrew' | null }
export interface Doc {
  rev: number
  next: number
  lines: Line[]
  roster: Record<string, { kind: Kind; lane: string | null; id?: string }>
  log: LogEntry[]
  last: LogEntry | null
}
export interface Result { ok: boolean; code?: number; msg: string; line: string | null }
export const KINDS: readonly Kind[]
export const LANES: readonly string[]
export const VERBS: readonly string[]
export const MAX_ARTIFACTS: number
export function artifactsOf(value: unknown): Artifact[]
export function emptyDoc(): Doc
export function splitCommand(value: string): { name: string; rest: string } | null
export function renameAgent(doc: Doc, id: string, was: string, name: string): Doc
export function applyOp(doc: Doc, op: { input: string; value: string; via?: 'cookrew'; artifacts?: unknown; owner?: boolean }, now: number, crew?: Readonly<Record<string, string>> | null): { doc: Doc; result: Result }
