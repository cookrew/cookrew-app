// A PAYMENT <select>, ROUND 3 (re-review 2026-12-02): linear-time adds in any order, moved subtrees,
// selection signals in attributes, and no fake choice drawn on the phone.
// main/replica/replica-controls.ts + shared/replica-sanitize.ts + main/replica/replica-session.ts.
import { describe, expect, it } from 'vitest'
import { REPLICA_CONTROLS_MAX, ReplicaControls } from '../src/main/replica/replica-controls'
import { ReplicaSession } from '../src/main/replica/replica-session'
import { maskTree, REPLICA_NO_CHOICE, sanitizeRecordedEvent, type RecorderEvent, type RecorderNode } from '../src/shared/replica-sanitize'

type Attrs = Record<string, string | boolean>
const el = (tagName: string, attributes: Attrs, id: number, childNodes: RecorderNode[] = []): RecorderNode => ({ type: 2, tagName, attributes, id, childNodes })
const tx = (textContent: string, id: number): RecorderNode => ({ type: 3, textContent, id })
const snapshot = (node: RecorderNode): RecorderEvent => ({ type: 2, data: { node, initialOffset: { top: 0, left: 0 } } })
const mutation = (data: Record<string, unknown>): RecorderEvent => ({ type: 3, data: { source: 0, adds: [], removes: [], texts: [], attributes: [], ...data } })

function run(events: RecorderEvent[], controls = new ReplicaControls()): RecorderEvent[] {
  return events.map((event) => {
    controls.update(event)
    return sanitizeRecordedEvent(event, controls.lookup)
  })
}

/** body(2) > [secret select(10) > button(11) > selectedcontent(13); wrapper div(16) > option(17)], outside div(80) > span(81) > "Visa 4242"(82) */
const page = (): RecorderNode =>
  el('html', {}, 1, [
    el('body', {}, 2, [
      el('select', { autocomplete: 'section-pay cc-type', value: 'visa', 'aria-activedescendant': 'o-visa', 'data-state': 'visa', title: 'Visa', class: 'pick' }, 10, [
        el('button', { 'aria-label': 'Card: Visa', 'data-chosen': 'visa', class: 'b is-open', style: 'width:9em' }, 11, [el('selectedcontent', {}, 13)]),
        el('div', { class: 'list', 'aria-activedescendant': 'o-visa' }, 16, [
          el('option', { id: 'o-amex', value: 'amex', class: 'opt', label: 'Amex' }, 17, [tx('Amex', 18)]),
          el('option', { id: 'o-visa', value: 'visa', selected: true, 'aria-selected': 'true', class: 'opt is-selected active', 'aria-current': 'true' }, 19, [tx('Visa', 20)])
        ])
      ]),
      el('div', { id: 'staging', 'aria-selected': 'true' }, 80, [el('span', { class: 'v' }, 81, [tx('Visa 4242', 82)])]),
      el('select', { name: 'color', 'aria-activedescendant': 'c-red' }, 40, [el('option', { value: 'red', selected: true, 'aria-selected': 'true', class: 'is-selected' }, 41)])
    ])
  ])

const find = (node: RecorderNode, id: number): RecorderNode | null => {
  if (node.id === id) return node
  for (const child of node.childNodes ?? []) {
    const hit = find(child, id)
    if (hit) return hit
  }
  return null
}

