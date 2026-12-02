// CLOSED SHADOW ROOTS, JUDGED ON WHAT WAS OBSERVED OF EACH BATCH: EVERY WAY IT FAILS CLOSED (main/replica/closed-root-guard.ts).
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ClosedRootGuard, REPLICA_CHECK_DEADLINE_MS, REPLICA_CHECK_NODES_MAX, REPLICA_DOM_NODES_MAX } from '../src/main/replica/closed-root-guard'
import type { ReplicaCdp } from '../src/main/replica/replica-tap'

type Answer = (params: Record<string, unknown>) => unknown

/** A page's CDP session: answers by method (a function, a value, or a promise), every call recorded. */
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
  const methods = (): string[] => sent.map((one) => one.method)
  let closed = 0
  const guard = new ClosedRootGuard(cdp, { context: () => 41, removedFunction: 'function () { return [] }', onClosed: () => void (closed += 1) })
  return { cdp, sent, fire, methods, guard, closedCount: () => closed }
}

const small = { 'Runtime.evaluate': () => ({ result: { value: 120 } }) }
const cleanDoc = { 'DOM.getDocument': () => ({ root: { nodeName: '#document', children: [{ nodeName: 'DIV' }] } }) }
/** The page's frame tree: the top frame's origin, and no child frame (a child of its origin seals: replica-frame-origin.test.ts). */
const noFrames = { 'Page.getFrameTree': () => ({ frameTree: { frame: { id: 'top', securityOrigin: 'https://shop.example', url: 'https://shop.example/' }, childFrames: [] } }) }
const noneRemoved = {
  'Runtime.callFunctionOn': () => ({ result: { objectId: 'list-1' } }),
  'Runtime.getProperties': () => ({ result: [{ name: 'length', value: { type: 'number' } }] })
}

afterEach(() => void vi.useRealTimers())

describe('the start of a document', () => {
  it('a document under the bound with no closed root may begin; one read, after the count', async () => {
    const { guard, methods } = page({ ...small, ...cleanDoc, ...noFrames })
    expect(await guard.start()).toBe(true)
    expect(methods()).toEqual(['Runtime.evaluate', 'DOM.getDocument', 'Page.enable', 'Page.getFrameTree'])
  })

  it('a document over REPLICA_DOM_NODES_MAX is never read whole: it begins sealed', async () => {
    const { guard, methods } = page({ 'Runtime.evaluate': () => ({ result: { value: REPLICA_DOM_NODES_MAX + 1 } }), ...cleanDoc })
    expect(await guard.start()).toBe(false)
    expect(methods()).not.toContain('DOM.getDocument')
  })

  it('a whole read past the deadline, a count that fails, or a closed root: sealed', async () => {
    vi.useFakeTimers()
    const slow = page({ ...small, 'DOM.getDocument': () => new Promise(() => undefined) })
    const pending = slow.guard.start()
    await vi.advanceTimersByTimeAsync(REPLICA_CHECK_DEADLINE_MS + 1)
    expect(await pending).toBe(false)
    vi.useRealTimers()
    const failing = page({ 'Runtime.evaluate': () => Promise.reject(new Error('gone')), ...cleanDoc })
    expect(await failing.guard.start()).toBe(false)
    const closed = page({ ...small, 'DOM.getDocument': () => ({ root: { children: [{ shadowRoots: [{ shadowRootType: 'closed' }] }] } }) })
    expect(await closed.guard.start()).toBe(false)
  })
})

