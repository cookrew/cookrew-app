export interface WindowsCheck {
  what: string
  ok: boolean
  why?: string
}
export const ELECTRON_FILES: readonly string[]
export function peArch(bytes: Buffer): 'x64' | 'arm64' | 'other' | null
export function isGoBinary(bytes: Buffer): boolean
export function checkWindowsFolder(
  dir: string,
  options?: { arch?: 'x64' | 'arm64'; version?: string | null; run?: ((bin: string, args: string[]) => string) | null }
): WindowsCheck[]