describe('selection signals in a secret select’s attributes', () => {
  const tree = (): RecorderNode => (run([snapshot(page())])[0].data as { node: RecorderNode }).node

  it('the select and its frame keep what lays them out, and nothing that names the choice', () => {
    const out = tree()
    const select = find(out, 10)?.attributes ?? {}
    expect(select).toEqual({ autocomplete: 'section-pay cc-type', value: '', class: 'pick' })
    expect(find(out, 11)?.attributes).toEqual({ class: 'b is-open', style: 'width:9em' })
    expect(find(out, 16)?.attributes).toEqual({ class: 'list' })
  })

  it('an option keeps only its value and label: no selection attribute, id or class', () => {
    const out = tree()
    expect(find(out, 17)?.attributes).toEqual({ value: 'amex', label: 'Amex' })
    expect(find(out, 19)?.attributes).toEqual({ value: 'visa' })
  })

  it('an ordinary select is untouched', () => {
    const out = tree()
    expect(find(out, 40)?.attributes).toEqual({ name: 'color', 'aria-activedescendant': 'c-red' })
    expect(find(out, 41)?.attributes).toEqual({ value: 'red', selected: true, 'aria-selected': 'true', class: 'is-selected' })
  })

  it('the same signals set later by a script are dropped, on the select, its frame and its options', () => {
    const [, changed] = run([
      snapshot(page()),
      mutation({
        attributes: [
          { id: 10, attributes: { 'aria-activedescendant': 'o-amex', 'data-state': 'amex', value: 'amex' } },
          { id: 11, attributes: { 'aria-label': 'Card: Amex', class: 'b' } },
          { id: 17, attributes: { 'aria-selected': 'true', class: 'opt selected', selected: '' } }
        ]
      })
    ])
    const changes = (changed.data as { attributes: { id: number; attributes: Record<string, unknown> }[] }).attributes
    expect(changes.map((change) => change.attributes)).toEqual([{ value: '' }, { class: 'b' }, {}])
  })
})

describe('no fake choice on the phone', () => {
  it('a secret select gets one hidden, disabled, selected, empty option after its button, so nothing (not the first option) shows', () => {
    const out = (run([snapshot(page())])[0].data as { node: RecorderNode }).node
    const select = find(out, 10) as RecorderNode
    const placeholder = select.childNodes?.[1] as RecorderNode
    expect(select.childNodes?.[0]?.tagName).toBe('button')
    expect(placeholder).toMatchObject({ type: 2, tagName: 'option', attributes: { value: '', selected: true, disabled: true, hidden: true, [REPLICA_NO_CHOICE]: '1' }, childNodes: [] })
    expect(placeholder.id).toBeLessThan(0)
    const ids = JSON.stringify(out).match(/"id":-?\d+/g) ?? []
    expect(new Set(ids).size).toBe(ids.length)
    // A classic select has no button: the placeholder is first.
    expect(maskTree(el('select', { autocomplete: 'cc-exp-year' }, 5, [el('option', { value: '1' }, 6)])).childNodes?.[0]?.attributes?.[REPLICA_NO_CHOICE]).toBe('1')
    expect(JSON.stringify(find(out, 40))).not.toContain(REPLICA_NO_CHOICE)
  })

  it('a secret select added later gets its placeholder too', () => {
    const [, added] = run([snapshot(page()), mutation({ adds: [{ parentId: 2, nextId: null, node: el('select', { autocomplete: 'cc-exp-month' }, 90) }] })])
    const node = (added.data as { adds: { node: RecorderNode }[] }).adds[0]?.node
    expect(node?.childNodes?.[0]?.attributes?.[REPLICA_NO_CHOICE]).toBe('1')
  })

  it('a select that becomes secret (not payment) after the snapshot asks for a new checkpoint, once', () => {
    let checkpoints = 0
    const session = new ReplicaSession({ checkpoint: () => void (checkpoints += 1), schedule: (go) => (go(), () => undefined) })
    session.accept(JSON.stringify({ k: 'hello', title: 't', vw: 390, vh: 844, doc: 'doc-1', rec: 'rec-1', store: 'new' }))
    session.accept(JSON.stringify({ k: 'ev', e: snapshot(withoutPayment(page())) }))
    session.accept(JSON.stringify({ k: 'ev', e: mutation({ attributes: [{ id: 40, attributes: { autocomplete: 'one-time-code' } }] }) }))
    session.accept(JSON.stringify({ k: 'ev', e: mutation({ attributes: [{ id: 40, attributes: { class: 'x' } }] }) }))
    expect(checkpoints).toBe(1)
  })

  it('a select that becomes a PAYMENT field: the document is the picture for good, no checkpoint (replica-payment.test.ts)', () => {
    let checkpoints = 0
    const session = new ReplicaSession({ checkpoint: () => void (checkpoints += 1), schedule: (go) => (go(), () => undefined) })
    session.accept(JSON.stringify({ k: 'hello', title: 't', vw: 390, vh: 844, doc: 'doc-1', rec: 'rec-1', store: 'new' }))
    session.accept(JSON.stringify({ k: 'ev', e: snapshot(withoutPayment(page())) }))
    session.accept(JSON.stringify({ k: 'ev', e: mutation({ attributes: [{ id: 40, attributes: { autocomplete: 'cc-type' } }] }) }))
    expect(session.picture).toBe(true)
    expect(checkpoints).toBe(0)
  })
})

