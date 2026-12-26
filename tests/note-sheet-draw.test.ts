import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { documentParts, linesBy, redrawKeyed, risingRun, type KeyedPart } from '../note-site/local.mjs'

/**
 * WHAT ONE COMMAND COSTS THE SHEET'S PAGE. A sheet of 890 lines and 176 agents drew every line anew, laid out
 * its whole document as one 320 KB text, and read every line once for every agent, at each command of any
 * agent: a fifth of a second of the page. These hold the rules that make a command cost its own line.
 */

/** A list of elements as a page keeps them, counting what is done to it. */
function listOf(parts: readonly KeyedPart[]) {
  let made = 0
  const els = parts.map((part) => ({ id: (made += 1), body: part[1] }))
  const ops = { made: 0, put: 0, removed: 0 }
  const state = { els, drawn: els.map((el, i) => ({ el, part: parts[i] as KeyedPart | null })) }
  const dom = {
    make: (body: string) => { ops.made += 1; return { id: (made += 1), body } },
    insertBefore: (el: { id: number; body: string }, next: { id: number; body: string } | null) => {
      ops.put += 1
      const without = state.els.filter((x) => x !== el)
      const at = next === null ? without.length : without.indexOf(next)
      if (at < 0) throw new Error('put before an element that is not there')
      state.els = [...without.slice(0, at), el, ...without.slice(at)]
    },
    remove: (el: { id: number; body: string }) => { ops.removed += 1; state.els = state.els.filter((x) => x !== el) }
  }
  const draw = (now: readonly KeyedPart[]) => {
    const before = { ...ops }
    state.drawn = redrawKeyed(state.drawn, now, dom)
    return { made: ops.made - before.made, put: ops.put - before.put, removed: ops.removed - before.removed }
  }
  return { state, draw }
}
const sheet = (n: number): KeyedPart[] => Array.from({ length: n }, (_, i) => [`L${i + 1}`, `<div>line ${i + 1}</div>`] as const)
const bodies = (list: ReturnType<typeof listOf>) => list.state.els.map((el) => el.body)

