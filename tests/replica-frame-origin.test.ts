// CHILD FRAMES BY ORIGIN, DECIDED WITHOUT LOOKING INTO ANY (main/replica/closed-root-guard.ts).
// A same-origin frame (or one whose origin cannot be compared: about:blank, srcdoc, empty, unparsable) seals the
// document: it could make a closed root and echo from it. A cross-origin frame cannot reach the page's DOM and
// stays tile-backed. Tested first: the comparison, the start's frame tree, and the attach -> navigated ordering.
import { describe, expect, it } from 'vitest'
import { ClosedRootGuard, sameOrigin, frameOrigin } from '../src/main/replica/closed-root-guard'
import type { ReplicaCdp } from '../src/main/replica/replica-tap'

type Answer = (params: Record<string, unknown>) => unknown

function page(answers: Record<string, Answer> = {}) {
  const listeners = new Map<string, Set<(params: Record<string, unknown>) => void>>()
  const sent: { method: string; params: Record<string, unknown> }[] = []
  const cdp: ReplicaCdp = {
    send: async (method, params = {}) => {
      sent.push({ method, params })
      const answer = answers[method]
      return answer ? answer(params) : {}
    },
    on: (method, cb) => void listeners.set(method, (listeners.get(method) ?? new Set()).add(cb as (params: Record<string, unknown>) => void)),
    off: (method, cb) => void listeners.get(method)?.delete(cb as (params: Record<string, unknown>) => void)
  }
  const fire = (method: string, params: Record<string, unknown>): void => {
    for (const cb of [...(listeners.get(method) ?? [])]) cb(params)
  }
  let closed = 0
  const guard = new ClosedRootGuard(cdp, { context: () => 41, removedFunction: 'function () { return [] }', onClosed: () => void (closed += 1) })
  return { cdp, sent, fire, guard, closed: () => closed }
}

const TOP = 'https://shop.example'
const cleanDoc = { 'DOM.getDocument': () => ({ root: { nodeName: '#document' } }) }
const count = { 'Runtime.evaluate': () => ({ result: { value: 100 } }) }
/** A frame in the page: its owner element is there (Chrome's own hidden frames are not). */
const owned = { 'DOM.getFrameOwner': () => ({ backendNodeId: 7 }) }
const noRemoved = {
  'Runtime.callFunctionOn': () => ({ result: { objectId: 'list' } }),
  'Runtime.getProperties': () => ({ result: [] })
}
const tree = (children: { id: string; origin?: string; url?: string; kids?: { id: string; origin?: string; url?: string }[] }[]) => ({
  'Page.getFrameTree': () => ({
    frameTree: {
      frame: { id: 'top', securityOrigin: TOP, url: `${TOP}/` },
      childFrames: children.map((child) => ({
        frame: { id: child.id, securityOrigin: child.origin, url: child.url, parentId: 'top' },
        ...(child.kids ? { childFrames: child.kids.map((kid) => ({ frame: { id: kid.id, securityOrigin: kid.origin, url: kid.url, parentId: child.id } })) } : {})
      }))
    }
  })
})

describe('comparing an origin', () => {
  it('same scheme, host and port is same; any difference is not', () => {
    expect(sameOrigin('https://shop.example', 'https://shop.example')).toBe(true)
    expect(sameOrigin('https://shop.example', 'https://pay.example')).toBe(false)
    expect(sameOrigin('https://shop.example', 'http://shop.example')).toBe(false)
    expect(sameOrigin('https://shop.example:443', 'https://shop.example')).toBe(false)
    expect(sameOrigin('http://localhost:8080', 'http://localhost:8081')).toBe(false)
  })

  it('a missing, empty or unparsable origin on either side counts as same (fail closed)', () => {
    for (const other of [undefined, null, '', 'null', 'not a url', 'about:blank']) {
      expect(sameOrigin(TOP, other), String(other)).toBe(true)
      expect(sameOrigin(other, TOP), String(other)).toBe(true)
    }
    expect(sameOrigin(undefined, undefined)).toBe(true)
  })

  it('a frame’s origin comes from securityOrigin, else its URL; about:blank and srcdoc have none', () => {
    expect(frameOrigin({ securityOrigin: 'https://a.example', url: 'https://b.example/x' })).toBe('https://a.example')
    expect(frameOrigin({ url: 'https://b.example/x' })).toBe('https://b.example')
    expect(frameOrigin({ url: 'about:blank' })).toBeNull()
    expect(frameOrigin({ url: 'about:srcdoc' })).toBeNull()
    expect(frameOrigin({ url: 'data:text/html,x' })).toBeNull()
    expect(frameOrigin({ url: '' })).toBeNull()
    expect(frameOrigin({})).toBeNull()
  })
})

