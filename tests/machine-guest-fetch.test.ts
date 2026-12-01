import { EventEmitter } from 'node:events'
import { describe, expect, it } from 'vitest'
import { answerGuestFetch, createMachineGuestDoor, parseGuestFetchAsk, type GuestFetchPort, type MachineGuestDeps, type RelayedAnswer } from '../src/main/machine-guest'

/**
 * THE GUEST'S DOOR FOR A WINDOW WITH NO WEBVIEW (main/machine-guest.ts ·
 * answerGuestFetch): the native desktop asks the same door for the guest's
 * calls over the owner link, and the answer comes back on a port.
 */

const SOLIS = '0f8c7b1e-1234-4abc-9def-0123456789ab'
const ATTIC = '1a2b3c4d-1234-4abc-9def-0123456789ab'
const ORIGIN = `cookrew-machine://${SOLIS}`

class FakePort extends EventEmitter implements GuestFetchPort {
  sent: unknown[] = []
  closed = false
  started = false
  done: Promise<void>
  private finish!: () => void
  constructor() {
    super()
    this.done = new Promise((resolve) => (this.finish = resolve))
  }
  postMessage(data: unknown): void {
    this.sent.push(data)
  }
  start(): void {
    this.started = true
  }
  close(): void {
    this.closed = true
    this.finish()
  }
  /** The other end going away, as the window closing its port. */
  remoteClose(): void {
    this.emit('close')
  }
}

function doorWith(relayed: MachineGuestDeps['relayed'], locked = false) {
  const calls: Array<{ machine: string; route: string; init: RequestInit }> = []
  const door = createMachineGuestDoor({
    relayed: async (machine, route, init) => {
      calls.push({ machine, route, init })
      return relayed(machine, route, init)
    },
    keyOf: () => 'K',
    asset: async () => null,
    locked: () => locked,
    refused: () => undefined
  })
  return { door, calls }
}

const answered = (body: BodyInit | null, init: ResponseInit = {}): RelayedAnswer => ({ ok: true, response: new Response(body, init) })

describe('the ask, checked as it arrives', () => {
  it('a guest address, a method, string headers and bytes', () => {
    expect(parseGuestFetchAsk({ url: `${ORIGIN}/api/m/${SOLIS}/api/workspaces`, method: 'get', headers: { authorization: 'Bearer K' } })).toEqual({
      url: `${ORIGIN}/api/m/${SOLIS}/api/workspaces`,
      method: 'GET',
      headers: { authorization: 'Bearer K' },
      body: null
    })
    const body = new Uint8Array([1, 2, 3])
    expect(parseGuestFetchAsk({ url: `${ORIGIN}/api/m/${SOLIS}/api/nodes`, method: 'POST', headers: {}, body })?.body).toBe(body)
  })

  it('nothing that is not one', () => {
    expect(parseGuestFetchAsk(null)).toBeNull()
    expect(parseGuestFetchAsk({ url: 'https://example.com/api/m', method: 'GET', headers: {} })).toBeNull()
    expect(parseGuestFetchAsk({ url: `${ORIGIN}/`, method: 'TRACE', headers: {} })).toBeNull()
    expect(parseGuestFetchAsk({ url: `${ORIGIN}/`, method: 'GET', headers: { a: 1 } })).toBeNull()
    expect(parseGuestFetchAsk({ url: `${ORIGIN}/`, method: 'GET', headers: {}, body: 'text' })).toBeNull()
  })
})

