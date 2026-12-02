// A PAYMENT <select> SAYS NOTHING ABOUT WHAT IS CHOSEN, WHATEVER ITS STRUCTURE (audit 2026-12-02, round 2).
// A customizable select mirrors the chosen option into <selectedcontent>, wraps options in any element, and
// changes by text and child mutations. shared/replica-sanitize.ts + main/replica/replica-controls.ts.
import { describe, expect, it } from 'vitest'
import { ReplicaControls } from '../src/main/replica/replica-controls'
import { ReplicaSession } from '../src/main/replica/replica-session'
import { maskTree, sanitizeRecordedEvent, type RecorderEvent, type RecorderNode } from '../src/shared/replica-sanitize'
import { realChoices } from './support/replica-no-choice'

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

/** A customizable payment select: the chosen option ("07 Jul") mirrored into <selectedcontent>, options under wrappers. */
const paySelect = (autocomplete = 'section-pay billing cc-exp-month'): RecorderNode =>
  el('select', { autocomplete, value: '07' }, 10, [
    el('button', {}, 11, [tx('Expiry: ', 12), el('selectedcontent', {}, 13, [el('span', { class: 'm', 'data-v': '07', title: 'July' }, 14, [tx('07 Jul', 15)])])]),
    el('div', { class: 'grid' }, 16, [
      el('option', { value: '01' }, 17, [el('span', { class: 'm' }, 18, [tx('01 Jan', 19)])]),
      el('option', { value: '07', selected: true }, 20, [el('span', { class: 'm' }, 21, [tx('07 Jul', 22)])])
    ]),
    el('optgroup', { label: 'late' }, 23, [el('div', {}, 24, [el('option', { value: '12', selected: true }, 25, [tx('12 Dec', 26)])])])
  ])

const page = (select: RecorderNode): RecorderNode => el('html', {}, 1, [el('body', {}, 2, [select, el('select', { name: 'country', value: 'NL' }, 40, [el('button', {}, 41, [el('selectedcontent', {}, 42, [tx('Netherlands', 43)])]), el('option', { value: 'NL', selected: true }, 44, [tx('Netherlands', 45)])])])])

const find = (node: RecorderNode, id: number): RecorderNode | null => {
  if (node.id === id) return node
  for (const child of node.childNodes ?? []) {
    const hit = find(child, id)
    if (hit) return hit
  }
  return null
}
const textsUnder = (node: RecorderNode | null): string[] =>
  node === null ? [] : [...(typeof node.textContent === 'string' ? [node.textContent] : []), ...(node.childNodes ?? []).flatMap((child) => textsUnder(child))]

describe('a secret select in a snapshot', () => {
  const out = (): RecorderNode => (run([snapshot(page(paySelect()))])[0].data as { node: RecorderNode }).node

  it('its <selectedcontent> shows nothing: no text, and its copies keep no attribute at all', () => {
    const tree = out()
    expect(textsUnder(find(tree, 13)).join('')).toBe('')
    expect(find(tree, 14)?.attributes).toEqual({})
  })

  it('no option says it is selected, under any wrapper; the select’s value is empty', () => {
    const select = find(out(), 10) as RecorderNode
    expect(realChoices(JSON.stringify(select))).toBe(0)
    expect(select.attributes?.value).toBe('')
  })

  it('the list of choices stays (the options’ own text), the frame’s other text does not', () => {
    const tree = out()
    expect(textsUnder(find(tree, 16))).toEqual(['01 Jan', '07 Jul'])
    expect(textsUnder(find(tree, 23))).toEqual(['12 Dec'])
    expect(find(tree, 12)?.textContent).toBe('')
  })

  it('an ordinary select keeps its choice and its <selectedcontent>', () => {
    const tree = out()
    expect(textsUnder(find(tree, 42))).toEqual(['Netherlands'])
    expect(find(tree, 44)?.attributes?.selected).toBe(true)
  })

  it('maskTree alone (no index) gives the same answer', () => {
    const tree = maskTree(paySelect('shipping cc-type'))
    expect(textsUnder(find(tree, 13)).join('')).toBe('')
    expect(realChoices(JSON.stringify(tree))).toBe(0)
  })
})

