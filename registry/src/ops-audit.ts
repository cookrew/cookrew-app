import { appendFileSync, closeSync, existsSync, fstatSync, openSync, readSync } from 'node:fs'
import path from 'node:path'

/**
 * WHO LOOKED (owner 2026-12-20): every operator read appends one line here —
 * when, which operator account, which route, which page of users or which
 * single user. Never a byte of what was answered. Append-only: this process
 * opens the file for appending and nothing else, so no entry is rewritten.
 *
 * One JSON object per line, 0600, in the registry's data directory. The panel
 * shows the newest entries at its foot (`recent`, read from the file's tail).
 */

export const OPS_AUDIT_FILE = 'ops-audit.log'
const TAIL_BYTES = 64 * 1024

export interface OpsAuditEntry {
  readonly at: number
  readonly by: string
  readonly route: string
  readonly page?: number
  readonly user?: string
}

export interface OpsAudit {
  record(entry: OpsAuditEntry): void
  recent(count: number): readonly OpsAuditEntry[]
}

const isEntry = (value: unknown): value is OpsAuditEntry => {
  if (typeof value !== 'object' || value === null) return false
  const v = value as Record<string, unknown>
  return typeof v.at === 'number' && typeof v.by === 'string' && typeof v.route === 'string'
}

const parsed = (line: string): OpsAuditEntry | null => {
  try {
    const value: unknown = JSON.parse(line)
    return isEntry(value) ? value : null
  } catch {
    return null
  }
}

function tailOf(file: string): string {
  if (!existsSync(file)) return ''
  const fd = openSync(file, 'r')
  try {
    const size = fstatSync(fd).size
    const length = Math.min(size, TAIL_BYTES)
    const buffer = Buffer.alloc(length)
    readSync(fd, buffer, 0, length, size - length)
    const text = buffer.toString('utf8')
    // A tail cut mid-line starts with half an entry: drop it.
    return length < size ? text.slice(text.indexOf('\n') + 1) : text
  } finally {
    closeSync(fd)
  }
}

/** The audit file in `dir`. A write that fails is said on `note` and never blocks the read it records. */
export function openOpsAudit(dir: string, note: (message: string) => void = () => undefined): OpsAudit {
  const file = path.join(dir, OPS_AUDIT_FILE)
  return {
    record: (entry) => {
      try {
        appendFileSync(file, `${JSON.stringify(entry)}\n`, { mode: 0o600 })
      } catch (error) {
        note(`ops audit write failed: ${error instanceof Error ? error.name : 'unknown'}`)
      }
    },
    recent: (count) =>
      tailOf(file)
        .split('\n')
        .map(parsed)
        .filter((e): e is OpsAuditEntry => e !== null)
        .slice(-count)
        .reverse()
  }
}
