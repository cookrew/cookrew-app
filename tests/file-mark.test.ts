// What a kept read is checked by before it is believed again (file-mark.ts):
// a digest of what the file holds before the point the read covers. It was the
// 32 bytes before that point; 71% of a transcript's lines end in the same 31
// bytes as an earlier line of the file (measured 2026-12-25), so those said
// little of where in which file a point is.
import { closeSync, mkdtempSync, openSync, readSync, rmSync, writeFileSync, writeSync } from 'node:fs'
import { open } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { holdsMark, isMark, MARK_SPAN_BYTES, markAt, markBefore, markOf } from '../src/main/file-mark'

const dir = mkdtempSync(path.join(tmpdir(), 'cookrew-file-mark-'))
afterAll(() => rmSync(dir, { recursive: true, force: true }))

/** Bytes that differ from place to place. */
const bytesOf = (length: number): Buffer => Buffer.from(Array.from({ length }, (_, i) => (i * 31 + (i >> 8) * 7) & 0xff))

describe('a mark', () => {
  it('is 32 hex characters, the same for the same bytes and another for others', () => {
    const mark = markOf(Buffer.from('some lines\n'))
    expect(mark).toMatch(/^[0-9a-f]{32}$/)
    expect(markOf(Buffer.from('some lines\n'))).toBe(mark)
    expect(markOf(Buffer.from('some lines \n'))).not.toBe(mark)
    expect(isMark(mark)).toBe(true)
    for (const not of [mark.slice(1), `${mark}0`, mark.toUpperCase(), `${mark.slice(0, 31)}g`, '', null, 7, undefined]) expect(isMark(not)).toBe(false)
  })

  it('is of the last 4096 bytes before the point, fewer at the start of a file', () => {
    const file = path.join(dir, 'span.bin')
    const bytes = bytesOf(3 * MARK_SPAN_BYTES)
    writeFileSync(file, bytes)
    const fd = openSync(file, 'r')
    try {
      expect(markBefore(fd, 0)).toBeNull()
      expect(markBefore(fd, 3)).toBe(markOf(bytes.subarray(0, 3)))
      expect(markBefore(fd, MARK_SPAN_BYTES)).toBe(markOf(bytes.subarray(0, MARK_SPAN_BYTES)))
      expect(markBefore(fd, MARK_SPAN_BYTES + 1)).toBe(markOf(bytes.subarray(1, MARK_SPAN_BYTES + 1)))
      expect(markBefore(fd, bytes.length)).toBe(markOf(bytes.subarray(bytes.length - MARK_SPAN_BYTES)))
      // Past the end there is nothing whole to take a mark from.
      expect(markBefore(fd, bytes.length + 1)).toBeNull()
      expect(markBefore(fd, bytes.length + 5000)).toBeNull()
    } finally {
      closeSync(fd)
    }
  })

  it('is the same read beside the thread', async () => {
    const file = path.join(dir, 'beside.bin')
    const bytes = bytesOf(2 * MARK_SPAN_BYTES + 100)
    writeFileSync(file, bytes)
    const fd = openSync(file, 'r')
    const handle = await open(file, 'r')
    try {
      for (const offset of [0, 1, 100, MARK_SPAN_BYTES, MARK_SPAN_BYTES + 100, bytes.length, bytes.length + 1]) {
        expect(await markAt(handle, offset), `offset ${offset}`).toBe(markBefore(fd, offset))
      }
    } finally {
      closeSync(fd)
      await handle.close()
    }
  })

  it('holds while what is before the point stays, whatever comes after it', () => {
    const file = path.join(dir, 'holds.bin')
    const bytes = bytesOf(2 * MARK_SPAN_BYTES)
    writeFileSync(file, bytes)
    const point = MARK_SPAN_BYTES + 700
    /** Turn the byte at `at` into another; a second time turns it back. */
    const over = (at: number): void => {
      const fd = openSync(file, 'r+')
      const one = Buffer.alloc(1)
      readSync(fd, one, 0, 1, at)
      one[0] ^= 0xff
      writeSync(fd, one, 0, 1, at)
      closeSync(fd)
    }
    const holds = (offset: number, mark: string | null): boolean => {
      const fd = openSync(file, 'r')
      try {
        return holdsMark(fd, offset, mark)
      } finally {
        closeSync(fd)
      }
    }
    const fd = openSync(file, 'r')
    const mark = markBefore(fd, point)
    closeSync(fd)
    expect(holds(point, mark)).toBe(true)
    // Another point of the same file is not this one.
    expect(holds(point + 1, mark)).toBe(false)
    expect(holds(point - 1, mark)).toBe(false)
    // After the point, and before the span the mark is taken from: neither is what it is checked by.
    over(point)
    over(point - MARK_SPAN_BYTES - 1)
    expect(holds(point, mark)).toBe(true)
    // The first byte of the span, then the last.
    over(point - MARK_SPAN_BYTES)
    expect(holds(point, mark)).toBe(false)
    over(point - MARK_SPAN_BYTES)
    expect(holds(point, mark)).toBe(true)
    over(point - 1)
    expect(holds(point, mark)).toBe(false)
    // No mark says nothing was read: only the start of a file.
    expect(holds(0, null)).toBe(true)
    expect(holds(5, null)).toBe(false)
  })
})
