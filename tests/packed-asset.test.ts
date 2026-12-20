import { describe, expect, it, vi } from 'vitest'
import { brotliCompressSync, gunzipSync } from 'node:zlib'
import { createPackedReader } from '../src/main/packed-asset'

const raw = Buffer.from('\0asm\x01\0\0\0' + 'cookrew '.repeat(4096))
const packed = brotliCompressSync(raw)

describe('a wasm part shipped only brotli-packed', () => {
  it('goes out as it is to a reader that takes brotli', async () => {
    const reader = createPackedReader(async () => packed)
    const out = await reader.read('/p/part.wasm.br', 'gzip, deflate, br')
    expect(out.encoding).toBe('br')
    expect(out.body.equals(packed)).toBe(true)
  })

  it('is unpacked and gzipped for a plain-http browser, once per file', async () => {
    const load = vi.fn(async () => packed)
    const reader = createPackedReader(load)
    const first = await reader.read('/p/part.wasm.br', 'gzip, deflate')
    const second = await reader.read('/p/part.wasm.br', 'gzip')
    expect(first.encoding).toBe('gzip')
    expect(gunzipSync(first.body).equals(raw)).toBe(true)
    expect(second.body).toBe(first.body)
    expect(load).toHaveBeenCalledTimes(1)
  })

  it('is unpacked whole for a reader that takes neither', async () => {
    const reader = createPackedReader(async () => packed)
    const out = await reader.read('/p/part.wasm.br', undefined)
    expect(out.encoding).toBeNull()
    expect(out.body.equals(raw)).toBe(true)
  })

  it('does not remember a failed read', async () => {
    const load = vi.fn<(file: string) => Promise<Buffer>>().mockRejectedValueOnce(new Error('gone')).mockResolvedValue(packed)
    const reader = createPackedReader(load)
    await expect(reader.read('/p/part.wasm.br', 'gzip')).rejects.toThrow('gone')
    const out = await reader.read('/p/part.wasm.br', 'gzip')
    expect(gunzipSync(out.body).equals(raw)).toBe(true)
  })
})