describe('the answer, on its port', () => {
  it('a relayed call: its head, its body, its end, and the port closed', async () => {
    const { door, calls } = doorWith(async () => answered('{"workspaces":[]}', { status: 200, headers: { 'content-type': 'application/json' } }))
    const port = new FakePort()
    await answerGuestFetch(door, parseGuestFetchAsk({ url: `${ORIGIN}/api/m/${SOLIS}/api/workspaces`, method: 'GET', headers: { authorization: 'Bearer K', 'x-cookrew-session': 'stand-in' } })!, port)
    expect(port.started).toBe(true)
    expect(calls).toHaveLength(1)
    expect(calls[0].route).toBe('api/workspaces')
    // The page's stand-in session is the door's to drop: what reaches the relay is the page's own credential.
    expect(calls[0].init.headers).toEqual({ authorization: 'Bearer K' })
    const [head, ...rest] = port.sent as Array<Record<string, unknown>>
    expect(head).toMatchObject({ t: 'head', status: 200 })
    expect(head.headers).toContainEqual(['content-type', 'application/json'])
    const text = new TextDecoder().decode(Buffer.concat(rest.filter((m) => m.t === 'chunk').map((m) => m.data as Uint8Array)))
    expect(text).toBe('{"workspaces":[]}')
    expect(rest.at(-1)).toEqual({ t: 'end' })
    expect(port.closed).toBe(true)
  })

  it('every check of the door holds: another machine is refused, and nothing is relayed', async () => {
    const { door, calls } = doorWith(async () => answered('no'))
    const port = new FakePort()
    await answerGuestFetch(door, parseGuestFetchAsk({ url: `${ORIGIN}/api/m/${ATTIC}/api/workspaces`, method: 'GET', headers: {} })!, port)
    expect(calls).toHaveLength(0)
    expect(port.sent[0]).toMatchObject({ t: 'head', status: 403 })
  })

  it('locked, nothing is carried', async () => {
    const { door, calls } = doorWith(async () => answered('no'), true)
    const port = new FakePort()
    await answerGuestFetch(door, parseGuestFetchAsk({ url: `${ORIGIN}/api/m/${SOLIS}/api/workspaces`, method: 'GET', headers: {} })!, port)
    expect(calls).toHaveLength(0)
    expect(port.sent[0]).toMatchObject({ t: 'head', status: 423 })
  })

  it('a body goes on with the call', async () => {
    const { door, calls } = doorWith(async () => answered(null, { status: 204 }))
    const port = new FakePort()
    await answerGuestFetch(door, parseGuestFetchAsk({ url: `${ORIGIN}/api/m/${SOLIS}/api/nodes`, method: 'POST', headers: { 'content-type': 'application/json' }, body: new TextEncoder().encode('{"a":1}') })!, port)
    expect(calls[0].init.method).toBe('POST')
    expect(new TextDecoder().decode(calls[0].init.body as Uint8Array)).toBe('{"a":1}')
    expect(port.sent).toEqual([{ t: 'head', status: 204, statusText: '', headers: [] }, { t: 'end' }])
  })

  it('an open stream: chunks as they come, and the window closing its port aborts the call', async () => {
    let stream!: ReadableStreamDefaultController<Uint8Array>
    let signal: AbortSignal | undefined
    const { door } = doorWith(async (_m, _r, init) => {
      signal = init.signal ?? undefined
      return answered(new ReadableStream<Uint8Array>({ start: (c) => void (stream = c) }), { status: 200, headers: { 'content-type': 'text/event-stream' } })
    })
    const port = new FakePort()
    const running = answerGuestFetch(door, parseGuestFetchAsk({ url: `${ORIGIN}/api/m/${SOLIS}/api/events`, method: 'GET', headers: {} })!, port)
    await new Promise((r) => setTimeout(r, 10))
    stream.enqueue(new TextEncoder().encode('data: one\n\n'))
    await new Promise((r) => setTimeout(r, 10))
    expect(port.sent.filter((m) => (m as { t: string }).t === 'chunk')).toHaveLength(1)
    port.remoteClose()
    await new Promise((r) => setTimeout(r, 10))
    expect(signal?.aborted).toBe(true)
    stream.enqueue(new TextEncoder().encode('data: two\n\n'))
    await running
    // Nothing more after the window let go, and nothing closed twice from this end.
    expect(port.sent.filter((m) => (m as { t: string }).t === 'chunk')).toHaveLength(1)
    expect(port.sent.some((m) => (m as { t: string }).t === 'end')).toBe(false)
  })

  it('a failure of the relay is said, not thrown', async () => {
    const { door } = doorWith(async () => {
      throw new Error('boom')
    })
    const port = new FakePort()
    await answerGuestFetch(door, parseGuestFetchAsk({ url: `${ORIGIN}/api/m/${SOLIS}/api/workspaces`, method: 'GET', headers: {} })!, port)
    expect(port.sent).toEqual([{ t: 'head', status: 502, statusText: '', headers: expect.any(Array) }, expect.objectContaining({ t: 'chunk' }), { t: 'end' }])
  })
})