/** The same page with its payment select made a one-time-code select: secret, but not a payment field, so a session draws it. */
function withoutPayment(node: RecorderNode): RecorderNode {
  const attributes = node.attributes && typeof node.attributes.autocomplete === 'string' ? { ...node.attributes, autocomplete: node.attributes.autocomplete.replace(/cc-[a-z-]+/g, 'one-time-code') } : node.attributes
  return { ...node, ...(attributes ? { attributes } : {}), ...(node.childNodes ? { childNodes: node.childNodes.map(withoutPayment) } : {}) }
}

describe('adds in any order, moved subtrees, and the bound', () => {
  it('an existing subtree moved into a secret select is masked from then on, wherever rrweb lists its parts', () => {
    const [, moved, typed] = run([
      snapshot(page()),
      // rrweb lists a moved node and each of its descendants as adds, in no promised order.
      mutation({
        removes: [{ parentId: 2, id: 80 }],
        adds: [
          { parentId: 81, nextId: null, node: tx('Visa 4242', 82) },
          { parentId: 16, nextId: null, node: el('div', { id: 'staging', 'aria-selected': 'true' }, 80) },
          { parentId: 80, nextId: null, node: el('span', { class: 'v' }, 81) }
        ]
      }),
      mutation({ texts: [{ id: 82, value: 'Amex 0005' }], attributes: [{ id: 80, attributes: { 'aria-selected': 'false', class: 'k' } }] })
    ])
    expect(JSON.stringify(moved)).not.toContain('Visa 4242')
    expect(JSON.stringify(moved)).not.toContain('aria-selected')
    expect(JSON.stringify(typed)).not.toContain('Amex 0005')
    expect(JSON.stringify(typed)).not.toContain('aria-selected')
  })

  it('a subtree moved out of the select is ordinary again', () => {
    const [, , later] = run([
      snapshot(page()),
      mutation({ removes: [{ parentId: 16, id: 17 }], adds: [{ parentId: 2, nextId: null, node: el('option', { value: 'amex' }, 17) }, { parentId: 17, nextId: null, node: tx('Amex', 18) }] }),
      mutation({ texts: [{ id: 18, value: 'Amex plain' }] })
    ])
    expect(JSON.stringify(later)).toContain('Amex plain')
  })

  it('a node added twice in one batch, and a cycle, end in one place each and never hang', () => {
    const controls = new ReplicaControls()
    run([snapshot(page())], controls)
    const before = controls.size
    run(
      [
        mutation({
          adds: [
            { parentId: 13, nextId: null, node: el('span', {}, 95) },
            { parentId: 13, nextId: null, node: el('span', {}, 95) },
            { parentId: 97, nextId: null, node: el('i', {}, 96) },
            { parentId: 96, nextId: null, node: el('b', {}, 97) }
          ]
        })
      ],
      controls
    )
    expect(controls.size).toBe(before + 1)
    const [, texts] = run([mutation({ adds: [{ parentId: 95, nextId: null, node: tx('Visa', 98) }] }), mutation({ texts: [{ id: 98, value: 'Amex' }] })], controls)
    expect(JSON.stringify(texts)).not.toContain('Amex')
  })

  it('a batch with more adds than the index may hold is refused before any work: the gen becomes the picture', () => {
    const controls = new ReplicaControls()
    run([snapshot(page())], controls)
    const adds = Array.from({ length: REPLICA_CONTROLS_MAX + 1 }, (_, i) => ({ parentId: 2, nextId: null, node: el('i', {}, 100_000 + i) }))
    const started = performance.now()
    controls.update(mutation({ adds }))
    expect(controls.overflowed).toBe(true)
    expect(performance.now() - started).toBeLessThan(50)
  })
})

