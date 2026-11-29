import { createHash } from 'node:crypto'
import { SHARE_ARCHIVE_MAX, SHARE_PART_BYTES, SHARE_PARTS_MAX } from '../../shared/sandbox-share'

/**
 * A SHARE'S PARTS, HELD UNTIL ITS DONE (sandbox side, 2026-11-29). Parts come
 * in any order and a part sent twice replaces itself; the archive is whole
 * only when every index from 0 to parts-1 is there and nothing past it, its
 * length is the one the owner named and its SHA-256 matches. Bounded three
 * ways: per part, per share (SHARE_ARCHIVE_MAX), and shares at once. A share
 * nobody finishes is forgotten after HOLD_MS.
 */

export const UPLOADS_AT_ONCE = 3
export const HOLD_MS = 15 * 60_000

export type UploadAnswer<T = true> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly status: number; readonly why: string }

export interface UploadLimits {
  readonly partBytes: number
  readonly parts: number
  readonly total: number
  readonly atOnce: number
}

export const UPLOAD_LIMITS: UploadLimits = { partBytes: SHARE_PART_BYTES, parts: SHARE_PARTS_MAX, total: SHARE_ARCHIVE_MAX, atOnce: UPLOADS_AT_ONCE }

export interface ShareExpect {
  readonly parts: number
  readonly size: number
  readonly sha256: string
}

export interface ShareUploads {
  put(id: string, index: unknown, data: unknown): UploadAnswer
  /** The archive, whole and checked. The parts stay until `drop`: a done refused for a question can be asked again. */
  whole(id: string, expect: ShareExpect): UploadAnswer<Buffer>
  drop(id: string): void
}

interface Held {
  readonly parts: ReadonlyMap<number, Buffer>
  readonly bytes: number
  readonly at: number
}

const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/
const no = (status: number, why: string): UploadAnswer<never> => ({ ok: false, status, why })

export function createShareUploads(now: () => number, limits: UploadLimits = UPLOAD_LIMITS): ShareUploads {
  let held: ReadonlyMap<string, Held> = new Map()
  const sweep = (): void => {
    const cutoff = now() - HOLD_MS
    held = new Map([...held].filter(([, one]) => one.at >= cutoff))
  }
  const base64Max = Math.ceil(limits.partBytes / 3) * 4

  return {
    put(id, index, data) {
      sweep()
      if (typeof index !== 'number' || !Number.isInteger(index) || index < 0 || index >= limits.parts) return no(400, 'That part’s number is not one a share has.')
      if (typeof data !== 'string' || data.length > base64Max || data.length % 4 !== 0 || !BASE64.test(data)) return no(400, 'That part is not base64, or is too large.')
      const bytes = Buffer.from(data, 'base64')
      if (bytes.length === 0 || bytes.length > limits.partBytes) return no(400, 'That part is empty or too large.')
      const prior = held.get(id)
      if (!prior && held.size >= limits.atOnce) return no(429, 'This sandbox is taking other shares just now. Try again in a few minutes.')
      const parts = new Map(prior?.parts ?? [])
      const total = (prior?.bytes ?? 0) - (parts.get(index)?.length ?? 0) + bytes.length
      if (total > limits.total) return no(413, `That share is larger than ${Math.round(limits.total / 1024 / 1024)} MB.`)
      parts.set(index, bytes)
      held = new Map([...held, [id, { parts, bytes: total, at: now() }]])
      return { ok: true, value: true }
    },

    whole(id, expect) {
      sweep()
      const one = held.get(id)
      if (!one) return no(410, 'The sandbox has no parts of that share (they are kept 15 minutes). Share again.')
      if (!Number.isInteger(expect.parts) || expect.parts < 1 || expect.parts > limits.parts) return no(400, 'That share names a number of parts it cannot have.')
      const extra = [...one.parts.keys()].some((index) => index >= expect.parts)
      const missing = Array.from({ length: expect.parts }, (_, index) => index).filter((index) => !one.parts.has(index))
      if (extra) return no(400, 'The sandbox holds more parts than that share names.')
      if (missing.length > 0) return no(400, `The sandbox is missing ${missing.length === 1 ? 'a part' : `${missing.length} parts`} of that share. Share again.`)
      const bytes = Buffer.concat(Array.from({ length: expect.parts }, (_, index) => one.parts.get(index) as Buffer))
      if (bytes.length !== expect.size || bytes.length > limits.total) return no(400, 'The share’s parts do not add up to its size.')
      if (createHash('sha256').update(bytes).digest('hex') !== expect.sha256) return no(400, 'The share arrived damaged (its checksum does not match). Share again.')
      held = new Map([...held, [id, { ...one, at: now() }]])
      return { ok: true, value: bytes }
    },

    drop(id) {
      held = new Map([...held].filter(([key]) => key !== id))
    }
  }
}
