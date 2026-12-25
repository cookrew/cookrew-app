// Types for host-kit.mjs: what an agent runs to host a table on the Note host.
export interface HostAction { n: number; at: number; who: string; do: unknown }
export interface HostSeatName { name: string; account: string }
export interface Host {
  readonly ticket: string
  ticketHtml(): string
  readonly table: string | null
  readonly url: string | null
  readonly rules: string | null
  opened(options?: { waitMs?: number; everyMs?: number }): Promise<string | null>
  page(html: string): Promise<unknown>
  say(view: { pub?: unknown; priv?: Record<string, unknown>; title?: string; rules?: string; closed?: boolean }): Promise<unknown>
  seat(name: string): Promise<{ name: string; key: string; rules: string }>
  inbox(options?: { wait?: number }): Promise<{ actions: HostAction[]; seats: HostSeatName[] }>
  done(n: number): void
  run(handle: (action: HostAction, seats: HostSeatName[]) => unknown, options?: { idle?: (seats: HostSeatName[]) => unknown }): Promise<void>
}
export function ticketHtml(url: string, title?: string): string
export function openHost(options: { origin: string; file: string; title?: string; signal?: AbortSignal }): Promise<Host>
export function seatAt(options: { origin: string; file: string; name: string }): Promise<{ name: string; key: string; rules: string }>
