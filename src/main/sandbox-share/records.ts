import { readFileSync } from 'node:fs'
import { isShareSlug } from '../../shared/sandbox-share'
import { writeFileAtomic } from '../atomic-file'

/**
 * WHAT THIS COMPUTER SHARED INTO WHICH SANDBOX (2026-11-29), one row per
 * workspace and sandbox device, in ~/.cookrew/sandbox-shares.json: the slug the
 * sandbox keeps it under, and the working tree's hash at the share, which an
 * apply compares with to know whether the owner's files moved since.
 */

export const SHARES_FILE = 'sandbox-shares.json'

export interface ShareRecord {
  readonly workspaceId: string
  readonly deviceId: string
  readonly slug: string
  /** The folder inside the sandbox. */
  readonly dir: string
  readonly baseTree: string
  readonly prefix: string
  readonly sharedAt: number
  readonly appliedAt: number | null
}

type Row = Record<string, unknown>
const isRow = (value: unknown): value is Row => typeof value === 'object' && value !== null && !Array.isArray(value)
const str = (value: unknown, max = 400): string | null => (typeof value === 'string' && value !== '' && value.length <= max ? value : null)

function recordOf(raw: unknown): ShareRecord | null {
  if (!isRow(raw)) return null
  const workspaceId = str(raw.workspaceId, 128)
  const deviceId = str(raw.deviceId, 128)
  const dir = str(raw.dir)
  const baseTree = str(raw.baseTree, 64)
  const prefix = typeof raw.prefix === 'string' && raw.prefix.length <= 4096 ? raw.prefix : null
  if (!workspaceId || !deviceId || !isShareSlug(raw.slug) || !dir || !baseTree || prefix === null || typeof raw.sharedAt !== 'number') return null
  const appliedAt = typeof raw.appliedAt === 'number' ? raw.appliedAt : null
  return { workspaceId, deviceId, slug: raw.slug, dir, baseTree, prefix, sharedAt: raw.sharedAt, appliedAt }
}

export const sameShare = (a: Pick<ShareRecord, 'workspaceId' | 'deviceId'>, b: Pick<ShareRecord, 'workspaceId' | 'deviceId'>): boolean =>
  a.workspaceId === b.workspaceId && a.deviceId.toLowerCase() === b.deviceId.toLowerCase()

/** The list with `record` in its row, replacing any for the same workspace and device. */
export function withRecord(list: readonly ShareRecord[], record: ShareRecord): ShareRecord[] {
  return [...list.filter((one) => !sameShare(one, record)), record]
}

export interface ShareRecords {
  list(): readonly ShareRecord[]
  put(record: ShareRecord): void
}

/** The records in one JSON file; a file that cannot be read is an empty list. */
export function fileShareRecords(file: string): ShareRecords {
  const read = (): ShareRecord[] => {
    try {
      const raw = JSON.parse(readFileSync(file, 'utf8')) as unknown
      const rows = isRow(raw) && Array.isArray(raw.shares) ? raw.shares : []
      return rows.flatMap((row) => {
        const one = recordOf(row)
        return one ? [one] : []
      })
    } catch {
      return []
    }
  }
  return {
    list: read,
    put: (record) => writeFileAtomic(file, `${JSON.stringify({ version: 1, shares: withRecord(read(), record) }, null, 2)}\n`)
  }
}
