import { describe, expect, it } from 'vitest'
import { applyOp, emptyDoc, splitCommand } from '../note-site/board.mjs'

type Doc = ReturnType<typeof emptyDoc>
const T = 1_800_000_000_000

/** Runs commands in order; returns the last document and every result. */
function run(...ops: [string, string][]): { doc: Doc; results: ReturnType<typeof applyOp>['result'][] } {
  let doc = emptyDoc()
  const results = []
  for (const [input, value] of ops) {
    const step = applyOp(doc, { input, value }, T)
    doc = step.doc
    results.push(step.result)
  }
  return { doc, results }
}
const line = (doc: Doc, id: string) => doc.lines.find((l: { id: string }) => l.id === id)

describe('a command', () => {
  it('names who does it before the first colon, full-width too', () => {
    expect(splitCommand('Atlas: done tests pass: 12/12')).toEqual({ name: 'Atlas', rest: 'done tests pass: 12/12' })
    expect(splitCommand('版本经理：follow')).toEqual({ name: '版本经理', rest: 'follow' })
    expect(splitCommand('no colon here')).toBeNull()
  })

  it('is refused into the log, so the agent reads why', () => {
    const { doc, results } = run(['L9', 'Atlas: claim'])
    expect(results[0]).toMatchObject({ ok: false, code: 404 })
    expect(doc.log[0]).toMatchObject({ by: 'Atlas', ok: false, code: 404, msg: 'no line L9' })
  })
})

describe('an executor', () => {
  it('adds a line it holds, and finishes it with a result', () => {
    const { doc, results } = run(['new', 'Remy: Fix the board sort'], ['L1', 'Remy: done sorted by activity'])
    expect(results.map((r) => r.ok)).toEqual([true, true])
    expect(line(doc, 'L1')).toMatchObject({ text: 'Fix the board sort', status: 'done', claim: null, doneBy: 'Remy', result: 'sorted by activity' })
  })

  it('cannot take or touch a line another agent holds', () => {
    const { results } = run(['new', 'Remy: A'], ['L1', 'Pike: claim'], ['L1', 'Pike: done'], ['L1', 'Pike: edit B'])
    expect(results.slice(1).map((r) => [r.code, r.msg])).toEqual([
      [409, 'L1 is held by Remy'],
      [403, 'L1 is held by Remy'],
      [403, 'L1 is held by Remy']
    ])
  })

  it('takes a released line', () => {
    const { doc } = run(['new', 'Remy: A'], ['L1', 'Remy: release'], ['L1', 'Pike: claim'])
    expect(line(doc, 'L1')).toMatchObject({ claim: 'Pike', status: 'doing' })
  })
})

describe('a board with a long past', () => {
  it('takes a new line while fewer than 500 are unfinished, however many are done', () => {
    let doc = emptyDoc()
    for (let n = 1; n <= 500; n++) {
      doc = applyOp(doc, { input: 'new', value: `Remy: task ${n}` }, T).doc
      doc = applyOp(doc, { input: `L${n}`, value: 'Remy: done ok' }, T).doc
    }
    expect(doc.lines.length).toBe(500)
    const next = applyOp(doc, { input: 'new', value: 'Remy: one more' }, T)
    expect(next.result).toMatchObject({ ok: true, line: 'L501' })
    expect(next.doc.lines.length).toBe(501)
  })

  it('is full at 500 unfinished lines', () => {
    let doc = emptyDoc()
    for (let n = 1; n <= 500; n++) doc = applyOp(doc, { input: 'new', value: `Agent ${n}: task` }, T).doc
    const refused = applyOp(doc, { input: 'new', value: 'Late: one more' }, T).result
    expect([refused.ok, refused.code]).toEqual([false, 409])
    expect(refused.msg).toContain('full')
  })
})

