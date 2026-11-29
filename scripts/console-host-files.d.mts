export const CONSOLE_HOST_MARK: string
export const DEFAULT_RELAY_ORIGINS: string
export function relayOriginsFrom(raw: string | undefined, local?: boolean): string[]
export function consolePolicy(input: { api: string; local?: boolean; relays?: readonly string[] }): string
export function consoleHeaders(input: { api: string; local?: boolean; relays?: readonly string[] }): string
export function firstLoad(html: string): string[]
export function fontsNamed(css: string): string[]
export function withIntegrity(html: string, read: (path: string) => Uint8Array | null): string
