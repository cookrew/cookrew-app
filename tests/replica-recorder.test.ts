// THE RECORDER A CARD'S CHROME RUNS (main/replica/recorder-script.ts) AND HOW IT IS PUT THERE (replica-tap.ts).
import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import {
  REPLICA_BINDING,
  REPLICA_RECORD_OPTIONS,
  REPLICA_WORLD,
  recorderScript,
  scrollExpression
} from '../src/main/replica/recorder-script'
import { RRWEB_SHA256, RRWEB_SOURCE, RRWEB_VERSION } from '../src/main/replica/rrweb.vendor'
import { startReplicaTap, type ReplicaCdp } from '../src/main/replica/replica-tap'

describe('the vendored rrweb', () => {
  it('is rrweb 2.2.2 exactly as published', () => {
    expect(RRWEB_VERSION).toBe('2.2.2')
    expect(createHash('sha256').update(RRWEB_SOURCE).digest('hex')).toBe(RRWEB_SHA256)
  })
})

describe('the recorder', () => {
  it('records what a phone needs and nothing it must not fetch or run', () => {
    expect(REPLICA_RECORD_OPTIONS).toMatchObject({
      recordCanvas: false,
      inlineStylesheet: true,
      maskAllInputs: false,
      collectFonts: false,
      recordCrossOriginIframes: false
    })
    expect(REPLICA_RECORD_OPTIONS.blockSelector).toContain('video')
    expect(REPLICA_RECORD_OPTIONS.blockSelector).toContain('canvas')
  })

  it('is one script that parses, runs only in the top frame, reports through its own binding, and uses the layout width', () => {
    const script = recorderScript()
    expect(() => new Function(script)).not.toThrow()
    expect(script).toContain('window.top !== window')
    expect(script).toContain(REPLICA_BINDING)
    expect(script).toContain('document.documentElement.clientWidth')
    expect(script.split(RRWEB_SOURCE)).toHaveLength(2)
  })

  it('scrolls by a fixed call with whole numbers only: nothing from the phone becomes code', () => {
    expect(scrollExpression(0, 12, 800)).toMatch(/\.scroll\(0, 12, 800\)$/)
    expect(() => scrollExpression(0, Number.NaN, 1)).toThrow()
    expect(() => scrollExpression(1.5, 0, 1)).toThrow()
    expect(() => scrollExpression(0, '1);alert(1' as unknown as number, 1)).toThrow()
  })
})

/** A page's CDP connection that records every command and lets a test fire events. */
function fakeCdp() {
  const sent: { method: string; params: Record<string, unknown> }[] = []
  const listeners = new Map<string, Set<(params: Record<string, unknown>) => void>>()
  const answers: Record<string, unknown> = {
    'Page.addScriptToEvaluateOnNewDocument': { identifier: 'script-1' },
    'Page.getFrameTree': { frameTree: { frame: { id: 'top' } } },
    'Page.createIsolatedWorld': { executionContextId: 41 },
    'Runtime.evaluate': { result: { value: null } }
  }
  const cdp: ReplicaCdp = {
    send: async (method, params = {}) => {
      sent.push({ method, params })
      return answers[method] ?? {}
    },
    on: (method, cb) => {
      const set = listeners.get(method) ?? new Set()
      set.add(cb as (params: Record<string, unknown>) => void)
      listeners.set(method, set)
    },
    off: (method, cb) => void listeners.get(method)?.delete(cb as (params: Record<string, unknown>) => void)
  }
  const fire = (method: string, params: Record<string, unknown>): void => {
    for (const cb of [...(listeners.get(method) ?? [])]) cb(params)
  }
  const count = (): number => [...listeners.values()].reduce((sum, set) => sum + set.size, 0)
  return { cdp, sent, fire, count }
}

describe('putting the recorder into a card page', () => {
  it('adds a binding scoped to its own world, runs in every new document of that world and in the one already loaded', async () => {
    const { cdp, sent } = fakeCdp()
    await startReplicaTap(cdp, () => undefined)
    const methods = sent.map((one) => one.method)
    expect(methods).toEqual([
      'Runtime.addBinding',
      'Page.addScriptToEvaluateOnNewDocument',
      'Page.getFrameTree',
      'Page.createIsolatedWorld',
      'Runtime.evaluate'
    ])
    expect(sent[0].params).toEqual({ name: REPLICA_BINDING, executionContextName: REPLICA_WORLD })
    expect(sent[1].params).toMatchObject({ worldName: REPLICA_WORLD })
    expect(sent[3].params).toMatchObject({ frameId: 'top', worldName: REPLICA_WORLD })
    expect(sent[4].params).toMatchObject({ contextId: 41 })
  })

  it('never evaluates anything in the page’s own world', async () => {
    const { cdp, sent, fire } = fakeCdp()
    const tap = await startReplicaTap(cdp, () => undefined)
    fire('Runtime.executionContextCreated', { context: { id: 77, name: REPLICA_WORLD, auxData: { frameId: 'top', isDefault: false } } })
    await tap.scroll(0, 0, 300)
    await tap.checkpoint()
    await tap.stop()
    for (const one of sent.filter((s) => s.method === 'Runtime.evaluate')) expect(typeof one.params.contextId).toBe('number')
  })

  it('hands on its own binding calls only', async () => {
    const { cdp, fire } = fakeCdp()
    const heard: string[] = []
    await startReplicaTap(cdp, (payload) => heard.push(payload))
    fire('Runtime.bindingCalled', { name: REPLICA_BINDING, payload: '{"k":"hello"}' })
    fire('Runtime.bindingCalled', { name: '__cookrewFields', payload: 'hello' })
    expect(heard).toEqual(['{"k":"hello"}'])
  })

  it('scrolls in the recorder world of the current top document, not a child frame’s', async () => {
    const { cdp, sent, fire } = fakeCdp()
    const tap = await startReplicaTap(cdp, () => undefined)
    fire('Runtime.executionContextCreated', { context: { id: 90, name: REPLICA_WORLD, auxData: { frameId: 'child', isDefault: false } } })
    fire('Runtime.executionContextCreated', { context: { id: 91, name: '', auxData: { frameId: 'top', isDefault: true } } })
    await tap.scroll(0, 0, 10)
    expect(sent.at(-1)?.params).toMatchObject({ contextId: 41, expression: scrollExpression(0, 0, 10) })
    fire('Runtime.executionContextCreated', { context: { id: 92, name: REPLICA_WORLD, auxData: { frameId: 'top', isDefault: false } } })
    await tap.scroll(0, 0, 20)
    expect(sent.at(-1)?.params).toMatchObject({ contextId: 92 })
  })

  it('stops: the script leaves new documents, the binding goes, and nothing more is heard', async () => {
    const { cdp, sent, fire, count } = fakeCdp()
    const heard: string[] = []
    const tap = await startReplicaTap(cdp, (payload) => heard.push(payload))
    await tap.stop()
    expect(sent.map((s) => s.method)).toEqual(expect.arrayContaining(['Page.removeScriptToEvaluateOnNewDocument', 'Runtime.removeBinding']))
    expect(sent.find((s) => s.method === 'Page.removeScriptToEvaluateOnNewDocument')?.params).toEqual({ identifier: 'script-1' })
    fire('Runtime.bindingCalled', { name: REPLICA_BINDING, payload: '{}' })
    expect(heard).toEqual([])
    expect(count()).toBe(0)
  })
})
