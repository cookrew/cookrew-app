// THE RECORDER A CARD'S CHROME RUNS (main/replica/recorder-script.ts) AND HOW IT IS PUT THERE (replica-tap.ts).
import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import {
  CONTROL_FUNCTION,
  REPLICA_BINDING,
  REPLICA_CONTROLS,
  REPLICA_RECORD_OPTIONS,
  REPLICA_WORLD,
  ROI_SELECTOR,
  recorderScript,
  scrollExpression
} from '../src/main/replica/recorder-script'
import { SECRET_AUTOCOMPLETE } from '../src/shared/replica-sanitize'
import { RRWEB_SHA256, RRWEB_SOURCE, RRWEB_VERSION } from '../src/main/replica/rrweb.vendor'
import { startReplicaTap, type ReplicaCdp } from '../src/main/replica/replica-tap'
import { REPLICA_TILE_QUALITY } from '../src/main/replica/replica-tiles'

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
      // Every input value goes through the page's own mask, which decides per element (sensitive-script.ts);
      // listed type by type, because rrweb's maskAllInputs leaves hidden fields out.
      maskAllInputs: false,
      maskInputOptions: expect.objectContaining({ password: true, hidden: true, text: true, textarea: true, select: true }),
      collectFonts: false,
      recordCrossOriginIframes: false
    })
    expect(recorderScript()).toContain('options.maskInputFn = maskInput')
    expect(recorderScript()).not.toContain("k: 'secrets'")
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

  it('offers the tiles’ controls too, and passes a point’s five values (an id and two fractions twice) as arguments', () => {
    expect(REPLICA_CONTROLS).toEqual(expect.arrayContaining(['rois', 'spot']))
    const call = new Function(`return (${CONTROL_FUNCTION})`)() as (name: string, ...args: unknown[]) => unknown
    const global = globalThis as Record<string, unknown>
    global.__cookrewReplicaControl = { spot: (...args: unknown[]) => args }
    try {
      expect(call('spot', 7, 0.1, 0.2, 0.9, 0.8)).toEqual([7, 0.1, 0.2, 0.9, 0.8])
    } finally {
      delete global.__cookrewReplicaControl
    }
  })

  it('finds the ROI nodes by what cannot be copied: a cross-origin frame, a canvas, a video, or the marker', () => {
    const script = recorderScript()
    expect(script).toContain(JSON.stringify(ROI_SELECTOR))
    expect(ROI_SELECTOR).toBe('iframe, frame, canvas, video, [data-cookrew-roi="1"]')
  })

  it('knows a secret field by the sanitizer’s own rule, so a phone’s edit of a mask is mapped onto the real value', () => {
    // Embedded as a JSON string literal (intent-script.ts · new RegExp(..., 'i')): its backslashes are escaped there.
    expect(recorderScript()).toContain(`new RegExp(${JSON.stringify(SECRET_AUTOCOMPLETE.source)}, 'i')`)
    // A secret textarea (an OTP box) is masked on the phone too, so its edits are mapped onto the real value as well.
    expect(recorderScript()).toContain('(el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) && (el.type === \'password\'')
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
  /** What the page answers to `method` from now on. */
  const answer = (method: string, value: unknown): void => {
    answers[method] = value
  }
  return { cdp, sent, fire, count, answer }
}

describe('putting the recorder into a card page', () => {
  it('adds a binding scoped to its own world, runs in every new document of that world and in the one already loaded', async () => {
    const { cdp, sent } = fakeCdp()
    await startReplicaTap(cdp, () => undefined)
    const methods = sent.map((one) => one.method)
    expect(methods).toEqual([
      // CDP's view of the DOM first: closed shadow roots are looked for before any recording begins (closed-roots.ts).
      'DOM.enable',
      'Runtime.addBinding',
      'Page.addScriptToEvaluateOnNewDocument',
      'Page.getFrameTree',
      'Page.createIsolatedWorld',
      'Runtime.evaluate'
    ])
    expect(sent[1].params).toEqual({ name: REPLICA_BINDING, executionContextName: REPLICA_WORLD })
    expect(sent[2].params).toMatchObject({ worldName: REPLICA_WORLD })
    expect(sent[4].params).toMatchObject({ frameId: 'top', worldName: REPLICA_WORLD })
    expect(sent[5].params).toMatchObject({ contextId: 41 })
  })

  it('a ready recorder begins only after CDP shows no closed shadow root; with one, or a document it cannot read, it begins sealed', async () => {
    for (const [root, sealed] of [
      [{ nodeName: '#document', children: [{ nodeName: 'DIV', shadowRoots: [{ shadowRootType: 'open', children: [] }] }] }, 0],
      [{ nodeName: '#document', children: [{ nodeName: 'DIV', shadowRoots: [{ shadowRootType: 'closed', children: [] }] }] }, 1],
      [{ nodeName: '#document', children: [{ nodeName: 'IFRAME', contentDocument: { children: [{ shadowRoots: [{ shadowRootType: 'closed' }] }] } }] }, 1],
      [undefined, 1]
    ] as const) {
      const { cdp, sent, fire, answer } = fakeCdp()
      // The guard's start: a cheap count in the recorder's world, then the one whole read (closed-root-guard.ts).
      answer('Runtime.evaluate', { result: { value: 120 } })
      answer('DOM.getDocument', root === undefined ? {} : { root })
      const heard: string[] = []
      await startReplicaTap(cdp, (payload) => void heard.push(payload))
      fire('Runtime.bindingCalled', { name: REPLICA_BINDING, payload: '{"k":"ready","doc":"1","rec":"r"}' })
      await new Promise((resolve) => setTimeout(resolve, 5))
      const nameOf = (one: { params: Record<string, unknown> }): unknown => (one.params.arguments as { value?: unknown }[] | undefined)?.[0]?.value
      const begin = sent.filter((one) => one.method === 'Runtime.callFunctionOn').find((one) => nameOf(one) === 'begin')
      expect(begin?.params.arguments, JSON.stringify(root)).toEqual([{ value: 'begin' }, { value: sealed }])
      // The ready itself is the tap's: never handed to the session.
      expect(heard).toEqual([])
    }
  })

  it('the verify gate: a check releases (0) or seals (1) on what was observed of its batch, and is never handed on', async () => {
    const { cdp, sent, fire, answer } = fakeCdp()
    const heard: string[] = []
    await startReplicaTap(cdp, (payload) => void heard.push(payload))
    const releases = (): unknown[] =>
      sent
        .filter((one) => one.method === 'Runtime.callFunctionOn')
        .map((one) => one.params.arguments)
        .filter((args) => (args as { value?: unknown }[])[0]?.value === 'release')
    // A clean batch: the removed list is empty. No whole-document read per check (the guard read it once at start).
    answer('Runtime.callFunctionOn', { result: { objectId: 'list-1' } })
    answer('Runtime.getProperties', { result: [{ name: 'length', value: { type: 'number', value: 0 } }] })
    fire('Runtime.bindingCalled', { name: REPLICA_BINDING, payload: '{"k":"verify","t":1,"frames":[]}' })
    await new Promise((resolve) => setTimeout(resolve, 5))
    expect(releases()).toEqual([[{ value: 'release' }, { value: 1 }, { value: 0 }]])
    expect(heard).toEqual([])
    expect(sent.filter((one) => one.method === 'DOM.getDocument')).toEqual([])
    // A removed element with a closed root on it: sealed, and the session told.
    answer('Runtime.getProperties', { result: [{ name: '0', value: { objectId: 'node-1', subtype: 'node' } }] })
    answer('DOM.describeNode', { node: { nodeName: 'P', shadowRoots: [{ shadowRootType: 'closed' }] } })
    fire('Runtime.bindingCalled', { name: REPLICA_BINDING, payload: '{"k":"verify","t":2,"frames":[]}' })
    await new Promise((resolve) => setTimeout(resolve, 5))
    expect(releases().at(-1)).toEqual([{ value: 'release' }, { value: 2 }, { value: 1 }])
    expect(heard).toEqual(['{"k":"over"}'])
    // A token the page no longer waits on (a late answer): released as sealed too, nothing else sent.
    fire('Runtime.bindingCalled', { name: REPLICA_BINDING, payload: '{"k":"verify","t":3,"frames":[]}' })
    await new Promise((resolve) => setTimeout(resolve, 5))
    expect(releases().at(-1)).toEqual([{ value: 'release' }, { value: 3 }, { value: 1 }])
  })

  it('a frame the page reports as same-origin in a verify seals it: no release, the session told', async () => {
    const { cdp, sent, fire } = fakeCdp()
    const heard: string[] = []
    await startReplicaTap(cdp, (payload) => void heard.push(payload))
    fire('Runtime.bindingCalled', { name: REPLICA_BINDING, payload: '{"k":"verify","t":1,"frames":[{"token":"f1","src":"http://127.0.0.1:8080/inner"}]}' })
    await new Promise((resolve) => setTimeout(resolve, 5))
    const release = sent.filter((one) => one.method === 'Runtime.callFunctionOn').map((one) => one.params.arguments).at(-1)
    expect(release).toEqual([{ value: 'release' }, { value: 1 }, { value: 1 }])
    expect(heard).toEqual(['{"k":"over"}'])
  })

  it('a closed shadow root pushed later: the session hears it at once, and the page is sealed', async () => {
    const { cdp, sent, fire, answer } = fakeCdp()
    answer('Runtime.evaluate', { result: { value: 120 } })
    answer('DOM.getDocument', { root: { nodeName: '#document' } })
    const heard: string[] = []
    await startReplicaTap(cdp, (payload) => void heard.push(payload))
    fire('Runtime.bindingCalled', { name: REPLICA_BINDING, payload: '{"k":"ready","doc":"1","rec":"r"}' })
    await new Promise((resolve) => setTimeout(resolve, 5))
    fire('DOM.shadowRootPushed', { hostId: 5, root: { shadowRootType: 'closed', children: [] } })
    await new Promise((resolve) => setTimeout(resolve, 5))
    expect(heard).toEqual(['{"k":"over"}'])
    const lastControl = (): unknown => sent.filter((one) => one.method === 'Runtime.callFunctionOn').at(-1)?.params.arguments
    expect((lastControl() as { value?: unknown }[])[0]?.value).toBe('seal')
    fire('DOM.shadowRootPushed', { hostId: 6, root: { shadowRootType: 'open', children: [] } })
    fire('DOM.childNodeInserted', { parentNodeId: 1, node: { nodeName: 'X-CARD', shadowRoots: [{ shadowRootType: 'closed' }] } })
    // Said once (closed-root-guard.ts · closed): later roots in a sealed document have nothing to add.
    expect(heard).toEqual(['{"k":"over"}'])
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

  it('captures a box of the card page as a JPEG, by the page’s own screenshot and never beyond its viewport; nothing once stopped', async () => {
    const { cdp } = fakeCdp()
    const tap = await startReplicaTap({ ...cdp, send: async (method, params) => (method === 'Page.captureScreenshot' ? { data: '/9j/AAAA' } : cdp.send(method, params)) }, () => undefined)
    const clip = { x: 20, y: 400, width: 300, height: 200, scale: 0.5 }
    expect(await tap.capture(clip)).toBe('/9j/AAAA')
    await tap.stop()
    expect(await tap.capture(clip)).toBeNull()
  })

  it('a capture asks for JPEG at the quality it is given (the tile quality by default), from the surface, inside the viewport', async () => {
    const { cdp, sent } = fakeCdp()
    const tap = await startReplicaTap(cdp, () => undefined)
    await tap.capture({ x: 1, y: 2, width: 3, height: 4, scale: 1 })
    expect(sent.at(-1)).toEqual({
      method: 'Page.captureScreenshot',
      params: { format: 'jpeg', quality: REPLICA_TILE_QUALITY, clip: { x: 1, y: 2, width: 3, height: 4, scale: 1 }, captureBeyondViewport: false, fromSurface: true }
    })
    await tap.capture({ x: 1, y: 2, width: 3, height: 4, scale: 1 }, 50)
    expect(sent.at(-1)).toMatchObject({ params: { quality: 50, clip: { x: 1, y: 2, width: 3, height: 4, scale: 1 } } })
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
