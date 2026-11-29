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
