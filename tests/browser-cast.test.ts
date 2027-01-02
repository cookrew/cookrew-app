import { describe, expect, it, vi } from 'vitest'
import type { IncomingMessage } from 'node:http'
import type { Duplex } from 'node:stream'
import { createBrowserCast, originAllowed } from '../src/main/browser-cast'
import type { HeadlessInstance } from '../src/main/headless-chrome'

function maskedTextFrame(payload: string): Buffer {
  const key = Buffer.from([0x12, 0x34, 0x56, 0x78])
  const data = Buffer.from(payload, 'utf8')
  const masked = Buffer.from(data.map((byte, index) => byte ^ key[index % key.length]))
  const header = Buffer.from([0x81, 0x80 | data.length])
  return Buffer.concat([header, key, masked])
}

/** Minimal JPEG header with a real SOF0 width/height for display-scale tests. */
function jpegFrame(width: number, height: number): string {
  const sof = Buffer.alloc(10)
  sof[0] = 0xff
  sof[1] = 0xc0
  sof.writeUInt16BE(8, 2)
  sof[4] = 8
  sof.writeUInt16BE(height, 5)
  sof.writeUInt16BE(width, 7)
  return Buffer.concat([Buffer.from([0xff, 0xd8]), sof]).toString('base64')
}

interface TestSocket extends Duplex {
  writes: string[]
  emitEvent: (name: string, value?: unknown) => void
  setWritableLength: (value: number) => void
}

/** Minimal socket stub recording writes + destroy. */
function socketStub(): TestSocket {
  const writes: string[] = []
  const listeners = new Map<string, Set<(value?: unknown) => void>>()
  let destroyed = false
  let writableLength = 0
  const emitEvent = (name: string, value?: unknown): void => {
    for (const listener of [...(listeners.get(name) ?? [])]) listener(value)
  }
  const socket = {
    writes,
    get destroyed() {
      return destroyed
    },
    get writableLength() {
      return writableLength
    },
    emitEvent,
    setWritableLength: (value: number) => {
      writableLength = value
    },
    write: vi.fn((c: unknown) => {
      writes.push(String(c))
      return true
    }),
    destroy: vi.fn(() => {
      if (destroyed) return
      destroyed = true
      emitEvent('close')
    }),
    on: vi.fn((name: string, listener: (value?: unknown) => void) => {
      const set = listeners.get(name) ?? new Set()
      set.add(listener)
      listeners.set(name, set)
      return socket
    }),
    once: vi.fn((name: string, listener: (value?: unknown) => void) => {
      const wrapped = (value?: unknown): void => {
        listeners.get(name)?.delete(wrapped)
        listener(value)
      }
      const set = listeners.get(name) ?? new Set()
      set.add(wrapped)
      listeners.set(name, set)
      return socket
    })
  }
  return socket as unknown as TestSocket
}
function req(url: string, origin?: string): IncomingMessage {
  return {
    url,
    headers: { 'sec-websocket-key': 'k', host: 'localhost', ...(origin ? { origin } : {}) }
  } as unknown as IncomingMessage
}
/** A headless-instance stub so upgrade() never spawns real Chrome in tests. */
function fakeInstance(): HeadlessInstance {
  const viewportState = {
    width: 390,
    height: 844,
    mobile: true,
    revision: 1,
    ownerId: null,
    viewerCount: 0,
    agentHeld: false,
    transitioning: false
  }
  return {
    frameListeners: new Set(),
    dispatchInput: vi.fn(),
    stop: vi.fn(),
    viewport: { width: 390, height: 844 },
    viewportState,
    registerViewportViewer: vi.fn(),
    unregisterViewportViewer: vi.fn(),
    offerViewport: vi.fn(),
    claimViewport: vi.fn(() => true),
    releaseViewport: vi.fn(),
    onViewportState: vi.fn(() => vi.fn())
  } as unknown as HeadlessInstance
}
const okDeps = () => ({
  enabled: () => true,
  desktopToken: () => 'desktop-secret',
  paired: () => true,
  getInstance: vi.fn(() => Promise.resolve(fakeInstance()))
})

