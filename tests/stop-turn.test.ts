import { describe, expect, it } from 'vitest'
import { createTurnStopper, type StopDeps, type StopTurn } from '../src/main/stop-turn'

const CLAUDE_LIVE = '⏺ Reading the files\n\n✽ Brewing… (12s · ↓ 1.2k tokens)\n\n──────\n❯ \n──────\n'
const CODEX_LIVE = '• Working (12s • esc to interrupt)\n\n› \n'
const REST = '⏺ Reading the files\n\n──────\n❯ \n──────\n'
const OTHER = 'some harness\nbusy, in a way nobody here can read\n'

const open: StopTurn = { index: 3, startedAt: 1_000, endedAt: 2_000 }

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
    turns: () => [open],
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
  // The installed app at a load of 70: Esc at 0 and 2.5 s, the interruption on file at 5.7 s, and "still running" said at 6.9 s.
  it('a slow agent that takes the Esc after both presses is stopped, with no third key', async () => {
    let at = 0
    let clock = 0
    const p = pane([CLAUDE_LIVE], {
      now: () => clock,
      sleep: async (ms) => void (clock += ms),
      readNow: () => void (at = clock),
      turns: () => [at >= 5_700 ? { ...open, final: true, outcome: 'interrupted', endedAt: 5_700 } : open]
    })
    expect(await p.stop()).toBe('stopped')
    expect(p.presses()).toBe(2)
  })
  it('a pane nobody can read is not called stopped, and gets one Esc only', async () => {
    const p = pane([OTHER])
    expect(await p.stop()).toBe('unknown')
    expect(p.presses()).toBe(1)
  })
  it('the first Esc worked and the reply left on the pane quotes the words: no second Esc into a resting agent', async () => {
    const said = `⏺ It says "esc to interrupt" while it runs.\n\n${'─'.repeat(20)}\n❯ \n${'─'.repeat(20)}\n`
    const p = pane([CLAUDE_LIVE, said])
    expect(await p.stop()).toBe('stopped')
    expect(p.presses()).toBe(1)
  })
  it("the agent's own file closes it, whatever the pane shows", async () => {
    let read = 0
    const closed: StopTurn = { ...open, final: true, outcome: 'interrupted', endedAt: 100_500 }
    const p = pane([OTHER], { turns: () => [(read += 1) > 4 ? closed : open] })
    expect(await p.stop()).toBe('stopped')
  })
  it('an older interruption in the file is not this one', async () => {
    const p = pane([OTHER], { turns: () => [{ ...open, final: true, outcome: 'interrupted' }] })
    expect(await p.stop()).toBe('unknown')
  })
  it('the next prompt went in: no second Esc', async () => {
    let looks = 0
    const p = pane([CLAUDE_LIVE], { turnBegan: () => ((looks += 1) > 2 ? 100_400 : 1_000) })
    expect(await p.stop()).toBe('unknown')
    expect(p.presses()).toBe(1)
  })
  // The queue starts it as the Esc lands: nobody typed it, and the pane shows a live line throughout.
  it.each([
    ['its record says interrupted', 'interrupted' as const, 'stopped'],
    ['its record does not say', undefined, 'unknown']
  ])('a queued message has begun the next turn, %s: one Esc only', async (_name, outcome, want) => {
    let filed = false
    const next: StopTurn = { index: 4, startedAt: 100_300, endedAt: 100_300 }
    const p = pane([CLAUDE_LIVE], {
      turns: () => (filed ? [{ ...open, final: true, endedAt: 100_200, ...(outcome ? { outcome } : {}) }, next] : [open]),
      // The poll comes too late; the read before the second press finds it.
      readNow: () => {
        filed = true
      }
    })
    expect(await p.stop()).toBe(want)
    expect(p.presses()).toBe(1)
  })
  it('a key that was refused, or had no pane to go to, stopped nothing: an agent that runs still runs', async () => {
    const delivering = pane([CLAUDE_LIVE], { press: async () => false })
    expect(await delivering.stop()).toBe('still_running')
    const away = pane([CLAUDE_LIVE], { ready: async () => false })
    expect(await away.stop()).toBe('still_running')
    expect(away.presses()).toBe(0)
  })
  it('nothing running: no key at all', async () => {
    const rest = pane([REST], { running: () => false })
    expect(await rest.stop()).toBe('not_running')
    const asleep = pane([REST], { running: () => null, ready: async () => false })
    expect(await asleep.stop()).toBe('not_running')
    expect(rest.presses() + asleep.presses()).toBe(0)
  })
  it('nobody knows whether it runs: the pane and the file say, never a refusal over a running turn', async () => {
    const live = pane([CLAUDE_LIVE, REST], { running: () => null, turnBegan: () => 0 })
    expect(await live.stop()).toBe('stopped')
    const rest = pane([REST], { running: () => null, turns: () => [{ ...open, final: true }] })
    expect(await rest.stop()).toBe('not_running')
    expect(rest.presses()).toBe(0)
  })
  it('two presses on Stop are one stop', async () => {
    const p = pane([CLAUDE_LIVE, REST])
    expect(await Promise.all([p.stop(), p.stop()])).toEqual(['stopped', 'stopped'])
    expect(p.presses()).toBe(1)
  })
})