/** A chain `depth` deep under the secret select's <selectedcontent>, each link its own add, deepest first (child before parent). */
function deepChain(depth: number, from = 1_000_000): RecorderEvent {
  const adds = Array.from({ length: depth }, (_, i) => ({ parentId: i === 0 ? 13 : from + i - 1, nextId: null, node: el('span', { class: 'c' }, from + i) }))
  adds.push({ parentId: from + depth - 1, nextId: null, node: tx('CHOSEN-DEEP', from + depth) as never })
  return mutation({ adds: adds.reverse() })
}

describe('scale (realistic timing on this machine; the old rescan took 131 ms for 1235 deep)', () => {
  /**
   * The best of three: one run that a loaded machine descheduled or that a
   * GC pause landed in says nothing of the work. 1235-deep indexing took a
   * single 50 ms wall clock on a loaded macOS runner against a 40 ms budget
   * while the work is 2 ms here and unchanged (12-05); a regression is slow
   * every run, so the fastest of three still catches it.
   */
  const best = <T extends { ms: number }>(once: () => T): T => {
    const runs = [once(), once(), once()]
    return runs.reduce((a, b) => (b.ms < a.ms ? b : a))
  }

  const timed = (depth: number): { ms: number; out: RecorderEvent } => {
    const controls = new ReplicaControls()
    run([snapshot(page())], controls)
    const event = deepChain(depth)
    const started = performance.now()
    const [out] = run([event], controls)
    return { ms: performance.now() - started, out: out as RecorderEvent }
  }

  it('1235 deep, child before parent: masked, and in a few milliseconds', () => {
    timed(200)
    const { ms, out } = best(() => timed(1235))
    process.stdout.write(`replica controls: 1235-deep reversed adds indexed and masked in ${ms.toFixed(1)} ms (best of 3)\n`)
    expect(JSON.stringify(out)).not.toContain('CHOSEN-DEEP')
    expect(ms).toBeLessThan(40)
  })

  const throughSession = (depth: number): { ms: number; bytes: number; picture: boolean; sent: string } => {
    const sent: string[] = []
    const session = new ReplicaSession({ checkpoint: () => undefined, schedule: (go) => (go(), () => undefined) })
    session.subscribe((message) => sent.push(JSON.stringify(message)))
    session.accept(JSON.stringify({ k: 'hello', title: 't', vw: 390, vh: 844, doc: 'doc-1', rec: 'rec-1', store: 'new' }))
    session.accept(JSON.stringify({ k: 'ev', e: snapshot(withoutPayment(page())) }))
    const payload = JSON.stringify({ k: 'ev', e: deepChain(depth) })
    const started = performance.now()
    session.accept(payload)
    session.flush()
    return { ms: performance.now() - started, bytes: payload.length, picture: session.picture, sent: sent.join('\n') }
  }

  it('through the whole session (index, mask, tunnel, JSON): 900 deep in a few milliseconds, masked', () => {
    const { ms, bytes, picture, sent } = best(() => throughSession(900))
    process.stdout.write(`replica session: 900-deep reversed adds (${bytes} B) through the session in ${ms.toFixed(1)} ms (best of 3)\n`)
    expect(picture).toBe(false)
    expect(sent).not.toContain('CHOSEN-DEEP')
    expect(ms).toBeLessThan(80)
  })

  it('1235 deep is one change over REPLICA_MUTATION_MAX: the gen becomes the picture, quickly, sending nothing of it', () => {
    const { ms, bytes, picture, sent } = best(() => throughSession(1235))
    process.stdout.write(`replica session: 1235-deep reversed adds (${bytes} B, over the change bound) to the picture in ${ms.toFixed(1)} ms (best of 3)\n`)
    expect(picture).toBe(true)
    expect(sent).not.toContain('CHOSEN-DEEP')
    expect(ms).toBeLessThan(80)
  })

  it('grows linearly: 20 000 deep is well under a quadratic cost', () => {
    const small = timed(2500).ms
    const { ms: large, out } = timed(19_000)
    process.stdout.write(`replica controls: 2500 deep ${small.toFixed(1)} ms, 19000 deep ${large.toFixed(1)} ms\n`)
    expect(JSON.stringify(out)).not.toContain('CHOSEN-DEEP')
    // Quadratic would be ~58x; linear ~7.6x. Generous for a loaded machine.
    expect(large).toBeLessThan(Math.max(small * 25, 150))
  })
})
