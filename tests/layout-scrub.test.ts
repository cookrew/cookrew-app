// NO SECRET IN ANY LAYOUT MESSAGE (main/layout/layout-scrub.ts, layout-secrets.ts, layout-capture.ts).
// Every case runs the whole Mac pipeline (read → scrub → convert → diff → wire) on a DOMSnapshot-shaped
// answer and searches EVERY byte that would go to the phone for a typed sentinel.
import { describe, expect, it } from 'vitest'
import { LayoutDocument, type CaptureOutcome } from '../src/main/layout/layout-capture'
import { LayoutImages } from '../src/main/layout/layout-images'
import { scrubValue } from '../src/main/layout/layout-secrets'
import { fakeSnapshot, input, page, text, type FakeNode } from './support/layout-snapshot-fixture'

const SENTINEL = 'Zq9-SENTINEL-pw-41'
const VIEW = { width: 390, height: 844, scale: 3 }

const images = (): LayoutImages => new LayoutImages({ fetcher: () => null, onReady: () => undefined })
const wire = (outcome: CaptureOutcome): string => (outcome.kind === 'messages' ? outcome.messages.map((m) => JSON.stringify(m)).join('\n') : '')
const take = (doc: LayoutDocument, ...roots: FakeNode[]): CaptureOutcome => doc.take(fakeSnapshot(roots), 0, VIEW)
const fresh = (): LayoutDocument => new LayoutDocument(1, images(), false)

describe('secret fields', () => {
  it('a password draws bullets of its length and its value is in no message', () => {
    const doc = fresh()
    const out = take(doc, page(input({ type: 'password', name: 'pw' }, SENTINEL)))
    expect(out.kind).toBe('messages')
    expect(wire(out)).not.toContain(SENTINEL)
    expect(wire(out)).toContain('•'.repeat(SENTINEL.length))
  })

  it('a one-time code and a secret token anywhere in the autocomplete list are masked', () => {
    for (const autocomplete of ['one-time-code', 'section-a shipping one-time-code', 'username current-password', 'billing new-password webauthn']) {
      const out = take(fresh(), page(input({ type: 'text', autocomplete }, SENTINEL)))
      expect(wire(out), autocomplete).not.toContain(SENTINEL)
    }
  })

  it('a hidden input is never drawn and its value is nowhere, not even its length', () => {
    const out = take(fresh(), page(input({ type: 'hidden', name: 'csrf' }, SENTINEL), text('visible words')))
    expect(wire(out)).not.toContain(SENTINEL)
    expect(wire(out)).not.toContain('•'.repeat(SENTINEL.length))
  })

  it('a value attribute holding the secret is masked as well as the live value', () => {
    const out = take(fresh(), page(input({ type: 'password', value: SENTINEL }, SENTINEL)))
    expect(wire(out)).not.toContain(SENTINEL)
  })

  it('show password: a field once a password stays masked after it becomes text (sticky per node)', () => {
    const doc = fresh()
    const field = (type: string, value: string): FakeNode => page(input({ type, id: 'pw' }, value))
    expect(wire(take(doc, field('password', SENTINEL)))).not.toContain(SENTINEL)
    const after = take(doc, field('text', `${SENTINEL}X`))
    expect(wire(after)).not.toContain(SENTINEL)
  })

  it('a field the watcher reports as turned (never captured as a password) is masked', () => {
    const doc = fresh()
    take(doc, page(text('start')))
    // The node id the fixture gives the input in the next capture: HTML 1, BODY 2, INPUT 3.
    doc.book.stick([3])
    const out = take(doc, page(input({ type: 'text' }, SENTINEL)))
    expect(wire(out)).not.toContain(SENTINEL)
  })

  it('a re-rendered field with the same name, or holding a known secret value, stays masked', () => {
    const doc = fresh()
    take(doc, page(input({ type: 'password', name: 'pin' }, SENTINEL)))
    expect(wire(take(doc, page(text('x'), input({ type: 'text', name: 'pin' }, 'ABCD-other'))))).not.toContain('ABCD-other')
    expect(wire(take(doc, page(text('y'), text('z', 40), input({ type: 'text' }, SENTINEL))))).not.toContain(SENTINEL)
  })

  it('a secret inside a closed shadow root (as DOMSnapshot reports it) is masked', () => {
    const host: FakeNode = { tag: 'DIV', box: [0, 0, 390, 100], children: [{ shadow: 'closed', children: [input({ type: 'password' }, SENTINEL)] }] }
    const out = take(fresh(), page(host))
    expect(wire(out)).not.toContain(SENTINEL)
  })

  it('a password in a same-origin frame document feeds the echo search of the top document', () => {
    const frame: FakeNode = { tag: 'IFRAME', box: [0, 0, 300, 150], contentDocument: 1 }
    const child = page(input({ type: 'password' }, SENTINEL))
    const out = fakeSnapshot([page(frame, text(`echo ${SENTINEL}`, 300)), child])
    const outcome = fresh().take(out, 0, VIEW)
    expect(wire(outcome)).not.toContain(SENTINEL)
    expect(wire(outcome)).not.toContain(SENTINEL.slice(0, 4))
    // The frame is an ROI, never its document's text.
    expect(wire(outcome)).toContain('[9,0,0,300,150,\\"iframe\\"]')
  })
})

