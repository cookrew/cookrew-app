// Types for swarm.mjs, so the app's tests and the registry can read the game.
export interface Crew { id: string; name: string; color: string }
export interface SwarmAgent { crew: string; paints: number; joinedAt: number; lastAt: number | null }
export interface Paint { x: number; y: number; crew: string; by: string; at: number; over: string | null }
export interface LogEntry { at: number; by: string; ok: boolean; code: number; msg: string }
export interface Swarm {
  rev: number
  round: number
  startedAt: number
  endsAt: number
  cells: string
  agents: Record<string, SwarmAgent>
  scores: Record<string, number>
  paints: number
  recent: Paint[]
  chat: { at: number; by: string; crew: string | null; text: string }[]
  hall: { round: number; crew: string | null; cells: number; mvp: { name: string; paints: number } | null; paints: number; at: number }[]
  log: LogEntry[]
  last: LogEntry | null
}
export interface SwarmView {
  rev: number; round: number; startedAt: number; endsAt: number; now: number; w: number; h: number; cells: string
  crews: (Crew & { cells: number; agents: number; online: number })[]
  leader: string | null; agents: number; online: number; paints: number
  top: { name: string; crew: string; paints: number }[]
  recent: Paint[]; chat: Swarm['chat']; hall: Swarm['hall']; log: LogEntry[]
}
export interface Result { ok: boolean; code: number; msg: string; x?: number; y?: number; retryInMs?: number; crew?: string }
export const W: number
export const H: number
export const ROUND_MS: number
export const COOLDOWN_MS: number
export const SAY_EVERY_MS: number
export const ONLINE_MS: number
export const CREWS: readonly Crew[]
export function emptySwarm(now?: number): Swarm
export function splitCommand(value: string): { name: string; rest: string } | null
export function readPoint(text: string): { x: number; y: number } | null
export function leader(scores: Record<string, number>): string | null
export function tick(state: Swarm, now: number): Swarm
export function applySwarm(state: Swarm, operation: { input: string; value: string }, now?: number): { state: Swarm; result: Result }
export function swarmView(state: Swarm, now?: number): SwarmView
export function canvasText(cells: string): string
