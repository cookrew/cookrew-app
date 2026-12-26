import type { Doc, Line, LogEntry } from './board.mjs'

export function cursorsOf(log: readonly LogEntry[], line: string, now?: number): string[]
export function hueOf(id: string): number
export function linesBy<L>(lines: readonly L[], of: (line: L) => string | null | undefined): Map<string, L[]>
export function risingRun(numbers: readonly number[]): number[]
/** A part of a keyed list: its key, and the body of its one element (its HTML, or its text). */
export type KeyedPart = readonly [key: string, body: string]
export interface Drawn<E> { el: E; part: KeyedPart | null }
export interface KeyedDom<E> { make(body: string): E; insertBefore(el: E, next: E | null): void; remove(el: E): void }
export function documentParts(head: Record<string, unknown>, roster: unknown, lines: readonly { id: string }[]): KeyedPart[]
export function redrawKeyed<E>(drawn: readonly Drawn<E>[], now: readonly KeyedPart[], dom: KeyedDom<E>): { el: E; part: KeyedPart }[]
export function shareLine(value: unknown): string | null
export interface Snapshot { items: { text: string; status: Line['status']; result: string | null }[] }
export function snapshotOf(doc: Doc): Snapshot
export function readSnapshot(value: unknown): Snapshot | null