describe('fields masked only by CSS (-webkit-text-security)', () => {
  const pin: FakeNode = { tag: 'INPUT', attrs: { type: 'tel', name: 'pin' }, value: SENTINEL, box: [8, 100, 200, 30], style: { '-webkit-text-security': 'disc' } }
  const area: FakeNode = { tag: 'TEXTAREA', attrs: { name: 'note' }, textValue: SENTINEL, box: [8, 200, 300, 60], style: { '-webkit-text-security': 'circle' } }

  it('a CSS-masked PIN field and textarea send bullets, never their value', () => {
    const out = take(fresh(), page(pin, area))
    expect(wire(out)).not.toContain(SENTINEL)
    expect(wire(out)).toContain('•'.repeat(SENTINEL.length))
  })

  it('its value is fed to the echo search (a script echoing it is blanked too)', () => {
    const out = take(fresh(), page(pin, text('pin is ' + SENTINEL, 400)))
    const said = wire(out)
    expect(said).not.toContain(SENTINEL)
    expect(said).not.toContain(SENTINEL.slice(0, 5))
  })

  it('stays masked after the CSS mask is removed (sticky by node)', () => {
    const doc = fresh()
    take(doc, page(pin))
    const revealed: FakeNode = { ...pin, style: { '-webkit-text-security': 'none' } }
    const out = take(doc, page(revealed))
    expect(wire(out)).not.toContain(SENTINEL)
  })

  it('a plain text field is drawn as it is', () => {
    const plain: FakeNode = { ...pin, attrs: { type: 'text' }, style: { '-webkit-text-security': 'none' } }
    expect(wire(take(fresh(), page(plain)))).toContain(SENTINEL)
  })
})

describe('fields masked only by CSS (-webkit-text-security)', () => {
  const pin: FakeNode = { tag: 'INPUT', attrs: { type: 'tel', name: 'pin' }, value: SENTINEL, box: [8, 100, 200, 30], style: { '-webkit-text-security': 'disc' } }
  const area: FakeNode = { tag: 'TEXTAREA', attrs: { name: 'note' }, textValue: SENTINEL, box: [8, 200, 300, 60], style: { '-webkit-text-security': 'circle' } }

  it('a CSS-masked PIN field and textarea send bullets, never their value', () => {
    const out = take(fresh(), page(pin, area))
    expect(wire(out)).not.toContain(SENTINEL)
    expect(wire(out)).toContain('•'.repeat(SENTINEL.length))
  })

  it('its value is fed to the echo search (a script echoing it is blanked too)', () => {
    const out = take(fresh(), page(pin, text('pin is ' + SENTINEL, 400)))
    const said = wire(out)
    expect(said).not.toContain(SENTINEL)
    expect(said).not.toContain(SENTINEL.slice(0, 5))
  })

  it('stays masked after the CSS mask is removed (sticky by node)', () => {
    const doc = fresh()
    take(doc, page(pin))
    const revealed: FakeNode = { ...pin, style: { '-webkit-text-security': 'none' } }
    const out = take(doc, page(revealed))
    expect(wire(out)).not.toContain(SENTINEL)
  })

  it('a plain text field is drawn as it is', () => {
    const plain: FakeNode = { ...pin, attrs: { type: 'text' }, style: { '-webkit-text-security': 'none' } }
    expect(wire(take(fresh(), page(plain)))).toContain(SENTINEL)
  })
})

