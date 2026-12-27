import { describe, expect, it } from 'vitest'
import { EventEmitter } from 'node:events'
import type { IncomingMessage } from 'node:http'
import { MAX_FRAME_BYTES } from '../../src/shared/relay-frame'
import { readFrameLines } from '../src/link'

/**
 * AN UPLINK'S BODY, READ AS LINES (link.ts · readFrameLines): whole lines in
 * order however the chunks fall, a character whole though it came in two
 * chunks, and a long line's cost its length, not its length times its chunks.
 */

function uplink(): { send: (chunk: Buffer | string) => void; lines: string[]; cut: () => boolean } {
  let cut = false
  const lines: string[] = []
  const request = Object.assign(new EventEmitter(), { destroy: () => void (cut = true) }) as unknown as IncomingMessage
  readFrameLines(request, (line) => lines.push(line))
  return { send: (chunk) => void request.emit('data', Buffer.from(chunk)), lines, cut: () => cut }
}

describe('an uplink read as lines', () => {
  it('gives each line once, in order, however the chunks fall, and no empty one', () => {
    const { send, lines } = uplink()
    send('{"t":"po')
    send('ng","at":1}\n\n{"t":"pong","at":2}\n{"t":')
    send('"pong","at":3}')
    expect(lines).toEqual(['{"t":"pong","at":1}', '{"t":"pong","at":2}'])
    send('\n')
    expect(lines).toEqual(['{"t":"pong","at":1}', '{"t":"pong","at":2}', '{"t":"pong","at":3}'])
  })

  it('keeps a character whole that came in two chunks', () => {
    const { send, lines } = uplink()
    const bytes = Buffer.from('{"name":"café 桌"}\n')
    const at = bytes.indexOf(0xc3) + 1
    send(bytes.subarray(0, at))
    send(bytes.subarray(at, at + 4))
    send(bytes.subarray(at + 4))
    expect(lines).toEqual(['{"name":"café 桌"}'])
  })

  it('reads a long line that comes a byte at a time in the time of its bytes', () => {
    const { send, lines } = uplink()
    send('x'.repeat(900 * 1024))
    const began = performance.now()
    const one = Buffer.from('y')
    for (let n = 0; n < 20_000; n++) send(one)
    send('\n')
    // Many times what it takes here; looked through again for every chunk, it took seconds.
    expect(performance.now() - began).toBeLessThan(600)
    expect(lines).toHaveLength(1)
    expect(lines[0]).toHaveLength(900 * 1024 + 20_000)
    expect(lines[0].endsWith('xyyy')).toBe(false)
    expect(lines[0].slice(900 * 1024 - 1, 900 * 1024 + 2)).toBe('xyy')
  })

  it('lets go of a line with no end past a frame’s ceiling, and of what it held', () => {
    const { send, lines, cut } = uplink()
    send('z'.repeat(MAX_FRAME_BYTES))
    expect(cut()).toBe(false)
    send('z')
    expect(cut()).toBe(true)
    send('\n{"t":"pong","at":4}\n')
    expect(lines).toEqual(['{"t":"pong","at":4}'])
  })
})
