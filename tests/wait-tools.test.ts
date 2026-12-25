// THE QUESTION BOXES OF OPENCODE, DEVIN, AGY AND CODEX (owner, 2026-12-25), as
// their panes drew them that day. The keys were measured on the same panes.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { answerKeys, menuAsksOnScreen, menuHeldOnScreen, waitChoiceOfScreen, type WaitChoice } from '../src/shared/wait-choice'

const UP = '\x1b[A'
const DOWN = '\x1b[B'
const RIGHT = '\x1b[C'
const CLEAR = '\x05\x15'
const screen = (name: string): string => readFileSync(join(__dirname, 'fixtures', 'wait-tools', `${name}.txt`), 'utf8')
const read = (name: string): WaitChoice => {
  const choice = waitChoiceOfScreen(screen(name))
  if (!choice) throw new Error(`${name}: no choice`)
  return choice
}
const labels = (c: WaitChoice): string[] => c.options.map((o) => o.label)
const roles = (c: WaitChoice): string[] => c.options.map((o) => o.role ?? 'pick')
const row = (c: WaitChoice, index: number): string[] | null => answerKeys(c, { kind: 'row', index })
const words = (c: WaitChoice): string[] | null => answerKeys(c, { kind: 'words', text: 'Teal' })

describe.each(['opencode', 'devin', 'agy', 'codex'])('%s', (tool) => {
  it('one question: whole, its rows in order, one of them for words', () => {
    const choice = read(`${tool}-one`)
    expect(choice).toMatchObject({ question: 'Which color do you want?', tool })
    expect(labels(choice)[0]).toMatch(/^Red/)
    expect(labels(choice)[1]).toMatch(/^Blue/)
    expect(roles(choice).filter((role) => role === 'type')).toHaveLength(1)
    expect(menuHeldOnScreen(screen(`${tool}-one`))).toBe(true)
    expect(menuAsksOnScreen(screen(`${tool}-one`))).toBe(true)
    expect(row(choice, 1)).toEqual(['2'])
  })
  it('over an input box it is history', () => {
    const under = `${screen(`${tool}-one`)}\n${'─'.repeat(60)}\n❯ \n${'─'.repeat(60)}\n`
    expect(waitChoiceOfScreen(under)?.tool).toBeUndefined()
    expect(menuHeldOnScreen(under)).toBe(false)
  })
})

it.each(['opencode', 'devin', 'agy'])('%s on a 43-column pane reads the same', (tool) => {
  expect(read(`${tool}-narrow`)).toEqual(read(`${tool}-one`))
})

describe('a multi-select', () => {
  it.each(['opencode', 'devin', 'agy'])('%s: ticks, the words row, a Submit of our own', (tool) => {
    const choice = read(`${tool}-multi`)
    expect(choice.question).toBe('Which parts should be included?')
    expect(roles(choice)).toEqual(['toggle', 'toggle', 'type', 'submit'])
    expect(choice.options.slice(0, 2).map((o) => o.checked)).toEqual([true, false])
    expect(row(choice, 1)).toEqual(['2'])
  })
  it('Submit is the next tab in OpenCode, Enter in the others', () => {
    expect(row(read('opencode-multi'), 3)).toEqual([RIGHT])
    expect(row(read('devin-multi'), 3)).toEqual(['\r'])
    expect(row(read('agy-multi'), 3)).toEqual(['\r'])
    // Enter on agy's closed words row opens it.
    expect(row(read('agy-closed'), 3)).toEqual([UP, '\r'])
  })
  it('with the words row open, a digit leaves it first and Submit sends the words', () => {
    expect(row(read('opencode-multi-typed'), 1)).toEqual(['\x1b', '2'])
    expect(row(read('opencode-multi-typed'), 3)).toEqual(['\r', RIGHT])
    expect(row(read('devin-multi-typed'), 1)).toEqual([UP, '2'])
    expect(row(read('devin-multi-typed'), 3)).toEqual(['\r'])
    expect(labels(read('agy-multi-typed'))[2]).toBe('Extra')
  })
  it('words do not send the ticks with them', () => {
    expect(words(read('opencode-multi'))).toEqual(['3', CLEAR, 'Teal', '\r'])
    expect(words(read('devin-multi'))).toEqual(['3', CLEAR, 'Teal'])
    expect(words(read('agy-multi'))).toEqual(['3', CLEAR, 'Teal'])
  })
})

describe('words for one question', () => {
  it('go in the row that takes them, by its digit or by the arrows', () => {
    expect(words(read('opencode-one'))).toEqual(['3', CLEAR, 'Teal', '\r'])
    expect(words(read('agy-one'))).toEqual(['3', CLEAR, 'Teal', '\r'])
    expect(words(read('devin-one'))).toEqual([`${DOWN}${DOWN}`, CLEAR, 'Teal', '\r'])
  })
  it('are the notes of "None of the above" in Codex', () => {
    expect(words(read('codex-one'))).toEqual([`${DOWN}${DOWN}`, '\t', 'Teal', '\r'])
    expect(words(read('codex-typed'))).toEqual(['\x1b', '\t', 'Teal', '\r'])
  })
  it('what the row holds is its label', () => {
    for (const tool of ['opencode', 'devin', 'agy']) expect(read(`${tool}-typed`)).toMatchObject({ typing: true, cursor: 2, options: [{}, {}, { label: 'Teal', role: 'type' }] })
    // Devin drops its digits while words are typed.
    expect(row(read('devin-typed'), 0)).toEqual([`${UP}${UP}`, '\r'])
  })
})

it('several questions say how far they have come, where the pane does', () => {
  expect(read('codex-second')).toMatchObject({ question: 'Which size do you want?', steps: { done: 1, total: 2 } })
  expect(read('devin-multi').steps).toEqual({ done: 1, total: 2 })
  expect(read('agy-multi').steps).toEqual({ done: 1, total: 2 })
  expect(answerKeys(read('codex-second'), { kind: 'step', dir: 1 })).toEqual([RIGHT])
})

it('descriptions stand under their rows, a wide window or not', () => {
  expect(read('codex-one').options[0]).toMatchObject({ label: 'Red', detail: 'A warm, bold color.' })
  expect(read('opencode-wide').options.map((o) => o.detail)).toEqual(['A short overview of the key points.', 'A dated sequence of events.', null, null])
})

it('OpenCode\'s review: what will be sent, and one row that sends it', () => {
  const choice = read('opencode-review')
  expect(choice.review).toEqual([{ question: 'Color', answer: 'Blue' }, { question: 'Parts', answer: 'Summary, Extra' }])
  expect(row(choice, 0)).toEqual(['\r'])
})
