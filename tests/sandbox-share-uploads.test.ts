import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { createShareUploads, HOLD_MS, type UploadLimits } from '../src/main/sandbox-share/uploads'

/**
 * A SHARE'S PARTS (sandbox side): any order, whole only when every part is
 * there and its length and SHA-256 are the ones the owner named; bounded per
 * part, per share and in number.
 */

const LIMITS: UploadLimits = { partBytes: 4, parts: 5, total: 12, atOnce: 2 }
const sha = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex')
const b64 = (text: string): string => Buffer.from(text).toString('base64')

function clock(start = 1_000): { now: () => number; pass: (ms: number) => void } {
  let at = start
  return { now: () => at, pass: (ms) => void (at += ms) }
}

describe('share uploads', () => {
  it('assembles parts sent out of order, a resent part replacing itself', () => {
    const uploads = createShareUploads(clock().now, LIMITS)
    expect(uploads.put('s1', 2, b64('ij')).ok).toBe(true)
    expect(uploads.put('s1', 0, b64('abcd')).ok).toBe(true)
    expect(uploads.put('s1', 1, b64('zzzz')).ok).toBe(true)
    expect(uploads.put('s1', 1, b64('efgh')).ok).toBe(true)
    const whole = Buffer.from('abcdefghij')
    expect(uploads.whole('s1', { parts: 3, size: 10, sha256: sha(whole) })).toEqual({ ok: true, value: whole })
  })

  it('refuses a missing part, an extra one, a wrong size, a wrong checksum', () => {
    const uploads = createShareUploads(clock().now, LIMITS)
    uploads.put('s1', 0, b64('abcd'))
    uploads.put('s1', 2, b64('ij'))
    const whole = Buffer.from('abcdij')
    expect(uploads.whole('s1', { parts: 3, size: 6, sha256: sha(whole) })).toMatchObject({ ok: false, status: 400, why: expect.stringMatching(/missing a part/) })
    expect(uploads.whole('s1', { parts: 2, size: 6, sha256: sha(whole) })).toMatchObject({ ok: false, why: expect.stringMatching(/more parts/) })
    uploads.put('s1', 1, b64('efgh'))
    const all = Buffer.from('abcdefghij')
    expect(uploads.whole('s1', { parts: 3, size: 11, sha256: sha(all) })).toMatchObject({ ok: false, why: expect.stringMatching(/size/) })
    expect(uploads.whole('s1', { parts: 3, size: 10, sha256: sha(Buffer.from('x')) })).toMatchObject({ ok: false, why: expect.stringMatching(/checksum/) })
    expect(uploads.whole('nope', { parts: 1, size: 1, sha256: sha(all) })).toMatchObject({ ok: false, status: 410 })
  })

  it('refuses an oversize part, a share past its total, a bad index, data that is not base64', () => {
    const uploads = createShareUploads(clock().now, LIMITS)
    expect(uploads.put('s1', 0, b64('abcde'))).toMatchObject({ ok: false, status: 400 })
    expect(uploads.put('s1', 5, b64('ab'))).toMatchObject({ ok: false, status: 400 })
    expect(uploads.put('s1', -1, b64('ab'))).toMatchObject({ ok: false })
    expect(uploads.put('s1', 1.5, b64('ab'))).toMatchObject({ ok: false })
    expect(uploads.put('s1', '0', b64('ab'))).toMatchObject({ ok: false })
    expect(uploads.put('s1', 0, 'not base64!')).toMatchObject({ ok: false })
    expect(uploads.put('s1', 0, '')).toMatchObject({ ok: false })
    for (const index of [0, 1, 2]) expect(uploads.put('s1', index, b64('abcd')).ok).toBe(true)
    expect(uploads.put('s1', 3, b64('a'))).toMatchObject({ ok: false, status: 413 })
    // Resending a part does not count it twice.
    expect(uploads.put('s1', 2, b64('wxyz')).ok).toBe(true)
  })

  it('takes so many shares at once; a dropped or forgotten one makes room', () => {
    const time = clock()
    const uploads = createShareUploads(time.now, LIMITS)
    uploads.put('a', 0, b64('a'))
    uploads.put('b', 0, b64('b'))
    expect(uploads.put('c', 0, b64('c'))).toMatchObject({ ok: false, status: 429 })
    uploads.drop('a')
    expect(uploads.put('c', 0, b64('c')).ok).toBe(true)
    time.pass(HOLD_MS + 1)
    expect(uploads.put('d', 0, b64('d')).ok).toBe(true)
    expect(uploads.whole('b', { parts: 1, size: 1, sha256: sha(Buffer.from('b')) })).toMatchObject({ ok: false, status: 410 })
  })

  it('keeps the parts after a whole read, so a done asked again (replace) finds them', () => {
    const uploads = createShareUploads(clock().now, LIMITS)
    uploads.put('s1', 0, b64('abcd'))
    const expect1 = { parts: 1, size: 4, sha256: sha(Buffer.from('abcd')) }
    expect(uploads.whole('s1', expect1).ok).toBe(true)
    expect(uploads.whole('s1', expect1).ok).toBe(true)
    uploads.drop('s1')
    expect(uploads.whole('s1', expect1).ok).toBe(false)
  })
})