describe('a sheet drawn from keyed parts', () => {
  it('makes one element for one changed line of 890, and touches no other', () => {
    const was = sheet(890)
    const list = listOf(was)
    const kept = [...list.state.els]
    const now = was.map((part, i) => (i === 400 ? [part[0], '<div>line 401, done</div>'] as const : part))
    expect(list.draw(now)).toEqual({ made: 1, put: 1, removed: 1 })
    expect(bodies(list)).toEqual(now.map(([, body]) => body))
    expect(list.state.els.filter((el, i) => el === kept[i])).toHaveLength(889)
  })

  it('does nothing to a sheet that reads as it did', () => {
    const list = listOf(sheet(50))
    expect(list.draw(sheet(50))).toEqual({ made: 0, put: 0, removed: 0 })
  })

  it('moves a task with its sub-tasks past the rows between, and leaves those rows where they are', () => {
    const was = sheet(300)
    const list = listOf(was)
    // L10 is done: it is made anew at the head of Done, far down; its two sub-tasks follow it as they are.
    const moved = [['L10', '<div>line 10, done</div>'] as const, was[10], was[11]]
    const now = [...was.slice(0, 9), ...was.slice(12, 250), ...moved, ...was.slice(250)]
    expect(list.draw(now)).toEqual({ made: 1, put: 3, removed: 1 })
    expect(bodies(list)).toEqual(now.map(([, body]) => body))
  })

  it('draws a new line among the others and takes a gone one away', () => {
    const was = sheet(20)
    const list = listOf(was)
    const now = [...was.slice(0, 5), ['L99', '<div>new</div>'] as const, ...was.slice(5, 12), ...was.slice(13)]
    expect(list.draw(now)).toEqual({ made: 1, put: 1, removed: 1 })
    expect(bodies(list)).toEqual(now.map(([, body]) => body))
  })

  it('takes away what is not of its drawing, and draws a key said twice as two elements', () => {
    const list = listOf(sheet(3))
    list.state.drawn = [...list.state.drawn, { el: { id: 0, body: 'another view' }, part: null }]
    list.state.els = [...list.state.els, list.state.drawn[3].el]
    const now: KeyedPart[] = [...sheet(3), ['L2', '<div>line 2</div>']]
    list.draw(now)
    expect(bodies(list)).toEqual(now.map(([, body]) => body))
    expect(new Set(list.state.els).size).toBe(4)
    // The same list again: the line said twice costs its second element, never the rest.
    expect(list.draw(now).made).toBeLessThanOrEqual(1)
    expect(bodies(list)).toEqual(now.map(([, body]) => body))
  })

  it('reads as the new list after any run of changes, and keeps every element whose part did not change', () => {
    let seed = 20261226
    const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff }
    let parts = sheet(60)
    const list = listOf(parts)
    for (let round = 0; round < 300; round += 1) {
      const next = [...parts]
      for (let change = 0; change < 1 + Math.floor(rnd() * 4); change += 1) {
        const at = Math.floor(rnd() * next.length)
        const kind = Math.floor(rnd() * 4)
        if (kind === 0) next[at] = [next[at][0], `<div>changed ${round}.${change}</div>`]
        else if (kind === 1) next.splice(at, 0, [`N${round}.${change}`, `<div>new ${round}.${change}</div>`])
        else if (kind === 2 && next.length > 5) next.splice(at, 1)
        else { const [taken] = next.splice(at, 1); next.splice(Math.floor(rnd() * (next.length + 1)), 0, taken) }
      }
      const before = new Map(list.state.drawn.map((d) => [d.part?.[0], d]))
      list.draw(next)
      expect(bodies(list)).toEqual(next.map(([, body]) => body))
      expect(list.state.drawn.map((d) => d.el)).toEqual(list.state.els)
      for (const d of list.state.drawn) {
        const old = before.get(d.part?.[0])
        if (d.part && old?.part && old.part[1] === d.part[1]) expect(d.el).toBe(old.el)
      }
      parts = next
    }
  })
})

describe('the longest rising run', () => {
  it('is the whole of a rising list, one number of a falling one, and nothing of none', () => {
    expect(risingRun([1, 2, 5, 9])).toEqual([1, 2, 5, 9])
    expect(risingRun([9, 5, 2, 1])).toHaveLength(1)
    expect(risingRun([])).toEqual([])
    expect(risingRun([3, 4, 5, 0, 1, 6])).toEqual([3, 4, 5, 6])
  })

  it('is as long as the longest there is, rising, and in the list\'s order', () => {
    let seed = 7
    const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff }
    for (let round = 0; round < 200; round += 1) {
      const numbers = Array.from({ length: 1 + Math.floor(rnd() * 40) }, (_, i) => i).sort(() => rnd() - 0.5)
      const run = risingRun(numbers)
      const longest = numbers.reduce<number[]>((best, n, i) => [...best, 1 + Math.max(0, ...best.filter((_, j) => numbers[j] < n))], [])
      expect(run).toHaveLength(Math.max(...longest))
      expect(run.every((n, i) => i === 0 || (run[i - 1] < n && numbers.indexOf(run[i - 1]) < numbers.indexOf(n)))).toBe(true)
    }
  })
})

describe('a sheet read once', () => {
  it('says the lines of each holder in the sheet\'s order, and leaves out a line nobody holds', () => {
    const lines = [{ id: 'L1', claim: 'Atlas' }, { id: 'L2', claim: null }, { id: 'L3', claim: 'Sage' }, { id: 'L4', claim: 'Atlas' }]
    const by = linesBy(lines, (l) => l.claim)
    expect([...by.keys()]).toEqual(['Atlas', 'Sage'])
    expect(by.get('Atlas')?.map((l) => l.id)).toEqual(['L1', 'L4'])
    expect(by.get('Nobody')).toBeUndefined()
  })

  it('reads every line once, however many agents are asked about', () => {
    let reads = 0
    const lines = Array.from({ length: 890 }, (_, i) => ({ id: `L${i + 1}`, get claim() { reads += 1; return `agent-${i % 60}` } }))
    const by = linesBy(lines, (l) => l.claim)
    for (let agent = 0; agent < 176; agent += 1) by.get(`agent-${agent}`)
    expect(reads).toBe(890)
  })
})

