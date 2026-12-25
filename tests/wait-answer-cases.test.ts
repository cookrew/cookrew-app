import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { aboutOfScreen, briefId, wholeBrief, type WaitAbout } from '../src/shared/wait-about'
import { choiceId, choiceKeys, choiceSig, waitChoiceOfScreen, type WaitChoice } from '../src/shared/wait-choice'

/**
 * WHAT AN ANSWER TO A MENU NAMES, ON BOTH SIDES OF THE WIRE. The app (Go,
 * native/app/prompt_wait.go) names the menu and the box it showed; the daemon
 * (main/menu-answer.ts) works both out again from the screen and takes the
 * answer only if they are equal. One half changed alone, every answer comes
 * back "the menu moved on". fixtures/wait-answer-cases.json holds both halves
 * to the same names; native/app/prompt_wait_cases_test.go is its other reader.
 *
 * The menus are the real panes of fixtures/wait-choice, read by the daemon's
 * own reader, and a few by hand for what no pane there shows. The names are
 * also a promise to apps and daemons of other versions: a change to one is a
 * change of the wire. To add a pane: WAIT_CASES=write npx vitest run tests/wait-answer-cases.test.ts
 */

interface Case {
  readonly name: string
  readonly menu: WaitChoice
  /** choiceId, choiceSig, briefId. */
  readonly id: string
  readonly sig: string
  readonly brief: string
  /** What each row sends (choiceKeys); null for one that cannot be taken from here. */
  readonly keys: readonly (string | null)[]
}

const DIR = path.join(__dirname, 'fixtures', 'wait-choice')
const FILE = path.join(__dirname, 'fixtures', 'wait-answer-cases.json')

const answered = (name: string, menu: WaitChoice): Case => ({
  name,
  menu,
  id: choiceId(menu),
  sig: choiceSig(menu),
  brief: briefId(menu.about),
  keys: menu.options.map((_, index) => choiceKeys(menu, index))
})

const row = (key: string, label: string, more: Partial<WaitChoice['options'][number]> = {}): WaitChoice['options'][number] => ({ key, label, detail: null, ...more })
const box = (more: Partial<WaitAbout>): WaitAbout => ({ title: null, notes: [], body: [], partial: false, ...more })
const menu = (more: Partial<WaitChoice>): WaitChoice => ({ kind: 'menu', question: 'Do you want to proceed?', sub: null, options: [row('1', 'Yes'), row('2', 'No')], cursor: 0, escIndex: 1, ...more })

/** What no captured pane shows. */
const BY_HAND: readonly (readonly [string, WaitChoice])[] = [
  ['no subject', menu({})],
  ['an empty subject', menu({ sub: '' })],
  ['an emoji and a dotted capital', menu({ question: 'İzin? 🚀', options: [row('1', '🚀 Ship it'), row('2', 'İptal')] })],
  ['a box whose title and body are not ASCII', menu({ about: box({ title: '重建 🚀', body: ['echo "déjà vu"', '', '  │ 你好'] }) })],
  ['an empty box', menu({ about: box({}) })],
  ['an empty title is no title', menu({ about: box({ title: '', body: ['ls'] }) })],
  ['a long box named by its sum', menu({ about: box({ title: 'Run', body: ['a', '… 90 more lines …', 'z'], sum: '1abc.2def' }) })],
  ['notes are not in the name', menu({ about: box({ title: 'Run', body: ['ls'], notes: ['block this request in 1:56'] }) })],
  ['no cursor', menu({ cursor: null, options: [row('1', 'Yes'), row('2', 'Type something.', { role: 'type' }), row('', 'Submit', { role: 'submit' })] })],
  ['more rows than digits', menu({ cursor: 3, options: Array.from({ length: 11 }, (_, i) => row(String(i + 1), `Row ${i + 1}`)) })],
  ['a tick changes the question, not the menu', menu({ options: [row('1', 'One', { role: 'toggle', checked: true }), row('2', 'Two', { role: 'toggle', checked: false }), row('3', 'Type something', { role: 'type' }), row('', 'Submit', { role: 'submit' })] })]
]

/** The question boxes of the other harnesses (shared/wait-tools.ts). */
const TOOLS = path.join(__dirname, 'fixtures', 'wait-tools')
const toolCaptures = (): readonly (readonly [string, WaitChoice])[] =>
  readdirSync(TOOLS).sort().flatMap((file) => {
    const read = waitChoiceOfScreen(readFileSync(path.join(TOOLS, file), 'utf8'))
    return read === null ? [] : [[file.slice(0, -'.txt'.length), read] as const]
  })

const captures = (): readonly (readonly [string, WaitChoice])[] =>
  readdirSync(DIR)
    .filter((file) => file.endsWith('.txt') && !file.endsWith('-history.txt'))
    .sort()
    .flatMap((file) => {
      const name = file.slice(0, -'.txt'.length)
      const read = waitChoiceOfScreen(readFileSync(path.join(DIR, file), 'utf8'))
      if (read === null) return []
      const history = path.join(DIR, `${name}-history.txt`)
      const whole = read.about?.partial === true && readdirSync(DIR).includes(path.basename(history)) ? wholeBrief(read, aboutOfScreen(readFileSync(history, 'utf8'))) : read
      return whole === read ? [[name, read] as const] : [[name, read] as const, [`${name} with its history`, whole] as const]
    })
    .concat(toolCaptures())

if (process.env.WAIT_CASES === 'write') {
  const cases = [...captures(), ...BY_HAND].map(([name, choice]) => answered(name, choice))
  writeFileSync(FILE, `[\n${cases.map((c) => JSON.stringify(c)).join(',\n')}\n]\n`)
}

const cases = JSON.parse(readFileSync(FILE, 'utf8')) as Case[]

describe('the names in an answer to a menu, as native/app/prompt_wait.go gives them', () => {
  it.each(cases.map((c) => [c.name, c] as const))('%s', (name, c) => {
    expect(answered(name, c.menu)).toEqual(c)
  })

  // The kept menus alone would not show the daemon's reader changing: the app would then answer menus of another shape.
  it('is what the daemon reads off the panes today', () => {
    const read = JSON.parse(JSON.stringify(captures().map(([name, choice]) => answered(name, choice)))) as Case[]
    expect(cases.slice(0, read.length)).toEqual(read)
  })

  it('covers the menus people meet', () => {
    const has = (test: (m: WaitChoice) => boolean): boolean => cases.some((c) => test(c.menu))
    expect(cases.length).toBeGreaterThan(30)
    expect(has((m) => m.kind === 'yn')).toBe(true)
    expect(has((m) => m.options.some((o) => o.role === 'toggle'))).toBe(true)
    expect(has((m) => m.about?.sum !== undefined)).toBe(true)
    expect(has((m) => /\p{Script=Han}/u.test(m.question))).toBe(true)
    expect(has((m) => m.options.some((o) => /don.?t ask again/i.test(o.label)))).toBe(true)
  })
})
