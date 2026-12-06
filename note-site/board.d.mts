// Types for board.mjs, so the app's tests can read the board's rules.
export type Kind = 'coordinator' | 'orchestrator' | 'executor'
export interface Line {
  id: string
  text: string
  lane: 'work' | 'test' | 'release'
  parent: string | null
  for: string | null
  claim: string | null
  status: 'open' | 'doing' | 'waiting' | 'done'
  by: string | null
  /** 'cookrew': added by the app from the agent's turn. */
  via: 'cookrew' | null
  localOnly?: boolean
  result: string | null
  doneBy: string | null
  note: string | null
}
export interface LogEntry { at: number; by: string; ok: boolean; code?: number; msg: string; line: string | null; via: 'cookrew' | null }
export interface Doc {
  rev: number
  next: number
  lines: Line[]
  roster: Record<string, { kind: Kind; lane: string | null }>
  log: LogEntry[]
  last: LogEntry | null
}
export interface Result { ok: boolean; code?: number; msg: string; line: string | null }
export const KINDS: readonly Kind[]
export const LANES: readonly string[]
export const VERBS: readonly string[]
export function emptyDoc(): Doc
export function splitCommand(value: string): { name: string; rest: string } | null
export function applyOp(doc: Doc, op: { input: string; value: string; via?: 'cookrew' }, now: number): { doc: Doc; result: Result }
