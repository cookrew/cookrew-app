import { describe, expect, it } from 'vitest'
import { Readable } from 'node:stream'
import type { IncomingMessage } from 'node:http'
import { createByteBudget } from '../src/admission'
import { readBody } from '../src/body'
import { redact } from '../src/log'

/**
 * WHAT A CALLER'S BYTES COST THE ONE THREAD: their number, never its square.
 *
 * Each limit here is many times what the work takes: it tells the two growths
 * apart, not a quick machine from a slow one.
 */

const timed = async <T>(work: () => T | Promise<T>): Promise<{ out: T; ms: number }> => {
  const began = performance.now()
  const out = await work()
  return { out, ms: performance.now() - began }
}

describe('what the bytes cost', () => {
  it('a body that comes a byte at a time is read in the time of its bytes', async () => {
    const pieces = 40_000
    const request = Object.assign(new Readable({ read: () => undefined }), { headers: {} }) as unknown as IncomingMessage & Readable
    const { out, ms } = await timed(async () => {
      const reading = readBody(request, 1024 * 1024, createByteBudget(1024 * 1024))
      // Flowing first, so that each piece arrives as its own.
      await new Promise<void>((resolve) => setImmediate(resolve))
      for (let n = 0; n < pieces; n++) request.push(Buffer.from([n & 0xff]))
      request.push(null)
      return reading
    })
    expect(out.ok && out.body.length).toBe(pieces)
    expect(out.ok && out.body[258]).toBe(2)
    expect(ms).toBeLessThan(1_000)
  })

  it('a long run of letters with no pass in it is looked through once', async () => {
    const letters = 'a'.repeat(64 * 1024)
    const { out, ms } = await timed(() => redact(letters))
    expect(out).toBe(letters)
    expect(ms).toBeLessThan(1_000)
  })

  it('a pass is redacted wherever it stands, the letters before it with it', () => {
    const pass = `${'a'.repeat(40)}.${'b'.repeat(60)}`
    expect(redact(`pass ${pass} and ${pass}.`)).toBe('pass [redacted] and [redacted].')
    expect(redact(`${'x'.repeat(5_000)}${pass}`)).toBe('[redacted]')
    expect(redact(`${'x'.repeat(19)}.${'y'.repeat(60)}`)).toBe(`${'x'.repeat(19)}.${'y'.repeat(60)}`)
    expect(redact(`one.${pass}.three`)).toBe('one.[redacted].three')
  })
})
