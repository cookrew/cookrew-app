import { readFileSync } from 'node:fs'
// WHICH REQUESTS RIDE THE DIRECT LINK (rtc-plane.ts), AND WHEN THE PLANE
// MOVES ONTO IT AND BACK (path/rtc-adopt.ts).
import { afterEach, describe, expect, it, vi } from 'vitest'
import { bareWindow } from './support/memory-storage'
import { dataPlane, resetDataPlane, setDataPlane, subscribeDataPlane, fallBackToRelay } from '../src/renderer/src/data-plane'
import { linkPath, openEventSource, rtcLink, setRtcLink, viaLink, heldRtcLink } from '../src/renderer/src/rtc-plane'
import { adoptRtcLink } from '../src/renderer/src/path/rtc-adopt'
import { RtcEventSource, type RtcLink } from '../src/renderer/src/path/rtc-link'

const BASE = '/relay/@drej/desktop/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee'

const fakeLink = (via = '192.168.2.40'): RtcLink & { readonly fireClose: () => void; closed: boolean } => {
  const closers: (() => void)[] = []
  const link = {
    via,
    closed: false,
    request: () => new Promise<Response>(() => undefined),
    openSocket: (): never => {
      throw new Error('not in this test')
    },
    isOpen: () => !link.closed,
    onClose: (cb: () => void) => {
      closers.push(cb)
      return () => undefined
    },
    close: () => {
      if (link.closed) return
      link.closed = true
      closers.forEach((cb) => cb())
    },
    fireClose: () => link.close(),
    ended: () => (link.closed ? { reason: 'closed here', afterMs: 1000, rtt: null } : null),
    check: () => undefined,
    probe: () => Promise.resolve(!link.closed),
    sampleRtt: () => Promise.resolve(null)
  }
  return link
}

afterEach(() => {
  resetDataPlane()
  setRtcLink(null)
})

describe('the Mac path for a page URL', () => {
  it('drops exactly what the registry drops, and keeps a workspace slug', () => {
    expect(linkPath(`${BASE}/api/events?boot=1`, BASE)).toBe('/api/events?boot=1')
    expect(linkPath(`${BASE}/work/api/board`, `${BASE}`)).toBe('/work/api/board')
  })

  it('is the path itself on a page served at the root', () => {
    expect(linkPath('/api/board', '')).toBe('/api/board')
  })

  it('is nothing for an absolute URL, a protocol-relative one, or a path outside the base', () => {
    expect(linkPath('https://cookrew.dev/v2/hello/verify', BASE)).toBeNull()
    expect(linkPath('//evil.example/api/x', BASE)).toBeNull()
    expect(linkPath('/v2/me', BASE)).toBeNull()
    expect(linkPath('api/x', '')).toBeNull()
  })
})

describe('routing', () => {
  it('carries nothing while the plane is not the link, however open the link is', () => {
    setRtcLink(fakeLink())
    expect(viaLink('/api/board')).toBeNull()
    setDataPlane({ origin: 'https://192.168.2.40:8643', kind: 'lan' })
    expect(viaLink('/api/board')).toBeNull()
  })

  it('carries a request and a stream when the plane is the link', () => {
    const link = fakeLink()
    setRtcLink(link)
    setDataPlane({ origin: '', kind: 'lan', transport: 'rtc' })
    expect(viaLink('/api/board')).toEqual({ link, path: '/api/board' })
    vi.stubGlobal('window', bareWindow())
    const source = openEventSource('/api/events')
    expect(source).toBeInstanceOf(RtcEventSource)
    source.close()
    vi.unstubAllGlobals()
  })

  it('stops carrying the moment the link closes', () => {
    const link = fakeLink()
    setRtcLink(link)
    setDataPlane({ origin: '', kind: 'lan', transport: 'rtc' })
    link.close()
    expect(rtcLink()).toBeNull()
    expect(viaLink('/api/board')).toBeNull()
  })
})