describe('upgrade() guards (sync, before any instance work)', () => {
  // An upgrade is answered inside the server's own listener, where a throw is nobody's to catch: it ends the
  // daemon and every agent with it. A stranger's first line must be able to do no more than lose its socket.
  it.each(['//', '///', 'http://[', '//?token=x'])('ends the socket, and throws nothing, on the address %s', (target) => {
    const socket = socketStub()
    expect(() => createBrowserCast(okDeps()).upgrade(req(target), socket)).not.toThrow()
    expect(socket.destroy).toHaveBeenCalled()
    expect(socket.writes.join('')).not.toMatch(/101/)
  })
  it('refuses a non-stream upgrade path (destroy, no 101)', () => {
    const socket = socketStub()
    createBrowserCast(okDeps()).upgrade(req('/api/browser/abc/other?w=1'), socket)
    expect(socket.destroy).toHaveBeenCalled()
    expect(socket.writes.join('')).not.toMatch(/101/)
  })
  it('refuses when the flag is off', () => {
    const socket = socketStub()
    const deps = { ...okDeps(), enabled: () => false }
    createBrowserCast(deps).upgrade(req('/api/browser/abc/stream?w=390&h=844'), socket)
    expect(socket.destroy).toHaveBeenCalled()
    expect(deps.getInstance).not.toHaveBeenCalled()
  })
  it('a valid /stream WITH a query writes the 101 (regression: match pathname, not req.url)', () => {
    const socket = socketStub()
    createBrowserCast(okDeps()).upgrade(req('/api/browser/abc123/stream?w=390&h=844'), socket)
    expect(socket.writes.join('')).toMatch(/HTTP\/1\.1 101 Switching Protocols/)
  })
  it('authorizes the desktop cross-origin socket only with its per-process token', () => {
    const refused = socketStub()
    createBrowserCast(okDeps()).upgrade(
      req('/api/browser/abc/stream', 'http://localhost:5173'),
      refused
    )
    expect(refused.destroy).toHaveBeenCalled()

    const accepted = socketStub()
    createBrowserCast(okDeps()).upgrade(
      req('/api/browser/abc/stream?desktopToken=desktop-secret', 'http://localhost:5173'),
      accepted
    )
    expect(accepted.writes.join('')).toMatch(/HTTP\/1\.1 101 Switching Protocols/)
  })
})

/**
 * ORIGIN IS A FILTER. THE TOKEN IS THE AUTHENTICATION.
 *
 * WebSocket has no cross-origin protection of its own: the browser sends the
 * handshake and attaches no CORS check to it, and any process that is not a
 * browser can put whatever it likes in the Origin header. A page that has been
 * rebound onto this Mac keeps an Origin we may well allow. So the header can
 * only ever narrow who gets in — what decides is the pairing token, the same
 * credential every ordinary route demands. Logitech Options' local socket had
 * neither and was driven by any page on the internet.
 */
describe('who may open the cast socket', () => {
  it('refuses a socket that presents no token, however perfect its Origin', () => {
    const socket = socketStub()
    const deps = { ...okDeps(), paired: () => false }
    createBrowserCast(deps).upgrade(req('/api/browser/abc/stream?w=390&h=844'), socket)
    expect(socket.destroy).toHaveBeenCalled()
    expect(socket.writes.join('')).not.toMatch(/101/)
    // Refused before Chrome is asked for anything.
    expect(deps.getInstance).not.toHaveBeenCalled()
  })

  it('reads the credential from ?token= — a browser cannot header a socket', () => {
    const seen: (string | null)[] = []
    const socket = socketStub()
    createBrowserCast({
      ...okDeps(),
      paired: (credential) => {
        seen.push(credential)
        return credential === 'pairing-token'
      }
    }).upgrade(req('/api/browser/abc/stream?w=390&h=844&token=pairing-token'), socket)
    expect(seen).toEqual(['pairing-token'])
    expect(socket.writes.join('')).toMatch(/HTTP\/1\.1 101 Switching Protocols/)
  })

  it('still refuses a foreign Origin even when the token is right', () => {
    const socket = socketStub()
    createBrowserCast(okDeps()).upgrade(
      req('/api/browser/abc/stream?token=pairing-token', 'https://evil.example'),
      socket
    )
    expect(socket.destroy).toHaveBeenCalled()
    expect(socket.writes.join('')).not.toMatch(/101/)
  })

  it('refuses two Origin headers rather than believing the first', () => {
    expect(
      originAllowed(
        { headers: { origin: ['https://cookrew.dev', 'https://evil.example'], host: 'localhost' } },
        ['https://cookrew.dev']
      )
    ).toBe(false)
  })
})

