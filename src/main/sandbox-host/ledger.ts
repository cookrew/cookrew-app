import { readFileSync } from 'node:fs'
import { writeFileAtomic } from '../atomic-file'

/**
 * WHICH ACCOUNT DEVICE EACH SANDBOX BECAME, AS THIS HOST SAW IT (security review
 * H1). A sandbox's state.json is the sandbox's own words, and a sandbox is a
 * computer someone else's agent works in: the id it names is recorded the first
 * time it names one, and never changed by a later claim. Taking a sandbox away
 * removes only that recorded device, and only once the registry agrees it is
 * this host's sandbox (host.ts · destroy).
 *
 * On disk: ~/.cookrew/sandbox-devices.json, 0600, `{ sandboxId: deviceId }`.
 */

export const SANDBOX_LEDGER_FILE = 'sandbox-devices.json'

export interface SandboxLedger {
  deviceOf(sandboxId: string): string | null
  /** The id kept for it: the one given, unless another was kept first. */
  record(sandboxId: string, deviceId: string): string
  forget(sandboxId: string): void
}

type Book = Readonly<Record<string, string>>

function ledgerOver(read: () => Book, write: (book: Book) => void): SandboxLedger {
  return {
    deviceOf: (sandboxId) => read()[sandboxId] ?? null,
    record: (sandboxId, deviceId) => {
      const book = read()
      const kept = book[sandboxId]
      if (kept !== undefined) return kept
      write({ ...book, [sandboxId]: deviceId })
      return deviceId
    },
    forget: (sandboxId) => {
      const book = read()
      if (book[sandboxId] === undefined) return
      write(Object.fromEntries(Object.entries(book).filter(([id]) => id !== sandboxId)))
    }
  }
}

export function memoryLedger(): SandboxLedger {
  let book: Book = {}
  return ledgerOver(() => book, (next) => {
    book = next
  })
}

const bookOf = (raw: unknown): Book =>
  typeof raw === 'object' && raw !== null && !Array.isArray(raw)
    ? Object.fromEntries(Object.entries(raw).filter((pair): pair is [string, string] => typeof pair[1] === 'string'))
    : {}

export function fileLedger(file: string): SandboxLedger {
  const read = (): Book => {
    try {
      return bookOf(JSON.parse(readFileSync(file, 'utf8')))
    } catch {
      return {}
    }
  }
  return ledgerOver(read, (book) => writeFileAtomic(file, `${JSON.stringify(book)}\n`))
}
