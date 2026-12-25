export interface PerfLine { name: string; p50: number; p95?: number; p98?: number }
export function readReport(text: string): Map<string, PerfLine>
export function median(xs: readonly number[]): number | null
export function compare(today: ReadonlyMap<string, PerfLine>, earlier: readonly ReadonlyMap<string, PerfLine>[], over?: number): { name: string; ratio: number; base: number; now: number }[]
export const FLOOR_MS: number
export function compared(today: ReadonlyMap<string, PerfLine>, earlier: readonly ReadonlyMap<string, PerfLine>[]): string[]
export function headline(today: ReadonlyMap<string, PerfLine>, earlier: readonly ReadonlyMap<string, PerfLine>[]): string
