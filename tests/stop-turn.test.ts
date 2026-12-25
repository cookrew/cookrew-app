import { describe, expect, it } from 'vitest'
import { createTurnStopper, type StopDeps } from '../src/main/stop-turn'
import type { TurnRecord } from '../src/shared/turn'

const CLAUDE_LIVE = '⏺ Reading the files\n\n✽ Brewing… (12s · ↓ 1.2k tokens)\n\n──────\n❯ \n──────\n'
const CODEX_LIVE = '• Working (12s • esc to interrupt)\n\n› \n'
const REST = '⏺ Reading the files\n\n──────\n❯ \n──────\n'
const OTHER = 'some harness\nbusy, in a way nobody here can read\n'

type Turn = NonNullable<ReturnType<StopDeps['lastTurn']>>
const open: Turn = { index: 3, uuid: 'u3', startedAt: 1_000, endedAt: 2_000 }

/** A pane that shows `frames[n]` after n presses. */
function pane(frames: readonly string[], over: Partial<StopDeps> = {}) {
  let clock = 100_000
  let presses = 0
  const stop = createTurnStopper({
    running: () => true,
    ready: async () => true,
    screen: async () => frames[Math.min(presses, frames.length - 1)],
    press: async () => {
      presses += 1
      return true
    },
    lastTurn: () => open,
    turnBegan: () => 1_000,
    sleep: async (ms) => {
      clock += ms
    },
    now: () => clock,
    ...over
  })
  return { stop: () => stop('t1'), presses: () => presses }
}

describe('a Stop is what the pane and the file say, not the key sent', () => {
  it.each([['Claude', CLAUDE_LIVE], ['Codex', CODEX_LIVE]])('%s: the live line goes after one Esc', async (_name, live) => {
    const p = pane([live, REST])
    expect(await p.stop()).toBe('stopped')
    expect(p.presses()).toBe(1)
  })
  it('the first Esc went to something else: pressed again', async () => {
    const p = pane([CLAUDE_LIVE, CLAUDE_LIVE, REST])
    expect(await p.stop()).toBe('stopped')
    expect(p.presses()).toBe(2)
  })
  it('an agent that ignores Esc is still running', async () => {
    const p = pane([CLAUDE_LIVE])
    expect(await p.stop()).toBe('still_running')
    expect(p.presses()).toBe(2)
  })
  it('a pane nobody can read is not called stopped, and gets one Esc only', async () => {
    const p = pane([OTHER])
    expect(await p.stop()).toBe('unknown')
    expect(p.presses()).toBe(1)
  })
  it("the agent's own file closes it, whatever the pane shows", async () => {
    let read = 0
    const closed: Pick<TurnRecord, 'final' | 'outcome'> = { final: true, outcome: 'interrupted' }
    const p = pane([OTHER], { lastTurn: () => ((read += 1) > 4 ? { ...open, ...closed, endedAt: 100_500 } : open) })
    expect(await p.stop()).toBe('stopped')
  })
  it('an older interruption in the file is not this one', async () => {
    const p = pane([OTHER], { lastTurn: () => ({ ...open, final: true, outcome: 'interrupted' }) })
    expect(await p.stop()).toBe('unknown')
  })
  it('the next prompt went in: no second Esc', async () => {
    let looks = 0
    const p = pane([CLAUDE_LIVE], { turnBegan: () => ((looks += 1) > 2 ? 100_400 : 1_000) })
    expect(await p.stop()).toBe('unknown')
    expect(p.presses()).toBe(1)
  })
  it('nothing running, or no pane: no key at all', async () => {
    const rest = pane([REST], { running: () => false })
    expect(await rest.stop()).toBe('not_running')
    const asleep = pane([REST], { ready: async () => false })
    expect(await asleep.stop()).toBe('not_running')
    expect(rest.presses() + asleep.presses()).toBe(0)
  })
  it('nobody knows whether it runs: the pane and the file say, never a refusal over a running turn', async () => {
    const live = pane([CLAUDE_LIVE, REST], { running: () => null, turnBegan: () => 0 })
    expect(await live.stop()).toBe('stopped')
    const rest = pane([REST], { running: () => null, lastTurn: () => ({ ...open, final: true }) })
    expect(await rest.stop()).toBe('not_running')
    expect(rest.presses()).toBe(0)
  })
  it('two presses on Stop are one stop', async () => {
    const p = pane([CLAUDE_LIVE, REST])
    expect(await Promise.all([p.stop(), p.stop()])).toEqual(['stopped', 'stopped'])
    expect(p.presses()).toBe(1)
  })
})
