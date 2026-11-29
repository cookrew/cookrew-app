// The agent's full view as one card, paged sideways (owner 2026-11-29):
// every agent in canvas order, each one's subagents dealt right after it.
import { describe, expect, it } from 'vitest'
import { deckOf, deckIndexOf, settleStep, sheetPose, type DeckCard } from '../src/renderer/src/stage/deck'
import type { SubagentInfo } from '../src/shared/subagents'

const sub = (id: string): SubagentInfo => ({ id, type: 'tdd-guide', description: '', background: true, state: 'running', startedAt: 1, lastAt: 1, tokens: 0, latest: '' })
const subs: Record<string, SubagentInfo[]> = { relay: [sub('a1'), sub('a2')], atlas: [sub('b1')] }
const deck = deckOf(['relay', 'forge', 'atlas'], (id) => subs[id] ?? [])

describe('deckOf', () => {
  it('deals each agent, then its subagents, in the order the crew stands', () => {
    expect(deck.map((c) => (c.kind === 'agent' ? c.id : `${c.parent}>${c.agentId} ${c.nth}/${c.of}`))).toEqual([
      'relay',
      'relay>a1 1/2',
      'relay>a2 2/2',
      'forge',
      'atlas',
      'atlas>b1 1/1'
    ])
  })
  it('finds an agent card or a subagent card by what it is', () => {
    expect(deckIndexOf(deck, { kind: 'agent', id: 'forge' })).toBe(3)
    expect(deckIndexOf(deck, { kind: 'sub', parent: 'relay', agentId: 'a2' })).toBe(2)
    expect(deckIndexOf(deck, { kind: 'sub', parent: 'relay', agentId: 'gone' })).toBe(-1)
  })
  it('keys each card by what it shows', () => {
    const keys = new Set(deck.map((c: DeckCard) => c.key))
    expect(keys.size).toBe(deck.length)
  })
})

describe('settleStep', () => {
  it('turns a page past half a card, or on a flick, and never past the ends', () => {
    expect(settleStep(-0.6, 0, 1, 5)).toBe(1)
    expect(settleStep(-0.3, 0, 1, 5)).toBe(0)
    expect(settleStep(-0.3, -1, 1, 5)).toBe(1)
    expect(settleStep(0.2, 1, 1, 5)).toBe(-1)
    expect(settleStep(0.1, -1, 1, 5)).toBe(0)
    expect(settleStep(0.9, 0, 0, 5)).toBe(0)
    expect(settleStep(-0.9, 0, 4, 5)).toBe(0)
    expect(settleStep(-2.5, 0, 1, 5)).toBe(1)
  })
})

describe('sheetPose', () => {
  it('slides a card by whole widths and a gap, and hides what is out of reach', () => {
    expect(sheetPose(0).transform).toBe('translateX(calc(0% + 0px))')
    expect(sheetPose(-0.5).transform).toBe('translateX(calc(-50% + -8px))')
    expect(sheetPose(1).visibility).toBeUndefined()
    expect(sheetPose(2).visibility).toBe('hidden')
  })
})

describe('the words on a subagent card', () => {
  it('says how long and how many tokens the way Claude\'s agents list does', async () => {
    const { ageWords, tokenWords } = await import('../src/renderer/src/stage/deck-words')
    expect(ageWords(42_000)).toBe('42s')
    expect(ageWords(398_000)).toBe('6m 38s')
    expect(ageWords(3_900_000)).toBe('1h 05m')
    expect(ageWords(-5)).toBe('0s')
    expect(tokenWords(950)).toBe('950')
    expect(tokenWords(260_600)).toBe('260.6k')
    expect(tokenWords(1_250_000)).toBe('1.25M')
  })
})