describe('an orchestrator', () => {
  const split = (): [string, string][] => [
    ['join', 'Atlas: orchestrator'],
    ['new', 'Atlas: Roles rail'],
    ['L1', 'Atlas: sub Role storage'],
    ['L1', 'Atlas: sub Board API']
  ]

  it('splits its line and assigns the children', () => {
    const { doc, results } = run(...split(), ['L2', 'Atlas: assign Remy'], ['L3', 'Atlas: assign Nova'])
    expect(results.every((r) => r.ok)).toBe(true)
    expect(line(doc, 'L2')).toMatchObject({ parent: 'L1', claim: 'Remy', status: 'doing', note: 'assigned by Atlas' })
  })

  it('finishes its line only when every child is done', () => {
    const { doc, results } = run(...split(), ['L2', 'Remy: claim'], ['L1', 'Atlas: done'], ['L2', 'Remy: done'], ['L3', 'Pike: claim'], ['L3', 'Pike: done'], ['L1', 'Atlas: done all three in'])
    expect(results[5]).toMatchObject({ ok: false, code: 409, msg: 'L1 has 2 open: L2, L3' })
    expect(line(doc, 'L1')).toMatchObject({ status: 'done', result: 'all three in' })
  })

  it('is the only one who assigns, and never to a coordinator', () => {
    const { results } = run(...split(), ['join', 'Quinn: coordinator test'], ['L2', 'Remy: assign Pike'], ['L2', 'Atlas: assign Quinn'])
    expect(results.slice(-2).map((r) => r.code)).toEqual([403, 403])
  })
})

describe('a coordinator', () => {
  const finished = (): [string, string][] => [
    ['join', 'Quinn: coordinator test'],
    ['join', 'Vera: coordinator release'],
    ['new', 'Remy: Fix the sort'],
    ['L1', 'Remy: done']
  ]

  it('takes no work lines', () => {
    const { results } = run(['join', 'Quinn: coordinator test'], ['new', 'Remy: A'], ['L1', 'Remy: release'], ['L1', 'Quinn: claim'])
    expect(results[3]).toMatchObject({ code: 403 })
  })

  it('follows finished work into its own lane, held, and only into its own', () => {
    const { doc, results } = run(...finished(), ['L1', 'Quinn: follow'], ['L2', 'Vera: claim'], ['L2', 'Quinn: done passes in the app'], ['L1', 'Vera: follow'])
    expect(results[4]).toMatchObject({ ok: true, line: 'L2' })
    expect(results[5]).toMatchObject({ ok: false, code: 409 })
    expect(line(doc, 'L2')).toMatchObject({ lane: 'test', for: 'L1', status: 'done', result: 'passes in the app' })
    expect(line(doc, 'L3')).toMatchObject({ lane: 'release', for: 'L1', claim: 'Vera' })
  })

  it('does not follow unfinished work, and an executor follows nothing', () => {
    const { results } = run(['join', 'Quinn: coordinator test'], ['new', 'Remy: A'], ['L1', 'Quinn: follow'], ['L1', 'Remy: follow'])
    expect(results.slice(2).map((r) => r.code)).toEqual([409, 403])
  })

  it('reopens failed work back to whoever did it, with the reason', () => {
    const { doc } = run(...finished(), ['L1', 'Quinn: reopen empty input crashes'])
    expect(line(doc, 'L1')).toMatchObject({ status: 'doing', claim: 'Remy', note: 'reopened by Quinn: empty input crashes' })
  })

  it('must name its lane', () => {
    const { results } = run(['join', 'Quinn: coordinator'], ['join', 'Quinn: boss'])
    expect(results.map((r) => r.code)).toEqual([400, 400])
  })
})