describe('upgrade() attaches to the node-owned instance', () => {
  it('resolves the browser id through the manager', async () => {
    const deps = okDeps()
    createBrowserCast(deps).upgrade(req('/api/browser/xyz/stream?w=390&h=844'), socketStub())
    await Promise.resolve()
    await Promise.resolve()
    expect(deps.getInstance).toHaveBeenCalledWith('xyz')
  })

  it('does not retain a client that disconnects while Chrome is starting', async () => {
    let resolve!: (instance: HeadlessInstance | null) => void
    const pending = new Promise<HeadlessInstance | null>((done) => (resolve = done))
    const instance = fakeInstance()
    const socket = socketStub()
    const cast = createBrowserCast({
      enabled: () => true,
      desktopToken: () => 'desktop-secret',
      paired: () => true,
      getInstance: vi.fn(() => pending)
    })
    cast.upgrade(req('/api/browser/slow/stream'), socket)
    socket.emitEvent('close')
    resolve(instance)
    await pending
    await Promise.resolve()
    expect(instance.frameListeners.size).toBe(0)
    expect(cast.activeCount()).toBe(0)
  })

  it('detaches a viewer without stopping the node-owned browser', async () => {
    const instance = fakeInstance()
    const socket = socketStub()
    const cast = createBrowserCast({
      enabled: () => true,
      desktopToken: () => 'desktop-secret',
      paired: () => true,
      getInstance: vi.fn(() => Promise.resolve(instance))
    })
    cast.upgrade(req('/api/browser/shared/stream'), socket)
    await Promise.resolve()
    await Promise.resolve()
    expect(instance.frameListeners.size).toBe(1)

    socket.emitEvent('close')
    expect(instance.frameListeners.size).toBe(0)
    expect(instance.stop).not.toHaveBeenCalled()
    expect(cast.activeCount()).toBe(0)
  })

  it('drops raw CDP-shaped input and forwards sanitized input only', async () => {
    const instance = fakeInstance()
    const socket = socketStub()
    createBrowserCast({
      enabled: () => true,
      desktopToken: () => 'desktop-secret',
      paired: () => true,
      getInstance: vi.fn(() => Promise.resolve(instance))
    }).upgrade(req('/api/browser/secure/stream'), socket)
    await Promise.resolve()
    await Promise.resolve()

    socket.emitEvent(
      'data',
      maskedTextFrame(JSON.stringify({ method: 'Runtime.evaluate', params: { expression: '1' } }))
    )
    expect(instance.dispatchInput).not.toHaveBeenCalled()

    for (const listener of instance.frameListeners) listener('current-frame', { revision: 1 })

    socket.emitEvent(
      'data',
      maskedTextFrame(JSON.stringify({ t: 'key', key: 'a', code: 'KeyA', revision: 1 }))
    )
    expect(instance.dispatchInput).toHaveBeenCalledTimes(2)
  })

  it('accepts only sanitized viewport intents and revision-gates page input', async () => {
    const instance = fakeInstance()
    const socket = socketStub()
    createBrowserCast({
      enabled: () => true,
      desktopToken: () => 'desktop-secret',
      paired: () => true,
      getInstance: vi.fn(() => Promise.resolve(instance))
    }).upgrade(req('/api/browser/secure/stream'), socket)
    await Promise.resolve()
    await Promise.resolve()

    socket.emitEvent(
      'data',
      maskedTextFrame(JSON.stringify({
        t: 'viewport-claim',
        width: 390,
        height: 700,
        mobile: true,
        method: 'Emulation.setDeviceMetricsOverride'
      }))
    )
    expect(instance.claimViewport).toHaveBeenCalledWith(
      expect.any(String),
      { width: 390, height: 700, mobile: true }
    )

    socket.emitEvent('data', maskedTextFrame(JSON.stringify({ t: 'tap', x: 1, y: 1 })))
    socket.emitEvent(
      'data',
      maskedTextFrame(JSON.stringify({ t: 'tap', x: 1, y: 1, revision: 99 }))
    )
    socket.emitEvent(
      'data',
      maskedTextFrame(JSON.stringify({ t: 'tap', x: 1, y: 1, revision: 1, frameSeq: 1 }))
    )
    expect(instance.dispatchInput).not.toHaveBeenCalled()

    for (const listener of instance.frameListeners) listener('current-frame', { revision: 1 })

    socket.emitEvent(
      'data',
      maskedTextFrame(JSON.stringify({ t: 'tap', x: 1, y: 1, revision: 1, frameSeq: 1 }))
    )
    expect(instance.dispatchInput).toHaveBeenCalledTimes(2)

    vi.mocked(instance.dispatchInput).mockClear()
    socket.emitEvent(
      'data',
      maskedTextFrame(JSON.stringify({ t: 'tap', x: 1, y: 1, revision: 1, frameSeq: 999 }))
    )
    expect(instance.dispatchInput).not.toHaveBeenCalled()

    socket.emitEvent(
      'data',
      maskedTextFrame(JSON.stringify({
        t: 'touchmove',
        points: [{ id: 0, x: 10, y: 20 }, { id: 1, x: 30, y: 40 }],
        revision: 0
      }))
    )
    expect(instance.dispatchInput).not.toHaveBeenCalled()

    socket.emitEvent(
      'data',
      maskedTextFrame(JSON.stringify({
        t: 'touchmove',
        points: [{ id: 0, x: 10, y: 20 }, { id: 1, x: 30, y: 40 }],
        revision: 1,
        frameSeq: 1
      }))
    )
    expect(instance.dispatchInput).toHaveBeenCalledWith(
      'Input.dispatchTouchEvent',
      {
        type: 'touchMove',
        touchPoints: [{ id: 0, x: 10, y: 20 }, { id: 1, x: 30, y: 40 }]
      }
    )
  })

  it('includes visual viewport zoom when mapping frame pixels to page CSS pixels', async () => {
    const instance = fakeInstance()
    const socket = socketStub()
    createBrowserCast({
      enabled: () => true,
      desktopToken: () => 'desktop-secret',
      paired: () => true,
      getInstance: vi.fn(() => Promise.resolve(instance))
    }).upgrade(req('/api/browser/pinch/stream'), socket)
    await Promise.resolve()
    await Promise.resolve()

    for (const listener of instance.frameListeners) {
      listener(jpegFrame(390, 844), {
        deviceWidth: 390,
        deviceHeight: 844,
        pageScaleFactor: 2.5,
        revision: 1
      })
    }
    socket.emitEvent(
      'data',
      maskedTextFrame(JSON.stringify({ t: 'tap', x: 250, y: 500, revision: 1, frameSeq: 1 }))
    )

    expect(instance.dispatchInput).toHaveBeenCalledWith(
      'Input.dispatchMouseEvent',
      expect.objectContaining({ type: 'mousePressed', x: 100, y: 200 })
    )
    expect(socket.writes.join('')).toContain('"displayScale":2.5')
    expect(socket.writes.join('')).toContain('"pageScaleFactor":2.5')

    vi.mocked(instance.dispatchInput).mockClear()
    const writesBeforeMissingScale = socket.writes.length
    for (const listener of instance.frameListeners) {
      listener(jpegFrame(390, 844), {
        deviceWidth: 390,
        deviceHeight: 844,
        revision: 1
      })
    }
    expect(socket.writes).toHaveLength(writesBeforeMissingScale)
    socket.emitEvent(
      'data',
      maskedTextFrame(JSON.stringify({ t: 'tap', x: 250, y: 500, revision: 1, frameSeq: 1 }))
    )
    expect(instance.dispatchInput).toHaveBeenCalledWith(
      'Input.dispatchMouseEvent',
      expect.objectContaining({ type: 'mousePressed', x: 100, y: 200 })
    )

    vi.mocked(instance.dispatchInput).mockClear()
    socket.emitEvent(
      'data',
      maskedTextFrame(JSON.stringify({ t: 'tap', x: 1e9, y: 1e9, revision: 1, frameSeq: 1 }))
    )
    expect(instance.dispatchInput).toHaveBeenCalledWith(
      'Input.dispatchMouseEvent',
      expect.objectContaining({ type: 'mousePressed', x: 156, y: 337.6 })
    )

    vi.mocked(instance.dispatchInput).mockClear()
    for (const listener of instance.frameListeners) {
      listener(jpegFrame(390, 844), {
        deviceWidth: 390,
        deviceHeight: 844,
        pageScaleFactor: 1,
        revision: 1
      })
    }
    socket.emitEvent(
      'data',
      maskedTextFrame(JSON.stringify({ t: 'tap', x: 250, y: 500, revision: 1, frameSeq: 2 }))
    )
    expect(instance.dispatchInput).toHaveBeenCalledWith(
      'Input.dispatchMouseEvent',
      expect.objectContaining({ type: 'mousePressed', x: 250, y: 500 })
    )
  })

  it('maps input against the last frame delivered to a slow client', async () => {
    const instance = fakeInstance()
    const socket = socketStub()
    createBrowserCast({
      enabled: () => true,
      desktopToken: () => 'desktop-secret',
      paired: () => true,
      getInstance: vi.fn(() => Promise.resolve(instance))
    }).upgrade(req('/api/browser/pinch/stream'), socket)
    await Promise.resolve()
    await Promise.resolve()

    for (const listener of instance.frameListeners) {
      listener(jpegFrame(390, 844), {
        deviceWidth: 390,
        deviceHeight: 844,
        pageScaleFactor: 1,
        revision: 1
      })
    }
    socket.setWritableLength(1_000_000)
    for (const listener of instance.frameListeners) {
      listener(jpegFrame(390, 844), {
        deviceWidth: 390,
        deviceHeight: 844,
        pageScaleFactor: 2.5,
        revision: 1
      })
    }

    socket.emitEvent(
      'data',
      maskedTextFrame(JSON.stringify({ t: 'tap', x: 250, y: 500, revision: 1, frameSeq: 1 }))
    )
    expect(instance.dispatchInput).toHaveBeenLastCalledWith(
      'Input.dispatchMouseEvent',
      expect.objectContaining({ type: 'mouseReleased', x: 250, y: 500 })
    )

    socket.emitEvent('drain')
    socket.emitEvent(
      'data',
      maskedTextFrame(JSON.stringify({ t: 'tap', x: 250, y: 500, revision: 1, frameSeq: 2 }))
    )
    expect(instance.dispatchInput).toHaveBeenLastCalledWith(
      'Input.dispatchMouseEvent',
      expect.objectContaining({ type: 'mouseReleased', x: 100, y: 200 })
    )

    socket.emitEvent(
      'data',
      maskedTextFrame(JSON.stringify({ t: 'tap', x: 250, y: 500, revision: 1, frameSeq: 1 }))
    )
    expect(instance.dispatchInput).toHaveBeenLastCalledWith(
      'Input.dispatchMouseEvent',
      expect.objectContaining({ type: 'mouseReleased', x: 250, y: 500 })
    )
  })

  it('enforces agent/transition holds but permits a current-revision pointer release', async () => {
    const instance = fakeInstance()
    const socket = socketStub()
    createBrowserCast({
      enabled: () => true,
      desktopToken: () => 'desktop-secret',
      paired: () => true,
      getInstance: vi.fn(() => Promise.resolve(instance))
    }).upgrade(req('/api/browser/secure/stream'), socket)
    await Promise.resolve()
    await Promise.resolve()

    for (const listener of instance.frameListeners) listener('current-frame', { revision: 1 })

    Object.assign(instance.viewportState, { agentHeld: true })
    socket.emitEvent(
      'data',
      maskedTextFrame(JSON.stringify({ t: 'move', x: 1, y: 1, revision: 1, frameSeq: 1 }))
    )
    expect(instance.dispatchInput).not.toHaveBeenCalled()

    socket.emitEvent(
      'data',
      maskedTextFrame(JSON.stringify({ t: 'touchend', x: 1, y: 1, revision: 1 }))
    )
    expect(instance.dispatchInput).toHaveBeenCalledWith(
      'Input.dispatchTouchEvent',
      { type: 'touchEnd', touchPoints: [] }
    )

    vi.mocked(instance.dispatchInput).mockClear()
    Object.assign(instance.viewportState, { agentHeld: false, transitioning: true })
    socket.emitEvent(
      'data',
      maskedTextFrame(JSON.stringify({ t: 'down', x: 1, y: 1, revision: 1, frameSeq: 1 }))
    )
    socket.emitEvent(
      'data',
      maskedTextFrame(JSON.stringify({ t: 'up', x: 1, y: 1, revision: 1, frameSeq: 1 }))
    )
    expect(instance.dispatchInput).toHaveBeenCalledTimes(1)
    expect(instance.dispatchInput).toHaveBeenCalledWith(
      'Input.dispatchMouseEvent',
      expect.objectContaining({ type: 'mouseReleased' })
    )
  })

  it('keeps a fast viewer flowing while a slow viewer retains only its latest frame', async () => {
    const instance = fakeInstance()
    const fast = socketStub()
    const slow = socketStub()
    const cast = createBrowserCast({
      enabled: () => true,
      desktopToken: () => 'desktop-secret',
      paired: () => true,
      getInstance: vi.fn(() => Promise.resolve(instance))
    })
    cast.upgrade(req('/api/browser/shared/stream'), fast)
    cast.upgrade(req('/api/browser/shared/stream'), slow)
    await Promise.resolve()
    await Promise.resolve()

    slow.setWritableLength(1_000_000)
    for (const listener of instance.frameListeners) listener('frame-one', {})
    for (const listener of instance.frameListeners) listener('frame-two', {})

    expect(fast.writes.join('')).toContain('frame-one')
    expect(fast.writes.join('')).toContain('frame-two')
    expect(slow.writes.join('')).not.toContain('frame-one')
    expect(slow.writes.join('')).not.toContain('frame-two')
    slow.emitEvent(
      'data',
      maskedTextFrame(JSON.stringify({ t: 'key', key: 'a', code: 'KeyA', revision: 1 }))
    )
    expect(instance.dispatchInput).not.toHaveBeenCalled()

    slow.setWritableLength(0)
    slow.emitEvent('drain')
    expect(slow.writes.join('')).not.toContain('frame-one')
    expect(slow.writes.join('')).toContain('frame-two')
    slow.emitEvent(
      'data',
      maskedTextFrame(JSON.stringify({ t: 'key', key: 'a', code: 'KeyA', revision: 1 }))
    )
    expect(instance.dispatchInput).toHaveBeenCalledTimes(2)
  })
})