describe('the pager window (2026-11-29)', () => {
  it('shows every agent when they fit, else a window that keeps the front near its middle', async () => {
    const { pagerWindow } = await import('../src/renderer/src/stage/deck')
    expect(pagerWindow(5, 2, 9)).toEqual({ from: 0, to: 5 })
    expect(pagerWindow(20, 0, 9)).toEqual({ from: 0, to: 9 })
    expect(pagerWindow(20, 10, 9)).toEqual({ from: 6, to: 15 })
    expect(pagerWindow(20, 19, 9)).toEqual({ from: 11, to: 20 })
  })
  it('shrinks the two agents at a cut edge, and never at the true ends', async () => {
    const { pagerEdge } = await import('../src/renderer/src/stage/deck')
    const win = { from: 6, to: 15 }
    expect([6, 7, 8, 12, 13, 14].map((i) => pagerEdge(i, win, 20))).toEqual([2, 1, 0, 0, 1, 2])
    expect(pagerEdge(0, { from: 0, to: 9 }, 20)).toBe(0)
    expect(pagerEdge(8, { from: 0, to: 9 }, 20)).toBe(2)
  })
})

describe('after the agent in front is deleted', () => {
  it('brings the next one forward, or the one before at the end', async () => {
    const { neighbourAfterRemoval } = await import('../src/renderer/src/stage/deck')
    expect(neighbourAfterRemoval(['a', 'b', 'c'], ['a', 'c'], 'b')).toBe('c')
    expect(neighbourAfterRemoval(['a', 'b', 'c'], ['a', 'b'], 'c')).toBe('b')
  })
  it('does nothing when it is still there, the crew is empty, or another crew replaced it', async () => {
    const { neighbourAfterRemoval } = await import('../src/renderer/src/stage/deck')
    expect(neighbourAfterRemoval(['a', 'b'], ['a', 'b'], 'b')).toBeNull()
    expect(neighbourAfterRemoval(['a', 'b'], [], 'b')).toBeNull()
    expect(neighbourAfterRemoval(['a', 'b'], ['x', 'y'], 'b')).toBeNull()
  })
})

describe('a two-finger swipe on a trackpad', () => {
  const run = async (deltas: number[], at = 1, count = 5) => {
    const { WheelSwipe } = await import('../src/renderer/src/stage/deck-wheel')
    const s = new WheelSwipe(1000, at, count)
    let step: number | null = null
    let drag = 0
    for (const d of deltas) {
      const r = s.feed(d)
      drag = r.drag
      if (r.step !== null && step === null) step = r.step
    }
    return { step: step ?? s.end(), drag, done: s.done }
  }
  it('follows the fingers, then turns a page past half a card when it goes quiet', async () => {
    expect((await run([100, 100, 100, 100, 100, 100])).step).toBe(1)
    expect((await run([-100, -100, -100, -100, -100, -100])).step).toBe(-1)
  })
  it('stays put on a slow short slide', async () => {
    expect((await run([10, 10, 10, 10, 10])).step).toBe(0)
  })
  it('a fast swipe turns a page as its momentum dies, and turns only one', async () => {
    const r = await run([30, 60, 90, 80, 50, 30, 20, 15, 10, 8, 6, 4, 3, 2, 1, 1])
    expect(r.step).toBe(1)
    expect(r.done).toBe(true)
    expect(r.drag).toBeGreaterThanOrEqual(-1)
  })
  it('rubber-bands past either end and turns nothing there', async () => {
    const first = await run([-100, -100, -100, -100, -100, -100], 0)
    expect(first.step).toBe(0)
    expect(first.drag).toBeCloseTo(0.21, 2)
  })
})

describe('a page turn lands without a bounce (2026-11-29)', () => {
  it('reads a drag only while the card it was measured from is in front', async () => {
    const { dragFrom } = await import('../src/renderer/src/stage/deck')
    expect(dragFrom({ key: 'magpie', value: -1 }, 'magpie')).toBe(-1)
    expect(dragFrom({ key: 'magpie', value: -1 }, 'fresco')).toBe(0)
  })

  it('mounts a new element for the next agent\'s card rather than sliding the old one back in', async () => {
    const { readFileSync } = await import('node:fs')
    const stage = readFileSync('src/renderer/src/stage/StageView.tsx', 'utf8')
    expect(stage).toMatch(/<section key=\{target\.terminalId\} className="cr-deck-sheet zv-fv-card"/)
  })
})