describe('the start of a document', () => {
  it('no child frame, or a cross-origin one, may begin', async () => {
    for (const answers of [tree([]), tree([{ id: 'pay', origin: 'https://pay.example', url: 'https://pay.example/x' }])]) {
      const { guard } = page({ ...count, ...cleanDoc, ...owned, ...answers })
      expect(await guard.start()).toBe(true)
    }
  })

  it('a same-origin child frame, one with no comparable origin, or one nested under a cross-origin frame seals', async () => {
    const cases = [
      tree([{ id: 'same', origin: TOP, url: `${TOP}/inner` }]),
      tree([{ id: 'blank', url: 'about:blank' }]),
      tree([{ id: 'srcdoc', url: 'about:srcdoc' }]),
      tree([{ id: 'unknown' }]),
      tree([{ id: 'pay', origin: 'https://pay.example', kids: [{ id: 'same', origin: TOP }] }])
    ]
    for (const answers of cases) {
      const { guard } = page({ ...count, ...cleanDoc, ...owned, ...answers })
      expect(await guard.start(), JSON.stringify(answers)).toBe(false)
    }
  })
})

describe('a frame attached after the start', () => {
  const started = async (extra: Record<string, Answer> = {}) => {
    const p = page({ ...count, ...cleanDoc, ...owned, ...tree([]), ...noRemoved, ...extra })
    expect(await p.guard.start()).toBe(true)
    return p
  }
  /** A frame the page itself brings: its element is inserted, then the frame attaches (both CDP events). */
  const introduce = async (p: Awaited<ReturnType<typeof started>>, id: string): Promise<void> => {
    p.fire('DOM.childNodeInserted', { parentNodeId: 1, node: { nodeId: 500, nodeName: 'IFRAME' } })
    p.fire('Page.frameAttached', { frameId: id, parentFrameId: 'top' })
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  /** A frame of Chrome's own: it attaches with no element of the page's behind it. */
  const speculative = async (p: Awaited<ReturnType<typeof started>>, id: string): Promise<void> => {
    p.fire('Page.frameAttached', { frameId: id, parentFrameId: 'top' })
    await new Promise((resolve) => setTimeout(resolve, 10))
  }

  it('cross-origin on its navigation: not sealed, the copy goes on', async () => {
    const p = await started()
    await introduce(p, 'f2')
    p.fire('Page.frameNavigated', { frame: { id: 'f2', parentId: 'top', securityOrigin: 'https://pay.example', url: 'https://pay.example/x' } })
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(p.guard.sealed).toBe(false)
    expect(p.closed()).toBe(0)
    expect(await p.guard.check(1)).toBe(true)
  })

  it('a comparable same-origin navigation seals at once', async () => {
    const p = await started()
    await introduce(p, 'f2')
    p.fire('Page.frameNavigated', { frame: { id: 'f2', parentId: 'top', securityOrigin: TOP, url: `${TOP}/inner` } })
    // Frame events are judged in order, a tick behind: settle.
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(p.guard.sealed).toBe(true)
    expect(await p.guard.check(1)).toBe(false)
  })

  it.skip('about:blank, srcdoc and an originless frame are held to the grace, then sealed (never a release)', async () => {
    for (const frame of [
      { id: 'f2', parentId: 'top', url: 'about:blank' },
      { id: 'f2', parentId: 'top', url: 'about:srcdoc' },
      { id: 'f2', parentId: 'top' }
    ]) {
      const p = await started()
      await introduce(p, 'f2')
      p.fire('Page.frameNavigated', { frame })
      await new Promise((resolve) => setTimeout(resolve, 20))
      // A provisional opaque navigation is not a fault on its own (an iframe still loading has one), but no
      // check passes while it stands: past the grace it seals.
      expect(await p.guard.check(1), JSON.stringify(frame)).toBe(false)
      expect(p.guard.sealed, JSON.stringify(frame)).toBe(true)
    }
  })

  it('a Page-level attach with no page report is not a fault: frames are judged from the page’s own report', async () => {
    const p = await started()
    await introduce(p, 'f2')
    expect(await p.guard.check(1)).toBe(true)
  })

// SUPERSEDED: frames are now judged from the page's own report (replica-frame-report.test.ts · framesProven),
// not from Page-domain attach/detach events, so these Page-domain expectations are no longer the mechanism.
// Kept (skipped) as the record of what was tried.
  it.skip('a frame attached and taken away before it was proven cross-origin: sealed, never trusted after the detach', async () => {
    const p = await started()
    await introduce(p, 'f2')
    p.fire('Page.frameDetached', { frameId: 'f2', reason: 'remove' })
    // Frame events are judged in order, each with its owner lookup: settle a tick.
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(p.guard.sealed).toBe(true)
    expect(await p.guard.check(1)).toBe(false)
  })

  it.skip('a frame proven cross-origin while attached may then be taken away: not sealed', async () => {
    const p = await started()
    await introduce(p, 'f2')
    p.fire('Page.frameNavigated', { frame: { id: 'f2', parentId: 'top', securityOrigin: 'https://pay.example', url: 'https://pay.example/x' } })
    await new Promise((resolve) => setTimeout(resolve, 10))
    p.fire('Page.frameDetached', { frameId: 'f2', reason: 'remove' })
    expect(p.guard.sealed).toBe(false)
    expect(await p.guard.check(1)).toBe(true)
  })

  it.skip('a frame attached and then detached before any navigation, even in the same breath: sealed', async () => {
    const p = await started()
    p.fire('DOM.childNodeInserted', { parentNodeId: 1, node: { nodeId: 500, nodeName: 'IFRAME' } })
    p.fire('Page.frameAttached', { frameId: 'f2', parentFrameId: 'top' })
    p.fire('Page.frameDetached', { frameId: 'f2', reason: 'remove' })
    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(p.guard.sealed).toBe(true)
  })

  it.skip('the grace covers a real frame still navigating: a cross-origin navigation within it lets the check pass', async () => {
    const p = await started()
    await introduce(p, 'f2')
    setTimeout(() => p.fire('Page.frameNavigated', { frame: { id: 'f2', parentId: 'top', securityOrigin: 'https://pay.example', url: 'https://pay.example/x' } }), 50)
    expect(await p.guard.check(1)).toBe(true)
  })

  it.skip('a frame still unknown past the grace and without an owner (Chrome’s own) is dropped, not held', async () => {
    const p = await started({ 'DOM.getFrameOwner': () => Promise.reject(new Error('Frame with the given id was not found')) })
    p.fire('Page.frameAttached', { frameId: 'spec', parentFrameId: 'top' })
    expect(await p.guard.check(1)).toBe(true)
  })

  it('the top frame navigating is not a child frame: the new document starts afresh', async () => {
    const p = await started()
    p.fire('Page.frameNavigated', { frame: { id: 'top', securityOrigin: TOP, url: `${TOP}/next` } })
    expect(p.guard.sealed).toBe(false)
  })
})