describe('originAllowed (CSWSH / DNS-rebinding guard)', () => {
  it('allows no Origin (native / CLI client)', () => {
    expect(originAllowed({ headers: { host: '192.168.2.13:8643' } })).toBe(true)
  })
  it('allows a same-host Origin (the served phone bundle)', () => {
    expect(
      originAllowed({ headers: { origin: 'https://192.168.2.13:8643', host: '192.168.2.13:8643' } })
    ).toBe(true)
  })
  it('refuses a cross-origin web page', () => {
    expect(
      originAllowed({ headers: { origin: 'https://evil.example', host: '192.168.2.13:8643' } })
    ).toBe(false)
  })
  it('refuses a malformed Origin', () => {
    expect(originAllowed({ headers: { origin: 'not a url', host: '192.168.2.13:8643' } })).toBe(false)
  })
})

describe('a page’s copy reaches the viewer who just acted (page-copy.ts)', () => {
  const copyInstance = (): HeadlessInstance & { copyListeners: Set<(text: string) => void> } =>
    Object.assign(fakeInstance(), { copyListeners: new Set<(text: string) => void>() }) as HeadlessInstance & {
      copyListeners: Set<(text: string) => void>
    }
  const open = async (instance: HeadlessInstance): Promise<TestSocket> => {
    const socket = socketStub()
    createBrowserCast({ ...okDeps(), getInstance: vi.fn(() => Promise.resolve(instance)) }).upgrade(req('/api/browser/copy/stream'), socket)
    await Promise.resolve()
    await Promise.resolve()
    for (const listener of instance.frameListeners) listener('current-frame', { revision: 1 })
    return socket
  }
  const copies = (socket: TestSocket): string[] => socket.writes.filter((w) => w.includes('"t":"copy"')).map((w) => w.slice(w.indexOf('{')))
  const copy = (instance: { copyListeners: Set<(text: string) => void> }, text: string): void => {
    for (const listener of instance.copyListeners) listener(text)
  }

  it('forwards a copy that follows the viewer’s own input', async () => {
    const instance = copyInstance()
    const socket = await open(instance)
    socket.emitEvent('data', maskedTextFrame(JSON.stringify({ t: 'key', key: 'c', code: 'KeyC', revision: 1 })))
    copy(instance, 'the copied words')
    expect(copies(socket)).toEqual([JSON.stringify({ t: 'copy', text: 'the copied words' })])
  })

  it('forwards nothing a page copies on its own', async () => {
    const instance = copyInstance()
    const socket = await open(instance)
    copy(instance, 'unasked')
    expect(copies(socket)).toEqual([])
  })

  it('gives the copy to the viewer who clicked, not to another one watching', async () => {
    const instance = copyInstance()
    const actor = await open(instance)
    const watcher = await open(instance)
    actor.emitEvent('data', maskedTextFrame(JSON.stringify({ t: 'key', key: 'c', code: 'KeyC', revision: 1 })))
    copy(instance, 'mine')
    expect(copies(actor)).toHaveLength(1)
    expect(copies(watcher)).toEqual([])
  })

  it('stops listening when the viewer leaves', async () => {
    const instance = copyInstance()
    const socket = await open(instance)
    expect(instance.copyListeners.size).toBe(1)
    socket.emitEvent('close')
    expect(instance.copyListeners.size).toBe(0)
  })
})