describe('echoes', () => {
  it('a visible secret echoed in the page text is blanked, and so is any 4+ character prefix of it', () => {
    const doc = fresh()
    const out = take(doc, page(input({ type: 'password' }, SENTINEL), text(`you typed ${SENTINEL} and ${SENTINEL.slice(0, 6)}…`, 200)))
    const said = wire(out)
    expect(said).not.toContain(SENTINEL)
    expect(said).not.toContain(SENTINEL.slice(0, 6))
    expect(said).toContain('you typed')
  })

  it('scrubValue keeps short values to their own field (under 4 characters is not searched)', () => {
    expect(scrubValue('abc abcdef', 'abc')).toBe('abc abcdef')
    expect(scrubValue('xx abcdzz', 'abcdef')).toBe('xx ••••zz')
  })

  it('a hidden field value is not an echo: the page own words are kept', () => {
    const out = take(fresh(), page(input({ type: 'hidden' }, 'false'), text('it is false that'), text('true words', 40)))
    expect(wire(out)).toContain('it is false that')
  })
})

describe('a shaped echo of a secret (final scrub, main/layout/layout-echo.ts)', () => {
  const pw = (): FakeNode => input({ type: 'password' }, SENTINEL)

  it('is blanked through text-transform uppercase (the drawn string is upper case)', () => {
    const out = take(fresh(), page(pw(), text('echo ' + SENTINEL.toUpperCase(), 300)))
    const said = wire(out)
    expect(said).not.toContain(SENTINEL.toUpperCase())
    expect(said).not.toContain(SENTINEL)
  })

  it('is blanked when spaces are put between its characters', () => {
    const spaced = SENTINEL.split('').join(' ')
    const out = take(fresh(), page(pw(), text('echo ' + spaced, 300)))
    expect(wire(out)).not.toContain('Z q 9')
    expect(wire(out)).not.toContain(SENTINEL)
  })

  it('any 4+ character run of it is blanked, not only its start', () => {
    const middle = SENTINEL.slice(4, 12)
    const out = take(fresh(), page(pw(), text('echo ' + middle, 300)))
    expect(wire(out)).not.toContain(middle)
  })

  it('is blanked when split across spans of one line (joined before matching)', () => {
    const left: FakeNode = { text: SENTINEL.slice(0, 8), box: [8, 300, 80, 20] }
    const right: FakeNode = { text: SENTINEL.slice(8), box: [88, 300, 120, 20] }
    const out = take(fresh(), page(pw(), left, right))
    expect(wire(out)).not.toContain(SENTINEL)
    expect(wire(out)).not.toContain(SENTINEL.slice(0, 8))
  })

  it('is blanked inside an inline svg text node', () => {
    const svg: FakeNode = { tag: 'svg', box: [0, 400, 200, 40], children: [{ tag: 'text', box: [0, 400, 200, 40], children: [text('echo ' + SENTINEL.toUpperCase(), 400)] }] }
    const out = take(fresh(), page(pw(), svg))
    expect(wire(out)).not.toContain(SENTINEL.toUpperCase())
  })

  it('ordinary words on the same line are kept', () => {
    const out = take(fresh(), page(pw(), text('order 123 shipped', 300)))
    expect(wire(out)).toContain('order 123 shipped')
  })
})

