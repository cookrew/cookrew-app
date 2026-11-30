// THE RECORDER A CARD'S CHROME RUNS (main/replica/recorder-script.ts) AND HOW IT IS PUT THERE (replica-tap.ts).
import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import {
  CONTROL_FUNCTION,
  REPLICA_BINDING,
  REPLICA_CONTROLS,
  REPLICA_RECORD_OPTIONS,
  REPLICA_WORLD,
  recorderScript,
  scrollExpression
} from '../src/main/replica/recorder-script'
import { SECRET_AUTOCOMPLETE } from '../src/shared/replica-sanitize'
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

  it('offers the intents’ controls, and the one function that calls them answers only those', () => {
    const script = recorderScript()
    for (const name of REPLICA_CONTROLS) expect(script).toContain(`${name}: function`)
    const call = new Function(`return (${CONTROL_FUNCTION})`)() as (name: string, a?: unknown, b?: unknown) => unknown
    const control = { locate: (id: number) => ({ id }), stop: () => 'stopped' }
    const global = globalThis as Record<string, unknown>
    global.__cookrewReplicaControl = control
    try {
      expect(call('locate', 7)).toEqual({ id: 7 })
      expect(call('stop')).toBeNull()
      expect(call('constructor')).toBeNull()
    } finally {
      delete global.__cookrewReplicaControl
    }
  })

  it('knows a secret field by the sanitizer’s own rule, so a phone’s edit of a mask is mapped onto the real value', () => {
    expect(recorderScript()).toContain(SECRET_AUTOCOMPLETE.source)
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

  it('calls a control in the recorder’s world with the phone’s values as arguments, never as code', async () => {
    const { cdp, sent } = fakeCdp()
    const tap = await startReplicaTap(cdp, () => undefined)
    await tap.control('edit', [7, '"); alert(1); ("'])
    const call = sent.at(-1)
    expect(call?.method).toBe('Runtime.callFunctionOn')
    expect(call?.params).toMatchObject({
      functionDeclaration: CONTROL_FUNCTION,
      executionContextId: 41,
      arguments: [{ value: 'edit' }, { value: 7 }, { value: '"); alert(1); ("' }],
      returnByValue: true
    })
    expect(String(call?.params.functionDeclaration)).not.toContain('alert')
  })

  it('a control’s answer is its value; a control that threw is an error, not an answer', async () => {
    const { cdp } = fakeCdp()
    const answers: unknown[] = [{ result: { value: { x: 1, y: 2, inView: true } } }, { exceptionDetails: { text: 'Uncaught' } }]
    const tap = await startReplicaTap({ ...cdp, send: async (method, params) => (method === 'Runtime.callFunctionOn' ? answers.shift() : cdp.send(method, params)) }, () => undefined)
    expect(await tap.control('locate', [7])).toEqual({ x: 1, y: 2, inView: true })
    await expect(tap.control('locate', [7])).rejects.toThrow()
  })

  it('a trusted input command goes to the page; after stop, neither a control nor an input reaches it', async () => {
    const { cdp, sent } = fakeCdp()
    const tap = await startReplicaTap(cdp, () => undefined)
    await tap.input('Input.insertText', { text: 'mira' })
    expect(sent.at(-1)).toEqual({ method: 'Input.insertText', params: { text: 'mira' } })
    await tap.stop()
    const before = sent.length
    expect(await tap.control('locate', [7])).toBeNull()
    await tap.input('Input.dispatchMouseEvent', { type: 'mousePressed', x: 1, y: 1 })
    expect(sent).toHaveLength(before)
  })

  it('with no recorder world for the document on screen (it is loading), a control finds nothing', async () => {
    const { cdp, sent, fire } = fakeCdp()
    const tap = await startReplicaTap(cdp, () => undefined)
    fire('Runtime.executionContextsCleared', {})
    const before = sent.length
    expect(await tap.control('locate', [7])).toBeNull()
    expect(sent).toHaveLength(before)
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