// A view says how large it shows the page in the address it dials (cast-viewport.ts · dialledOffer): the page has
// it before its first picture is made, a round trip sooner than the same offer on the open line.
describe('the size a view says in the address it dials', () => {
  async function dial(query: string): Promise<HeadlessInstance> {
    const instance = fakeInstance()
    createBrowserCast({ ...okDeps(), getInstance: vi.fn(() => Promise.resolve(instance)) }).upgrade(req(`/api/browser/abc/stream?${query}`), socketStub())
    await Promise.resolve()
    await Promise.resolve()
    expect(instance.registerViewportViewer).toHaveBeenCalledTimes(1)
    return instance
  }

  it('is offered to the page as the viewer attaches, held to what this viewer may have', async () => {
    const instance = await dial('w=1280&h=800&h264=1&vw=368&vh=638&vs=3&token=t')
    expect(instance.offerViewport).toHaveBeenCalledTimes(1)
    // This page's instance says no scale it can stream: the ask's 3 is held to 1.
    expect(instance.offerViewport).toHaveBeenCalledWith(expect.any(String), { width: 368, height: 638, mobile: false })
  })

  it('is nothing for a view that says none, as every one before this: w and h are not a size to offer', async () => {
    for (const query of ['w=1280&h=800&h264=1&token=t', 'w=1280&h=800&vw=abc&vh=638&token=t']) {
      expect((await dial(query)).offerViewport, query).not.toHaveBeenCalled()
    }
  })
})
