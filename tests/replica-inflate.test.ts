// THE PHONE OPENING A COMPRESSED SNAPSHOT OR BATCH (renderer/src/replica/replica-inflate.ts).
import { gzipSync } from 'node:zlib'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { canInflate, fromBase64, inflateText } from '../src/renderer/src/replica/replica-inflate'

const gz = (text: string): Uint8Array => new Uint8Array(gzipSync(Buffer.from(text, 'utf8')))

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('base64, a chunk at a time', () => {
  it('decodes what the Mac encoded, and refuses what is not base64', () => {
    const bytes = gz('hello')
    expect(fromBase64(Buffer.from(bytes).toString('base64'))).toEqual(bytes)
    expect(fromBase64('')).toEqual(new Uint8Array(0))
    expect(fromBase64('***')).toBeNull()
  })
})

describe('inflating', () => {
  it('gives back the JSON byte for byte, from pieces cut anywhere', async () => {
    const json = JSON.stringify([{ type: 2, data: { text: '阿里云 — 🧪 report '.repeat(300) } }])
    const bytes = gz(json)
    const pieces = [bytes.subarray(0, 7), bytes.subarray(7, 300), bytes.subarray(300)]
    expect(await inflateText(pieces, json.length)).toBe(json)
  })

  it('a corrupt, truncated or non-gzip body is null, never a throw', async () => {
    const bytes = gz(JSON.stringify(Array.from({ length: 200 }, (_, n) => ({ n }))))
    const flipped = bytes.slice()
    flipped[bytes.length - 6] = (flipped[bytes.length - 6] ?? 0) ^ 0xff
    expect(await inflateText([flipped], 1_000_000)).toBeNull()
    expect(await inflateText([bytes.subarray(0, bytes.length - 10)], 1_000_000)).toBeNull()
    expect(await inflateText([new TextEncoder().encode('[1,2,3]')], 1_000_000)).toBeNull()
    expect(await inflateText([], 1_000_000)).toBeNull()
  })

  it('stops a body that inflates past the limit (a bomb), and one that is not UTF-8', async () => {
    const bomb = gz('x'.repeat(2_000_000))
    expect(bomb.length).toBeLessThan(10_000)
    expect(await inflateText([bomb], 100_000)).toBeNull()
    expect(await inflateText([gz('x'.repeat(1001))], 1000)).toBeNull()
    expect(await inflateText([gz('x'.repeat(1000))], 1000)).toBe('x'.repeat(1000))
    expect(await inflateText([new Uint8Array(gzipSync(Buffer.from([0xff, 0xfe, 0xfd])))], 1000)).toBeNull()
  })

  it('a browser without DecompressionStream cannot inflate: it says so, and inflating is null', async () => {
    expect(canInflate()).toBe(true)
    vi.stubGlobal('DecompressionStream', undefined)
    expect(canInflate()).toBe(false)
    expect(await inflateText([gz('[]')], 100)).toBeNull()
  })
})