describe('a secret select as it changes', () => {
  it('a new choice mirrored into <selectedcontent> by child mutations is blank', () => {
    const [, changed] = run([
      snapshot(page(paySelect())),
      mutation({
        removes: [{ parentId: 13, id: 14 }],
        // rrweb may list a child before the parent added in the same batch.
        adds: [
          { parentId: 50, nextId: null, node: tx('12 Dec', 51) },
          { parentId: 13, nextId: null, node: el('span', { class: 'm', 'data-v': '12' }, 50) }
        ]
      })
    ])
    const adds = (changed.data as { adds: { node: RecorderNode }[] }).adds
    expect(adds[0]?.node.textContent).toBe('')
    expect(adds[1]?.node.attributes).toEqual({})
    expect(JSON.stringify(changed)).not.toContain('12 Dec')
    expect(JSON.stringify(changed)).not.toContain('"12"')
  })

  it('a text change inside <selectedcontent> or the frame is blank; inside an option it stays', () => {
    const [, changed] = run([
      snapshot(page(paySelect())),
      mutation({
        texts: [
          { id: 15, value: '12 Dec' },
          { id: 12, value: 'Chosen: 12' },
          { id: 19, value: '01 January' }
        ]
      })
    ])
    expect((changed.data as { texts: { id: number; value: string }[] }).texts).toEqual([
      { id: 15, value: '' },
      { id: 12, value: '' },
      { id: 19, value: '01 January' }
    ])
  })

  it('selected set on an option under a wrapper, or added with a new wrapper, is dropped', () => {
    const [, attr, added] = run([
      snapshot(page(paySelect())),
      mutation({ attributes: [{ id: 17, attributes: { selected: '' } }, { id: 14, attributes: { 'data-v': '01', class: 'n' } }] }),
      mutation({
        adds: [
          { parentId: 60, nextId: null, node: el('option', { value: '09', selected: true }, 61, [tx('09 Sep', 62)]) },
          { parentId: 16, nextId: null, node: el('section', {}, 60) }
        ]
      })
    ])
    const changes = (attr.data as { attributes: { id: number; attributes: Record<string, unknown> }[] }).attributes
    expect(changes[0]?.attributes).toEqual({})
    expect(changes[1]?.attributes).toEqual({})
    expect(JSON.stringify(added)).not.toContain('"selected"')
    // A new choice in the list is still a choice to show.
    expect(JSON.stringify(added)).toContain('09 Sep')
  })

  it('a select that becomes a payment field later hides its later choices', () => {
    const [, , changed] = run([
      snapshot(page(paySelect('off'))),
      mutation({ attributes: [{ id: 10, attributes: { autocomplete: 'cc-exp-month' } }] }),
      mutation({ texts: [{ id: 15, value: '12 Dec' }], attributes: [{ id: 25, attributes: { selected: '' } }] })
    ])
    expect(JSON.stringify(changed)).not.toContain('12 Dec')
    expect(JSON.stringify(changed)).not.toContain('"selected"')
  })

  it('what is removed is forgotten, subtree and all: a select that churns its choice does not fill the index', () => {
    const controls = new ReplicaControls()
    run([snapshot(page(paySelect()))], controls)
    const before = controls.size
    for (let n = 0; n < 50; n += 1) {
      run(
        [
          mutation({
            removes: [{ parentId: 13, id: n === 0 ? 14 : 1000 + n - 1 }],
            adds: [{ parentId: 13, nextId: null, node: el('span', { class: 'm' }, 1000 + n, [tx(`choice ${n}`, 2000 + n)]) }]
          })
        ],
        controls
      )
    }
    expect(controls.size).toBeLessThanOrEqual(before)
  })
})

describe('through a session, as the phone gets it', () => {
  it('neither the chosen month nor a selected flag leaves, in the snapshot or after', () => {
    const sent: string[] = []
    const session = new ReplicaSession({ checkpoint: () => undefined, schedule: (go) => (go(), () => undefined) })
    session.subscribe((message) => sent.push(JSON.stringify(message)))
    session.accept(JSON.stringify({ k: 'hello', title: 't', vw: 390, vh: 844, doc: 'doc-1', rec: 'rec-1', store: 'new' }))
    const select = el('select', { autocomplete: 'section-pay cc-exp-year', value: '2031' }, 10, [
      el('button', {}, 11, [el('selectedcontent', {}, 13, [tx('Year 2031', 15)])]),
      el('div', {}, 16, [el('option', { value: '2031', selected: true }, 20, [tx('2031', 22)])])
    ])
    session.accept(JSON.stringify({ k: 'ev', e: snapshot(page(select)) }))
    session.accept(JSON.stringify({ k: 'ev', e: mutation({ texts: [{ id: 15, value: 'Year 2032' }], adds: [{ parentId: 13, nextId: null, node: tx('Year 2033', 70) }] }) }))
    session.flush()
    const all = sent.join('\n')
    for (const secret of ['Year 2031', 'Year 2032', 'Year 2033']) expect(all, secret).not.toContain(secret)
    // A payment select (cc-exp-year) makes the document picture-only (replica-payment.test.ts): nothing of it is sent.
    expect(session.picture).toBe(true)
    expect(sent.some((text) => text.includes('"t":"rsnap"'))).toBe(false)
  })

  it('a secret select that is not a payment field (a one-time code) is drawn: no choice and no selected flag of it leave', () => {
    const sent: string[] = []
    const session = new ReplicaSession({ checkpoint: () => undefined, schedule: (go) => (go(), () => undefined) })
    session.subscribe((message) => sent.push(JSON.stringify(message)))
    session.accept(JSON.stringify({ k: 'hello', title: 't', vw: 390, vh: 844, doc: 'doc-1', rec: 'rec-1', store: 'new' }))
    const select = el('select', { autocomplete: 'section-2fa one-time-code', value: '2031' }, 10, [
      el('button', {}, 11, [el('selectedcontent', {}, 13, [tx('Code 2031', 15)])]),
      el('div', {}, 16, [el('option', { value: '2031', selected: true }, 20, [tx('2031', 22)])])
    ])
    session.accept(JSON.stringify({ k: 'ev', e: snapshot(page(select)) }))
    session.accept(JSON.stringify({ k: 'ev', e: mutation({ texts: [{ id: 15, value: 'Code 2032' }], adds: [{ parentId: 13, nextId: null, node: tx('Code 2033', 70) }] }) }))
    session.flush()
    const all = sent.join('\n')
    expect(session.picture).toBe(false)
    for (const secret of ['Code 2031', 'Code 2032', 'Code 2033']) expect(all, secret).not.toContain(secret)
    // The secret select's options carry no flag (the country select keeps its own); JSON inside JSON may escape the key.
    expect(realChoices(all)).toBe(1)
  })
})
