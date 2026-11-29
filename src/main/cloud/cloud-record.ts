import { readFileSync } from 'node:fs'
import { writeFileAtomic } from '../atomic-file'

/**
 * WHAT THIS APP KNOWS OF ITS COOKREW CLOUD PASS, never the pass itself
 * (~/.cookrew/cloud-models.json, 0600):
 *
 *   owner   the Magpie `cookrew` entry is this app's (magpie-provider.ts · claim),
 *           and the pass in it was minted for THIS registry, username and device
 *           (security review M4: any other identity drops it)
 *   revoke  a pass this app could not get revoked yet, and where: told again
 *           later, while that registry and device are signed in here (L9)
 */

export const CLOUD_RECORD_FILE = 'cloud-models.json'

export interface PassIdentity {
  readonly registry: string
  readonly username: string
  readonly deviceId: string
}

export interface CloudRecord {
  readonly owner: (PassIdentity & { readonly at: number }) | null
  readonly revoke: { readonly registry: string; readonly deviceId: string; readonly at: number } | null
}

export interface CloudRecordStore {
  read(): CloudRecord
  write(next: CloudRecord): void
}

export const EMPTY_RECORD: CloudRecord = { owner: null, revoke: null }

export const sameIdentity = (a: PassIdentity | null, b: PassIdentity | null): boolean =>
  a !== null && b !== null && a.registry === b.registry && a.username === b.username && a.deviceId === b.deviceId

const word = (v: unknown): v is string => typeof v === 'string' && v !== '' && v.length <= 256
const time = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)

function recordOf(raw: unknown): CloudRecord {
  if (typeof raw !== 'object' || raw === null) return EMPTY_RECORD
  const o = raw as { owner?: Record<string, unknown> | null; revoke?: Record<string, unknown> | null }
  const owner = o.owner && word(o.owner.registry) && word(o.owner.username) && word(o.owner.deviceId) && time(o.owner.at) ? { registry: o.owner.registry, username: o.owner.username, deviceId: o.owner.deviceId, at: o.owner.at } : null
  const revoke = o.revoke && word(o.revoke.registry) && word(o.revoke.deviceId) && time(o.revoke.at) ? { registry: o.revoke.registry, deviceId: o.revoke.deviceId, at: o.revoke.at } : null
  return { owner, revoke }
}

export function memoryCloudRecord(initial: CloudRecord = EMPTY_RECORD): CloudRecordStore {
  let held = initial
  return {
    read: () => held,
    write: (next) => {
      held = next
    }
  }
}

export function fileCloudRecord(file: string): CloudRecordStore {
  return {
    read: () => {
      try {
        return recordOf(JSON.parse(readFileSync(file, 'utf8')))
      } catch {
        return EMPTY_RECORD
      }
    },
    write: (next) => writeFileAtomic(file, `${JSON.stringify(next)}\n`)
  }
}
