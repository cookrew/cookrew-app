// A PAGE REPLICA NEVER RIDES THE PLAIN RELAY LINE, NOT EVEN AFTER A RESUME (socket-bridge.ts).
import http from 'node:http'
import { Socket } from 'node:net'
import { describe, expect, it, vi } from 'vitest'
import { createSocketBridge } from '../src/main/socket-bridge'
import type { LoopbackSocket, LoopbackSocketDeps } from '../src/main/ws-client'

function fakeResponse(): { response: http.ServerResponse; events: () => { event: string; data: string }[]; close: () => void } {
  const request = new http.IncomingMessage(new Socket())
  request.headers['accept-encoding'] = 'identity'
  const response = new http.ServerResponse(request)
  let text = ''
  response.write = ((chunk: string) => {
    text += String(chunk)
    return true
  }) as typeof response.write
  response.writeHead = (() => response) as unknown as typeof response.writeHead
  response.end = (() => response) as unknown as typeof response.end
  return {
    response,
    events: () => [...text.matchAll(/event: (\S+)\ndata: (.*)\n\n/g)].map((m) => ({ event: m[1], data: m[2] })),
    close: () => void response.emit('close')
  }
}

function bridge() {
  let deps: LoopbackSocketDeps | null = null
  const upstream = { send: vi.fn(), close: vi.fn(), pause: vi.fn(), resume: vi.fn() } as unknown as LoopbackSocket
  const dial = vi.fn((d: LoopbackSocketDeps) => {
    deps = d
    return upstream
  })
  return { b: createSocketBridge({ dial }), dial, upstream, opened: () => deps?.onOpen() }
}

const REPLICA = '/api/browser/b1/replica'

describe('the socket bridge and the replica', () => {
  it('will not open a replica for a request that came down the plain relay line', () => {
    for (const v of [1, 2]) {
      const { b, dial } = bridge()
      expect(b.open(REPLICA, fakeResponse().response, 'tok', { v, plainLine: true })).toBe(false)
      expect(dial).not.toHaveBeenCalled()
    }
  })

  it('opens one that came sealed or direct, and still opens a live view on the plain line', () => {
    const sealed = bridge()
    expect(sealed.b.open(REPLICA, fakeResponse().response, 'tok', { v: 2, plainLine: false })).toBe(true)
    const live = bridge()
    expect(live.b.open('/api/browser/b1/stream', fakeResponse().response, 'tok', { v: 2, plainLine: true })).toBe(true)
  })

  it('will not resume a replica session onto the plain line, but will onto a sealed one', () => {
    const { b, opened } = bridge()
    const first = fakeResponse()
    expect(b.open(REPLICA, first.response, 'tok', { v: 2 })).toBe(true)
    opened()
    const id = (JSON.parse(first.events().find((e) => e.event === 'id')?.data ?? '{}') as { id: string }).id
    first.close()
    expect(b.resume(id, 0, fakeResponse().response, 'tok', true)).toBe(false)
    expect(b.resume(id, 0, fakeResponse().response, 'tok', false)).toBe(true)
  })

  it('takes no POST for a replica session from the plain line, v2 or v1, and still takes the sealed one', () => {
    for (const v of [1, 2]) {
      const { b, opened, upstream } = bridge()
      const first = fakeResponse()
      expect(b.open(REPLICA, first.response, 'tok', { v, plainLine: false })).toBe(true)
      opened()
      const id = (JSON.parse(first.events().find((e) => e.event === 'id')?.data ?? '{}') as { id: string }).id
      expect(b.post(id, { s: 1, m: ['{"t":"tap","id":4}'] }, 'tok', true), `v${v}`).toBe(false)
      expect(upstream.send, `v${v}`).not.toHaveBeenCalled()
      expect(b.post(id, { s: 1, m: ['{"t":"tap","id":4}'] }, 'tok', false), `v${v}`).toBe(true)
      expect(upstream.send, `v${v}`).toHaveBeenCalledWith('{"t":"tap","id":4}')
    }
  })

  it('a plain-line POST that only ends a replica session or acks is refused too', () => {
    const { b, opened, upstream } = bridge()
    const first = fakeResponse()
    expect(b.open(REPLICA, first.response, 'tok', { v: 2 })).toBe(true)
    opened()
    const id = (JSON.parse(first.events().find((e) => e.event === 'id')?.data ?? '{}') as { id: string }).id
    expect(b.post(id, { a: 3 }, 'tok', true)).toBe(false)
    expect(b.post(id, { end: true }, 'tok', true)).toBe(false)
    expect(upstream.close).not.toHaveBeenCalled()
    expect(b.size()).toBe(1)
  })

  it('a live view still takes POSTs from the plain line', () => {
    for (const v of [1, 2]) {
      const { b, opened, upstream } = bridge()
      const first = fakeResponse()
      expect(b.open('/api/browser/b1/stream', first.response, 'tok', { v, plainLine: true })).toBe(true)
      opened()
      const id = (JSON.parse(first.events().find((e) => e.event === 'id')?.data ?? '{}') as { id: string }).id
      expect(b.post(id, { s: 1, m: ['{"t":"key"}'] }, 'tok', true), `v${v}`).toBe(true)
      expect(upstream.send, `v${v}`).toHaveBeenCalledWith('{"t":"key"}')
    }
  })

  it('resumes a live view onto the plain line as before', () => {
    const { b, opened } = bridge()
    const first = fakeResponse()
    expect(b.open('/api/browser/b1/stream', first.response, 'tok', { v: 2 })).toBe(true)
    opened()
    const id = (JSON.parse(first.events().find((e) => e.event === 'id')?.data ?? '{}') as { id: string }).id
    first.close()
    expect(b.resume(id, 0, fakeResponse().response, 'tok', true)).toBe(true)
  })
})
