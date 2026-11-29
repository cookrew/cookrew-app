import { describe, expect, it } from 'vitest'
import { registryCallOver, REGISTRY_MAX_BYTES } from '../src/main/cloud/registry-call'

/**
 * A REGISTRY ANSWER IS BOUNDED (security review M8, cloud/registry-call.ts):
 * by bytes, and by the whole request's time, a body that stalls included, so a
 * long-poll that never ends still reaches the caller's backoff.
 */

const streamed = (chunks: readonly string[], options: { stall?: boolean } = {}): Response => {
  let i = 0
  return new Response(
    new ReadableStream<Uint8Array>({
      pull(controller) {
        if (i < chunks.length) {
          controller.enqueue(new TextEncoder().encode(chunks[i]))
          i += 1
          return undefined
        }
        if (options.stall) return new Promise(() => undefined)
        controller.close()
        return undefined
      }
    }),
    { status: 200 }
  )
}

describe('registryCallOver', () => {
  it('reads a small answer', async () => {
    const call = registryCallOver(async () => ({ ok: true, response: streamed(['{"orders":', '[]}']) }))
    expect(await call('/v2/provider/orders')).toEqual({ ok: true, status: 200, body: { orders: [] } })
  })

  it('refuses an answer past its byte cap', async () => {
    const big = 'x'.repeat(64 * 1024)
    const call = registryCallOver(async () => ({ ok: true, response: streamed(Array.from({ length: 20 }, () => big)) }))
    expect(await call('/v2/provider/orders', { maxBytes: 512 * 1024 })).toEqual({ ok: false, reason: 'too_big' })
    expect(REGISTRY_MAX_BYTES).toBe(1024 * 1024)
  })

  it('gives up on a body that stalls, at the request’s deadline', async () => {
    const call = registryCallOver(async () => ({ ok: true, response: streamed(['{"orders":'], { stall: true }) }))
    const started = Date.now()
    expect(await call('/v2/provider/orders', { timeoutMs: 60 })).toEqual({ ok: false, reason: 'timeout' })
    expect(Date.now() - started).toBeLessThan(2000)
  })

  it('gives up on a request that never answers, and aborts it', async () => {
    let aborted = false
    const call = registryCallOver((_p, init) => new Promise((_, reject) => init.signal?.addEventListener('abort', () => {
      aborted = true
      reject(new Error('aborted'))
    })))
    expect(await call('/v2/provider/orders', { timeoutMs: 50 })).toEqual({ ok: false, reason: 'timeout' })
    expect(aborted).toBe(true)
  })
})