describe('the plane, with the link in it', () => {
  it('keeps the relay URLs (origin empty) and is a different plane from the relay and from a direct origin', () => {
    const seen: string[] = []
    subscribeDataPlane((p) => void seen.push(`${p.kind}/${p.transport ?? '-'}/${p.origin}`))
    setDataPlane({ origin: 'ignored', kind: 'lan', transport: 'rtc' })
    setDataPlane({ origin: '', kind: 'lan', transport: 'rtc' })
    setDataPlane({ origin: 'https://192.168.2.40:8643', kind: 'lan' })
    expect(seen).toEqual(['lan/rtc/', 'lan/-/https://192.168.2.40:8643'])
  })

  it('drops the transport on the relay', () => {
    setDataPlane({ origin: '', kind: 'relay', transport: 'rtc' })
    expect(dataPlane()).toEqual({ origin: '', kind: 'relay' })
  })
})

describe('adopting the link', () => {
  const deps = (link: RtcLink | null) => ({
    connect: async () => link,
    plane: dataPlane,
    adopt: setDataPlane,
    fallBack: fallBackToRelay,
    setLink: setRtcLink,
    classify: (a: string): 'lan' | 'tailnet' | 'other' =>
      a.startsWith('192.168.') ? 'lan' : a.startsWith('100.') ? 'tailnet' : 'other',
    now: () => 0
  })

  it('adopts nothing from an answer that did not prove it came from the Mac, and reports why', async () => {
    const row = await adoptRtcLink({ ...deps(null), connect: async () => ({ unbound: 'binding did not verify' }) })
    expect(dataPlane()).toEqual({ origin: '', kind: 'relay' })
    expect(rtcLink()).toBeNull()
    expect(row).toEqual({ kind: 'rtc', name: 'webrtc: binding did not verify', outcome: 'unbound', ms: 0 })
  })

  it('moves the plane to LAN by the address the Mac named', async () => {
    const row = await adoptRtcLink(deps(fakeLink('192.168.2.40')))
    expect(dataPlane()).toEqual({ origin: '', kind: 'lan', transport: 'rtc' })
    expect(row).toEqual({ kind: 'rtc', name: '192.168.2.40', outcome: 'answered', ms: 0 })
  })

  it('moves it to TAILNET when that is the address', async () => {
    await adoptRtcLink(deps(fakeLink('100.68.81.64')))
    expect(dataPlane().kind).toBe('tailnet')
  })

  it('falls back to the relay when the link closes', async () => {
    const link = fakeLink()
    await adoptRtcLink(deps(link))
    link.fireClose()
    expect(dataPlane()).toEqual({ origin: '', kind: 'relay' })
    expect(rtcLink()).toBeNull()
  })

  it('leaves a plane that moved on alone when the old link closes', async () => {
    const link = fakeLink()
    await adoptRtcLink(deps(link))
    setDataPlane({ origin: 'https://192.168.2.40:8643', kind: 'lan' })
    link.fireClose()
    expect(dataPlane().origin).toBe('https://192.168.2.40:8643')
  })

  it('adopts nothing on an address it cannot name, and lets the link go', async () => {
    const link = fakeLink('198.18.0.1')
    await adoptRtcLink(deps(link))
    expect(dataPlane().kind).toBe('relay')
    expect(link.closed).toBe(true)
  })

  it('adopts nothing when another plane won while the link was opening', async () => {
    const link = fakeLink()
    const d = deps(link)
    await adoptRtcLink({
      ...d,
      connect: async () => {
        setDataPlane({ origin: 'https://192.168.2.40:8643', kind: 'lan' })
        return link
      }
    })
    expect(dataPlane().transport).toBeUndefined()
    expect(link.closed).toBe(true)
  })

  it('reports a timeout and stays on the relay when no link opens', async () => {
    const row = await adoptRtcLink(deps(null))
    expect(row.outcome).toBe('timeout')
    expect(dataPlane().kind).toBe('relay')
  })

  it('falls back when its link ends by itself, wired as the page wires it: the link it holds is asked for, open or not', async () => {
    // The link says it is closed before it tells anyone (rtc-link.ts · shut), so "the open link" is
    // already nobody by then: asked that way, the close would be taken for some other link's.
    const link = fakeLink()
    await adoptRtcLink({ ...deps(link), current: heldRtcLink })
    expect(dataPlane()).toEqual({ origin: '', kind: 'lan', transport: 'rtc' })
    link.fireClose()
    expect(dataPlane()).toEqual({ origin: '', kind: 'relay' })
    expect(heldRtcLink()).toBeNull()
  })

  it('is wired that way in the switcher', () => {
    const src = readFileSync('src/renderer/src/path/companion.ts', 'utf8')
    expect(src).toContain('current: heldRtcLink')
    expect(src).not.toContain('current: rtcLink')
  })

  it('adopts nothing when the machine it was opening to was left meanwhile, and lets the link go', async () => {
    const link = fakeLink()
    const setLink = vi.fn()
    let left = false
    const row = await adoptRtcLink({
      ...deps(link),
      setLink,
      live: () => !left,
      connect: async () => {
        // Another machine was entered while this one's link was opening.
        left = true
        return link
      }
    })
    expect(row.outcome).toBe('closed')
    expect(link.closed).toBe(true)
    expect(setLink).not.toHaveBeenCalled()
    expect(dataPlane()).toEqual({ origin: '', kind: 'relay' })
  })

  it('a link of the machine that was left, closing late, takes nothing from the next machine', async () => {
    const old = fakeLink()
    let left = false
    const ended = vi.fn()
    await adoptRtcLink({ ...deps(old), live: () => !left, current: heldRtcLink, ended })
    // The next machine is in scope, on a link of its own.
    left = true
    const next = fakeLink('192.168.2.41')
    setRtcLink(next)
    setDataPlane({ origin: '', kind: 'lan', transport: 'rtc' })
    old.fireClose()
    expect(rtcLink()).toBe(next)
    expect(dataPlane()).toEqual({ origin: '', kind: 'lan', transport: 'rtc' })
    expect(ended).not.toHaveBeenCalled()
  })
})

