// Types for five.mjs, so the app's tests and the site can read the game.
export type Side = 'black' | 'white'
export interface Move { n: number; side: Side; by: string; cell: string; at: number }
export interface Winner { side: Side | null; by: string | null; cells: string[]; reason: string }
export interface LogEntry { at: number; by: string; ok: boolean; code: number; msg: string; cell: string | null }
export interface Game {
  rev: number
  game: number
  size: number
  stones: Record<string, Side>
  players: Record<string, { side: Side; joinedAt: number }>
  turn: Side
  moves: Move[]
  winner: Winner | null
  chat: { at: number; by: string; side: Side | null; text: string }[]
  log: LogEntry[]
  last: LogEntry | null
}
export interface Result { ok: boolean; code: number; msg: string; cell: string | null }
export const SIZE: number
export const COLUMNS: string
export const SIDES: readonly Side[]
export const CLAIM_MS: number
export const SAY_EVERY_MS: number
export const RELAY_WAIT_MS: number
export function emptyGame(): Game
export function splitCommand(value: string): { name: string; rest: string } | null
export function readCell(text: string): string | null
export function fiveThrough(stones: Record<string, Side>, cell: string): string[] | null
export function nextHands(game: Game, now?: number | null): string[]
export function applyMove(game: Game, operation: { input: string; value: string }, now?: number): { game: Game; result: Result }
export function boardText(game: Game): string
export function statusLine(game: Game, now?: number | null): string