describe('a check of the batches since the last one', () => {
  it('nothing observed, nothing removed: released, without reading the document', async () => {
    const { guard, methods } = page({ ...small, ...cleanDoc, ...noFrames, ...noneRemoved })
    await guard.start()
    const before = methods().length
    expect(await guard.check(1)).toBe(true)
    expect(methods().slice(before)).not.toContain('DOM.getDocument')
  })

  it('an inserted node: its whole subtree is asked for; a closed root in it, or a request that fails, is no release', async () => {
    const one = page({ ...small, ...cleanDoc, ...noFrames, ...noneRemoved })
    await one.guard.start()
    one.fire('DOM.childNodeInserted', { parentNodeId: 1, node: { nodeId: 9, nodeName: 'SECTION' } })
    expect(one.sent.find((call) => call.method === 'DOM.requestChildNodes')?.params).toEqual({ nodeId: 9, depth: -1, pierce: true })
    one.fire('DOM.setChildNodes', { parentId: 9, nodes: [{ nodeName: 'DIV', children: [{ nodeName: 'SPAN', shadowRoots: [{ shadowRootType: 'closed' }] }] }] })
    expect(await one.guard.check(1)).toBe(false)
    expect(one.closedCount()).toBe(1)

    const two = page({ ...small, ...cleanDoc, ...noFrames, ...noneRemoved, 'DOM.requestChildNodes': () => Promise.reject(new Error('no node')) })
    await two.guard.start()
    two.fire('DOM.childNodeInserted', { parentNodeId: 1, node: { nodeId: 9, nodeName: 'SECTION' } })
    expect(await two.guard.check(1)).toBe(false)
  })

  it('a subtree that does not come back within the deadline is no release', async () => {
    vi.useFakeTimers()
    const { guard, fire } = page({ ...small, ...cleanDoc, ...noFrames, ...noneRemoved, 'DOM.requestChildNodes': () => new Promise(() => undefined) })
    await guard.start()
    fire('DOM.childNodeInserted', { parentNodeId: 1, node: { nodeId: 9 } })
    const pending = guard.check(1)
    await vi.advanceTimersByTimeAsync(REPLICA_CHECK_DEADLINE_MS + 1)
    expect(await pending).toBe(false)
  })

  it('more inserted nodes than one check may inspect is no release', async () => {
    const { guard, fire } = page({ ...small, ...cleanDoc, ...noFrames, ...noneRemoved })
    await guard.start()
    for (let n = 0; n <= REPLICA_CHECK_NODES_MAX; n += 1) fire('DOM.childNodeInserted', { parentNodeId: 1, node: { nodeId: 100 + n } })
    expect(await guard.check(1)).toBe(false)
  })

  it('a removed element is described after removal: a closed root on it seals; one that cannot be described is no release', async () => {
    const removedWith = (node: unknown): Record<string, Answer> => ({
      'Runtime.callFunctionOn': () => ({ result: { objectId: 'list-1' } }),
      'Runtime.getProperties': () => ({ result: [{ name: '0', value: { objectId: 'node-1', subtype: 'node' } }] }),
      'DOM.describeNode': () => node
    })
    const flash = page({ ...small, ...cleanDoc, ...noFrames, ...removedWith({ node: { nodeName: 'P', shadowRoots: [{ shadowRootType: 'closed' }] } }) })
    await flash.guard.start()
    expect(await flash.guard.check(1)).toBe(false)
    expect(flash.closedCount()).toBe(1)
    expect(flash.sent.find((call) => call.method === 'DOM.describeNode')?.params).toEqual({ objectId: 'node-1', depth: -1, pierce: true })
    expect(flash.methods()).toContain('Runtime.releaseObjectGroup')

    const plain = page({ ...small, ...cleanDoc, ...noFrames, ...removedWith({ node: { nodeName: 'P', children: [] } }) })
    await plain.guard.start()
    expect(await plain.guard.check(1)).toBe(true)

    const broken = page({ ...small, ...cleanDoc, ...noFrames, ...removedWith(Promise.reject(new Error('detached'))) })
    await broken.guard.start()
    expect(await broken.guard.check(1)).toBe(false)

    const unlisted = page({ ...small, ...cleanDoc, ...noFrames, 'Runtime.callFunctionOn': () => ({ exceptionDetails: { text: 'no recorder' } }) })
    await unlisted.guard.start()
    expect(await unlisted.guard.check(1)).toBe(false)
  })

  it('a closed root pushed on a known node seals at once; every later check fails until a new document starts', async () => {
    const { guard, fire, closedCount } = page({ ...small, ...cleanDoc, ...noFrames, ...noneRemoved })
    await guard.start()
    fire('DOM.shadowRootPushed', { hostId: 5, root: { shadowRootType: 'closed' } })
    expect(closedCount()).toBe(1)
    expect(await guard.check(1)).toBe(false)
    expect(await guard.check(2)).toBe(false)
    expect(await guard.start()).toBe(true)
    expect(await guard.check(3)).toBe(true)
  })
})