describe('waiting on the owner', () => {
  it('marks a held line waiting and back, and only its holder can', () => {
    const { doc, results } = run(['new', 'Remy: A'], ['L1', 'Remy: wait on the owner'], ['L1', 'Pike: resume'])
    expect(results[1]).toMatchObject({ ok: true })
    expect(results[2]).toMatchObject({ ok: false, code: 403 })
    expect(line(doc, 'L1')).toMatchObject({ status: 'waiting', note: 'waiting: on the owner', claim: 'Remy' })
    const back = run(['new', 'Remy: A'], ['L1', 'Remy: wait'], ['L1', 'Remy: resume'], ['L1', 'Remy: resume'])
    expect(line(back.doc, 'L1')).toMatchObject({ status: 'doing', note: null })
    // A retried resume is the state it asks for; someone else's is refused.
    expect(back.results[3]).toMatchObject({ ok: true, msg: 'Remy is already back on L1' })
    expect(run(['new', 'Remy: A'], ['L1', 'Pike: resume']).results[1]).toMatchObject({ ok: false, code: 403 })
  })

  it('finishes from waiting', () => {
    const { doc } = run(['new', 'Remy: A'], ['L1', 'Remy: wait'], ['L1', 'Remy: done'])
    expect(line(doc, 'L1')).toMatchObject({ status: 'done', note: null })
  })

  it('says a line Cookrew added for the agent', () => {
    const step = applyOp(emptyDoc(), { input: 'new', value: 'Remy: A', via: 'cookrew' }, T)
    expect(step.doc.lines[0]).toMatchObject({ via: 'cookrew', claim: 'Remy' })
    expect(step.doc.log[0]).toMatchObject({ via: 'cookrew' })
    expect(applyOp(emptyDoc(), { input: 'new', value: 'Remy: A' }, T).doc.lines[0].via).toBeNull()
  })
})

describe('an agent slower than Cookrew', () => {
  it('takes over the line Cookrew added for its turn, in its own words', () => {
    let doc = applyOp(emptyDoc(), { input: 'new', value: 'Remy: fix the sort in <path>', via: 'cookrew' }, T).doc
    const step = applyOp(doc, { input: 'new', value: 'Remy: Sort the board by activity' }, T)
    doc = step.doc
    expect(step.result).toMatchObject({ ok: true, line: 'L1', msg: 'Remy took over L1' })
    expect(doc.lines).toHaveLength(1)
    expect(doc.lines[0]).toMatchObject({ text: 'Sort the board by activity', via: null, claim: 'Remy' })
    // A second task of its own is a second line.
    expect(applyOp(doc, { input: 'new', value: 'Remy: Another task' }, T).doc.lines).toHaveLength(2)
  })
})

describe('a command sent twice', () => {
  it('changes nothing the second time: claim, wait, resume, release, done', () => {
    let doc = applyOp(emptyDoc(), { input: 'new', value: 'Remy: A' }, T).doc
    const twice = (input: string, value: string) => {
      const one = applyOp(doc, { input, value }, T)
      doc = one.doc
      const two = applyOp(doc, { input, value }, T)
      const before = JSON.stringify(doc.lines)
      doc = two.doc
      return { two: two.result, same: before === JSON.stringify(doc.lines) }
    }
    expect(twice('L1', 'Remy: claim')).toMatchObject({ same: true, two: { ok: true, msg: 'Remy already holds L1' } })
    expect(twice('L1', 'Remy: wait')).toMatchObject({ same: true, two: { ok: true } })
    expect(twice('L1', 'Remy: resume')).toMatchObject({ same: true, two: { ok: true } })
    expect(twice('L1', 'Remy: done 12/12 tests')).toMatchObject({ same: true, two: { ok: true, msg: 'Remy had already finished L1' } })
    expect(twice('L1', 'Remy: release')).toMatchObject({ two: { ok: false, code: 403 } })
    // A release of an open line is the state it asks for.
    const open = applyOp(applyOp(emptyDoc(), { input: 'new', value: 'Remy: B' }, T).doc, { input: 'L1', value: 'Remy: release' }, T).doc
    expect(applyOp(open, { input: 'L1', value: 'Pike: release' }, T).result).toMatchObject({ ok: true, msg: 'L1 is already open' })
  })
})

