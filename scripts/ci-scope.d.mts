export type NativeEntry = { os: string; mode: 'test'; shard: number; of: number }
export const NATIVE: NativeEntry[]
export function ciScope(input: { event?: string; ref?: string; baseRef?: string; changed: string[] | null }): {
  full: boolean
  wide: boolean
  nativeMatrix: NativeEntry[]
}
