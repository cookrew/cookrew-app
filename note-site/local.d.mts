import type { Doc, Line, LogEntry } from './board.mjs'

export function cursorsOf(log: readonly LogEntry[], line: string, now?: number): string[]
export function hueOf(id: string): number
export function shareLine(value: unknown): string | null
export interface Snapshot { items: { text: string; status: Line['status']; result: string | null }[] }
export function snapshotOf(doc: Doc): Snapshot
export function readSnapshot(value: unknown): Snapshot | null
