import { existsSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'

/**
 * TEMP FILE THEN RENAME, as the account store writes (v2-accounts.ts · save):
 * a reader never sees half a write. The two Cookrew Cloud stores share it.
 */
export function writeAtomically(file: string, text: string): void {
  const temp = `${file}.${process.pid}.tmp`
  try {
    writeFileSync(temp, text, { mode: 0o600 })
    renameSync(temp, file)
  } catch (error) {
    try {
      if (existsSync(temp)) unlinkSync(temp)
    } catch {
      // The rename is what matters; a stranded temp file is not worth a throw.
    }
    throw error instanceof Error ? error : new Error(String(error))
  }
}