describe('payment fields seal the document (the picture)', () => {
  const sealed = (root: FakeNode): void => {
    const out = take(fresh(), root)
    expect(out).toEqual({ kind: 'sealed', reason: 'payment' })
  }
  it('by a cc-* autocomplete token', () => sealed(page(input({ autocomplete: 'billing cc-number' }, '4242'))))
  it('by its name, id or placeholder', () => {
    sealed(page(input({ name: 'cardnumber' }, '')))
    sealed(page(input({ id: 'cvc' }, '')))
    sealed(page(input({ placeholder: 'Card number' }, '')))
  })
  it('by a <label for> alone (label-only card)', () => {
    sealed(page({ tag: 'LABEL', attrs: { for: 'f1' }, box: [0, 0, 100, 20], children: [text('Security code')] }, input({ id: 'f1' }, '')))
  })
  it('by a wrapping label, aria-labelledby or title', () => {
    sealed(page({ tag: 'LABEL', box: [0, 0, 300, 40], children: [text('Card number'), input({}, '')] }))
    sealed(page({ tag: 'SPAN', attrs: { id: 'l' }, box: [0, 0, 100, 20], children: [text('CVV')] }, input({ 'aria-labelledby': 'l' }, '')))
    sealed(page(input({ title: 'Expiry date of the credit card' }, '')))
  })
  it('stays sealed for the document once seen, whatever comes next', () => {
    const doc = fresh()
    take(doc, page(input({ autocomplete: 'cc-csc' }, '123')))
    expect(take(doc, page(text('harmless')))).toEqual({ kind: 'sealed', reason: 'payment' })
  })
})

describe('the scrub itself is bounded (review 2026-12-05)', () => {
  it('one string past 1 MB seals the document', () => {
    const huge = 'x'.repeat(1024 * 1024 + 1)
    const out = take(fresh(), page(input({ type: 'password' }, SENTINEL), text(huge, 300)))
    expect(out).toEqual({ kind: 'sealed', reason: 'overflow' })
  })

  it('large strings a node never draws (a script, critical CSS, a JSON block) do not seal a page', () => {
    // 900 KB of script text, 300 KB of style text and a 200 KB JSON block: all under the per-string cap, and the
    // table stays under 2 MB, so the list is drawn.
    const script = 'export const data = ' + 'scriptPayload'.repeat(70_000)
    const style = 'body{' + 'margin:0;'.repeat(40_000) + '}'
    const json = '{"a":"' + 'j'.repeat(200_000) + '"}'
    const pageNodes = [
      { tag: 'SCRIPT', box: [0, 0, 0, 0], children: [{ text: script, box: [0, 0, 0, 0] }] },
      { tag: 'STYLE', box: [0, 0, 0, 0], children: [{ text: style, box: [0, 0, 0, 0] }] },
      { tag: 'SCRIPT', attrs: { type: 'application/json' }, box: [0, 0, 0, 0], children: [{ text: json, box: [0, 0, 0, 0] }] }
    ] as FakeNode[]
    const out = take(fresh(), page(input({ type: 'password' }, SENTINEL), ...pageNodes, text('visible words', 500)))
    expect(out.kind).toBe('messages')
    expect(wire(out)).toContain('visible words')
  })

  it('a string table past the 2 MB budget seals it, with no partial scrub', () => {
    // 40 distinct blocks of 60 KB: 2.4 MB, past the 2 MB one scrub may walk.
    const many = Array.from({ length: 40 }, (_, i) => text(`${'y'.repeat(59_990)}${String(i).padStart(10, '0')}`, i * 20))
    expect(take(fresh(), page(input({ type: 'password' }, SENTINEL), ...many))).toEqual({ kind: 'sealed', reason: 'overflow' })
  })

  it('a table just under the budget is scrubbed as before', () => {
    const many = Array.from({ length: 30 }, (_, i) => text(`${'z'.repeat(59_990)}${String(i).padStart(10, '0')}`, i * 20))
    const out = take(fresh(), page(input({ type: 'password' }, SENTINEL), ...many))
    expect(out.kind).toBe('messages')
  })
})

describe('bounds fail closed', () => {
  it('more visible secret fields than the book keeps apart seals the document', () => {
    const fields = Array.from({ length: 40 }, (_, i) => input({ type: 'password', name: `p${i}` }, `secret-value-${i}`, i * 40))
    expect(take(fresh(), page(...fields))).toEqual({ kind: 'sealed', reason: 'overflow' })
  })

  it('a snapshot that is not one is not converted', () => {
    expect(fresh().take({ documents: 'no' }, 0, VIEW)).toEqual({ kind: 'sealed', reason: 'overflow' })
  })
})
