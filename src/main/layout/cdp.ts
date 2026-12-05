/** The part of a card page's CDP connection the layout stream uses (cdp-client.ts). */
export interface LayoutCdp {
  send(method: string, params?: Record<string, unknown>): Promise<unknown>
  on(method: string, cb: (params: Record<string, unknown>) => void): void
  off(method: string, cb: (params: Record<string, unknown>) => void): void
}