describe('the whole document in parts', () => {
  const head = { doc: 'demo', rev: 7, asOf: 1, ids: { add: '#new' }, verbs: ['claim', 'done'] }
  const roster = { Atlas: { kind: 'executor', lane: null } }
  const lines = [{ id: 'L1', text: 'a "quoted" task\nwith a break', status: 'doing' }, { id: 'L2', text: '任务 <b>', status: 'done' }]

  it('is the document\'s JSON byte for byte, and still that JSON said as elements under each other', () => {
    const parts = documentParts(head, roster, lines)
    expect(parts.map(([, text]) => text).join('')).toBe(JSON.stringify({ ...head, roster, lines }))
    expect(JSON.parse(parts.map(([, text]) => text).join('\n'))).toEqual({ ...head, roster, lines })
    expect(JSON.parse(documentParts(head, roster, []).map(([, text]) => text).join('\n'))).toEqual({ ...head, roster, lines: [] })
    expect(JSON.parse(documentParts({}, roster, lines).map(([, text]) => text).join(''))).toEqual({ roster, lines })
  })

  it('changes one part for one changed line, and none of the others for a line added', () => {
    const was = documentParts(head, roster, lines)
    const edited = documentParts(head, roster, [lines[0], { ...lines[1], status: 'review' }])
    expect(edited.filter((part, i) => part[1] !== was[i][1]).map(([key]) => key)).toEqual(['line-L2'])
    const added = documentParts(head, roster, [...lines, { id: 'L3', text: 'new', status: 'open' }])
    expect(added.filter(([key, text]) => !was.some((old) => old[0] === key && old[1] === text)).map(([key]) => key)).toEqual(['line-L3'])
  })
})

describe('the page draws a command\'s own line', () => {
  const page = readFileSync('note-site/page.html', 'utf8')

  it('draws the sheet and its document from keyed parts, never the whole sheet\'s HTML at once', () => {
    expect(page).toContain("putKeyed('board', lines.length === 0")
    expect(page).not.toContain("$('board').innerHTML = lines.length")
    expect(page).toContain("putKeyed('ax-state', documentParts({")
    // The account's list still writes its own document as one text: one writer of that kind, not two.
    expect(page.split("$('ax-state').textContent = JSON.stringify(")).toHaveLength(2)
  })

  it('asks the sheet once for whom holds what, and once for every task\'s sub-tasks', () => {
    expect(page).toContain('claims = { lines: state.lines, by: linesBy(state.lines, (l) => l.claim) }')
    expect(page).toContain('const mine = claimedBy(name).filter((l) => statuses.includes(l.status))')
    expect(page).not.toContain('state.lines.filter((l) => l.claim === name')
    expect(page).toContain('const under = linesBy(lines, (c) => c.parent)')
    expect(page).not.toContain('lines.filter((c) => c.parent === t.id)')
  })

  it('ages a row where it stands, and makes a row it changed in place anew at the next draw', () => {
    expect(page).toContain('<span class="c-when"></span>')
    expect(page).toMatch(/putKeyed\('board'[\s\S]{0,1200}\n {2}ageRows\(\)/)
    expect(page.match(/redrawn\((el|shown)\)/g)).toHaveLength(2)
  })

  it('leaves the box a person is in alone when it stayed where it was', () => {
    expect(page).toContain('if (kept && kept.id && $(kept.id) && $(kept.id) !== document.activeElement) {')
  })
})