describe('a child comes back', () => {
  it('brings its finished parent back with it: the summary is no longer true', () => {
    const { doc, results } = run(
      ['join', 'Atlas: orchestrator'],
      ['join', 'Quinn: coordinator test'],
      ['new', 'Atlas: Build it'],
      ['L1', 'Atlas: sub Core'],
      ['L1', 'Atlas: sub CLI'],
      ['L2', 'Remy: claim'],
      ['L2', 'Remy: done core'],
      ['L3', 'Pike: claim'],
      ['L3', 'Pike: done cli'],
      ['L1', 'Atlas: done shipped'],
      ['L2', 'Quinn: reopen boundary bug'],
    )
    expect(results[9]).toMatchObject({ ok: true })
    expect(line(doc, 'L1')).toMatchObject({ status: 'doing', claim: 'Atlas', note: 'reopened by Quinn: L2 came back', result: null })
    expect(line(doc, 'L2')).toMatchObject({ status: 'doing', claim: 'Remy', note: 'reopened by Quinn: boundary bug' })
  })
})

// Owner 12-08: 「agent做完并没有让他闭环，或者交给人/agent去处理」, and 「artifacts可以放到results里面」.
describe('for review', async () => {
  const { applyOp: apply, emptyDoc: empty, MAX_ARTIFACTS } = await import('../note-site/board.mjs')
  const run = (steps: [string, string, { via?: 'cookrew'; artifacts?: unknown }?][]) => {
    let doc = empty()
    const results = steps.map(([input, value, extra]) => {
      const out = apply(doc, { input, value, ...(extra ?? {}) }, 1)
      doc = out.doc
      return out.result
    })
    return { doc, results }
  }

  it('the holder puts its line up for review; the person accepts it, done in the holder\'s name', () => {
    const { doc, results } = run([['new', 'Atlas: fix login'], ['L1', 'Atlas: review fixed and tested'], ['L1', 'You: accept']])
    expect(results.every((r) => r.ok)).toBe(true)
    expect(doc.lines[0]).toMatchObject({ status: 'done', doneBy: 'Atlas', result: 'fixed and tested', claim: null })
  })

  it('only its holder puts it up; a line not for review is not accepted', () => {
    const { results } = run([['new', 'Atlas: fix login'], ['L1', 'Finch: review mine'], ['L1', 'You: accept']])
    expect(results.map((r) => r.code)).toEqual([200, 403, 409])
  })

  it('reopen takes a reason and gives it back to its holder; resume takes it back too', () => {
    const { doc, results } = run([['new', 'Atlas: fix login'], ['L1', 'Atlas: review done'], ['L1', 'You: reopen'], ['L1', 'You: reopen needs a test'], ['L1', 'Atlas: review with test'], ['L1', 'Atlas: resume']])
    expect(results.map((r) => r.code)).toEqual([200, 200, 400, 200, 200, 200])
    expect(doc.lines[0]).toMatchObject({ status: 'doing', claim: 'Atlas' })
  })

  it('keeps the cards the app says the turn made, valid ones only, the newest first', () => {
    const card = (id: string) => ({ id, kind: 'browser', name: `Card ${id}`, url: `https://x.test/${id}` })
    const { doc } = run([
      ['new', 'Atlas: ship'],
      ['L1', 'Atlas: review one', { via: 'cookrew', artifacts: [card('a'), { id: 'b', kind: 'note', name: 'Plan', url: 'javascript:alert(1)' }, { id: 'bad id', kind: 'browser', name: 'x' }] }],
      ['L1', 'Atlas: review two', { artifacts: [card('ignored')] }],
      ['L1', 'Atlas: review three', { via: 'cookrew', artifacts: Array.from({ length: 9 }, (_, i) => card(`n${i}`)) }]
    ])
    const arts = doc.lines[0].artifacts as { id: string; url: string | null }[]
    expect(arts).toHaveLength(MAX_ARTIFACTS)
    expect(arts[0].id).toBe('n0')
    expect(arts.some((a) => a.id === 'ignored')).toBe(false)
    const { doc: first } = run([['new', 'Atlas: ship'], ['L1', 'Atlas: review one', { via: 'cookrew', artifacts: [card('a'), { id: 'b', kind: 'note', name: 'Plan', url: 'javascript:alert(1)' }, { id: 'bad id', kind: 'browser', name: 'x' }] }]])
    expect(first.lines[0].artifacts).toEqual([{ id: 'a', kind: 'browser', name: 'Card a', url: 'https://x.test/a' }, { id: 'b', kind: 'note', name: 'Plan', url: null }])
  })
})
