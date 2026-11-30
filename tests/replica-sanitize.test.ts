// SECRETS DO NOT TRAVEL IN A PAGE REPLICA (shared/replica-sanitize.ts).
import { describe, expect, it } from 'vitest'
import { isSecretControl, maskTree, sanitizeRecordedEvent, type RecorderNode } from '../src/shared/replica-sanitize'

const input = (attributes: Record<string, string>, id?: number): RecorderNode => ({
  tagName: 'input',
  attributes,
  ...(id === undefined ? {} : { id })
})

describe('which controls are secret', () => {
  it('a password, a hidden input, a one-time code and a card number are', () => {
    expect(isSecretControl(input({ type: 'password' }))).toBe(true)
    expect(isSecretControl(input({ type: 'hidden' }))).toBe(true)
    expect(isSecretControl(input({ autocomplete: 'one-time-code' }))).toBe(true)
    expect(isSecretControl(input({ autocomplete: 'cc-number' }))).toBe(true)
    expect(isSecretControl({ tagName: 'textarea', attributes: { autocomplete: 'one-time-code' } })).toBe(true)
  })

  it('a plain text box, a checkbox and an element that is not a control are not', () => {
    expect(isSecretControl(input({ type: 'text' }))).toBe(false)
    expect(isSecretControl(input({ type: 'checkbox' }))).toBe(false)
    expect(isSecretControl({ tagName: 'div', attributes: { type: 'password' } })).toBe(false)
  })
})

describe('a full snapshot', () => {
  it('keeps a text box as it is, masks a password to its length, and empties a hidden input', () => {
    const node: RecorderNode = {
      tagName: 'form',
      attributes: {},
      childNodes: [input({ type: 'text', value: 'mira' }), input({ type: 'password', value: 'hunter22' }), input({ type: 'hidden', value: 'csrf-9f2' })]
    }
    const out = maskTree(node)
    const values = (out.childNodes ?? []).map((child) => child.attributes?.value)
    expect(values).toEqual(['mira', '••••••••', ''])
    expect(JSON.stringify(out)).not.toContain('hunter22')
    expect(JSON.stringify(out)).not.toContain('csrf-9f2')
  })

  it('leaves everything else alone, and does not mutate what it was given', () => {
    const node: RecorderNode = { tagName: 'p', attributes: { class: 'lead' }, childNodes: [{ tagName: 'b', attributes: {} }] }
    const before = JSON.stringify(node)
    expect(maskTree(node)).not.toBe(node)
    expect(JSON.stringify(node)).toBe(before)
  })
})

describe('a recorded change', () => {
  const controls = (id: number): RecorderNode | null => (id === 9 ? input({ type: 'password' }, 9) : id === 10 ? input({ type: 'hidden' }, 10) : null)

  it('replaces the value typed into a password field with its mask, and a hidden field with nothing', () => {
    const typed = sanitizeRecordedEvent({ type: 3, data: { source: 5, id: 9, text: 'secret!' } }, controls)
    expect(JSON.parse(String((typed.data as { text: string }).text))).toEqual({ masked: true, length: 7 })
    const hidden = sanitizeRecordedEvent({ type: 3, data: { source: 5, id: 10, text: 'token' } }, controls)
    expect(JSON.parse(String((hidden.data as { text: string }).text))).toEqual({ masked: true, length: null })
  })

  it('passes an ordinary field, a scroll, and a node it does not know straight through', () => {
    const plain = { type: 3, data: { source: 5, id: 11, text: 'mira' } }
    expect(sanitizeRecordedEvent(plain, controls)).toBe(plain)
    const scroll = { type: 3, data: { source: 3, id: 1, x: 0, y: 400 } }
    expect(sanitizeRecordedEvent(scroll, controls)).toBe(scroll)
  })

  it('masks a control added after the snapshot', () => {
    const added = sanitizeRecordedEvent({ type: 3, data: { source: 0, adds: [{ node: input({ type: 'password', value: 'abc' }) }] } }, controls)
    expect(JSON.stringify(added)).not.toContain('"abc"')
  })

  it('masks a value a script writes into a secret control as an attribute, and leaves other attributes alone', () => {
    const event = {
      type: 3,
      data: {
        source: 0,
        adds: [],
        removes: [],
        texts: [],
        attributes: [
          { id: 9, attributes: { value: 'hunter22', class: 'filled' } },
          { id: 10, attributes: { value: 'csrf-9f2' } },
          { id: 11, attributes: { value: 'mira' } }
        ]
      }
    }
    const out = sanitizeRecordedEvent(event, controls)
    const changes = (out.data as { attributes: { id: number; attributes: Record<string, unknown> }[] }).attributes
    expect(changes[0].attributes).toEqual({ value: '••••••••', class: 'filled' })
    expect(changes[1].attributes).toEqual({ value: '' })
    expect(changes[2].attributes).toEqual({ value: 'mira' })
    expect(JSON.stringify(out)).not.toContain('hunter22')
    expect(JSON.stringify(out)).not.toContain('csrf-9f2')
  })
})