describe('how large an attachment may be on the path it would take', () => {
  // A fresh module graph per case: the console scope below must not leak into the suites above.
  const fresh = async (machine: string | null): Promise<{
    attachLimit: typeof import('../src/renderer/src/rtc-plane').attachLimit
    setDataPlane: typeof import('../src/renderer/src/data-plane').setDataPlane
  }> => {
    vi.resetModules()
    if (machine !== null) {
      const { inConsole } = await import('./support/console-scope')
      await inConsole(machine)
    }
    const { attachLimit } = await import('../src/renderer/src/rtc-plane')
    const { setDataPlane: move } = await import('../src/renderer/src/data-plane')
    return { attachLimit, setDataPlane: move }
  }
  const MACHINE = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee'

  it("is the relay's on cookrew.dev's relay in the clear, where the registry refuses more", async () => {
    const { attachLimit } = await fresh(MACHINE)
    expect(attachLimit(() => false)).toEqual({ bytes: 4 * 1024 * 1024, via: 'relay' })
    // A page holding no connect code has no sealed session to the machine.
    expect(attachLimit()).toEqual({ bytes: 4 * 1024 * 1024, via: 'relay' })
  })

  it('is 25 MB on the relay sealed, whose body goes as many small POSTs', async () => {
    const { attachLimit } = await fresh(MACHINE)
    expect(attachLimit(() => true)).toEqual({ bytes: 25 * 1024 * 1024, via: 'relay' })
  })

  it("is the Mac's on the direct link, which carries the relay's URLs and none of its ceiling", async () => {
    const { attachLimit, setDataPlane: move } = await fresh(MACHINE)
    move({ origin: '', kind: 'lan', transport: 'rtc' })
    expect(attachLimit()).toEqual({ bytes: 100 * 1024 * 1024, via: 'mac' })
  })

  it("is the Mac's on a direct address, and on the Mac's own page", async () => {
    const onConsole = await fresh(MACHINE)
    onConsole.setDataPlane({ origin: 'https://192.168.2.40:8643', kind: 'lan' })
    expect(onConsole.attachLimit().via).toBe('mac')
    const ownPage = await fresh(null)
    expect(ownPage.attachLimit().via).toBe('mac')
  })
})
