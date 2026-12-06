export interface LinuxCheck {
  what: string
  ok: boolean
  why?: string
}
export const LINUX_ARCHIVE_BUDGET_MIB: number
export const TEMPLATE_BASE: string
export const LINUX_GLIBC_FLOOR: string
export function glibcNeeded(bytes: Buffer): string | null
export const ELECTRON_FILES: readonly string[]
export function elfArch(bytes: Buffer): 'x64' | 'arm64' | 'other' | null
export function isGoBinary(bytes: Buffer): boolean
export function checkLinuxFolder(
  dir: string,
  options?: { arch?: 'x64' | 'arm64'; run?: ((bin: string, args: string[]) => string) | null }
): LinuxCheck[]
export function checkArchiveSize(bytes: number, budgetMiB?: number): LinuxCheck
