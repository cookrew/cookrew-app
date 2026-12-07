// THE AGENTS' CURSORS (renderer/use-cursors.ts): one per agent per card, moved
// by pointed actions, kept by pointless ones, sent home when quiet.
import { describe, expect, it, vi } from 'vitest'

vi.mock('../src/renderer/src/api', () => ({ cookrew: () => ({}) }))
const { admitUse, ageCursors, CURSOR_IDLE_MS, CURSOR_RETURN_MS, HOME } = await import('../src/renderer/src/use-cursors')

const sig = (agent: string, verb: string, point: { x: number; y: number } | null, at: number) => ({
  agent,
  card: 'c',
  use: 'phone' as const,
  verb,
  point,
  viewport: point ? { width: 400, height: 800 } : null,
  at
})

describe('admitUse / ageCursors', () => {
  it('a pointed action places the cursor; a key keeps it where it was', () => {
    let list = admitUse([], sig('a', 'tap', { x: 100, y: 400 }, 0))
    expect(list).toEqual([{ agent: 'a', at: { x: 0.25, y: 0.5 }, verb: 'tap', actedAt: 0, returningSince: null }])
    list = admitUse(list, sig('a', 'key', null, 10))
    expect(list[0]).toMatchObject({ at: { x: 0.25, y: 0.5 }, verb: 'key', actedAt: 10 })
  })

  it('two agents on one card are two cursors', () => {
    const list = admitUse(admitUse([], sig('a', 'tap', { x: 0, y: 0 }, 0)), sig('b', 'tap', { x: 400, y: 800 }, 0))
    expect(list.map((c) => [c.agent, c.at])).toEqual([
      ['a', { x: 0, y: 0 }],
      ['b', { x: 1, y: 1 }]
    ])
  })

  it('quiet long enough: heads home, then is gone; nothing changed is the same array', () => {
    const list = admitUse([], sig('a', 'tap', { x: 100, y: 100 }, 0))
    expect(ageCursors(list, CURSOR_IDLE_MS - 1)).toBe(list)
    const home = ageCursors(list, CURSOR_IDLE_MS)
    expect(home[0]).toMatchObject({ at: HOME, returningSince: CURSOR_IDLE_MS })
    expect(ageCursors(home, CURSOR_IDLE_MS + CURSOR_RETURN_MS)).toEqual([])
  })

  it('an action while heading home brings the cursor back out', () => {
    const home = ageCursors(admitUse([], sig('a', 'tap', { x: 100, y: 100 }, 0)), CURSOR_IDLE_MS)
    const back = admitUse(home, sig('a', 'type', null, CURSOR_IDLE_MS + 10))
    expect(back[0]).toMatchObject({ returningSince: null, at: { x: 0.5, y: 0.5 } })
  })
})

// Owner 12-07: 「我需要在console页面也看到agent cursors」. On a TODO board the
// console parks a running agent's cursor on the line it holds, as the desktop
// does (native/app/agent_cursors.go · cursorsWithHolds).
describe('admitHold / withHolds', async () => {
  const { admitHold, withHolds, HOLD_STALE_MS } = await import('../src/renderer/src/use-cursors')
  const hold = (agent: string, rowY: number | null, at = 0) => ({
    agent,
    card: 'c',
    use: 'browser' as const,
    verb: 'hold',
    point: rowY === null ? null : { x: 100, y: rowY + 10 },
    viewport: rowY === null ? null : { width: 400, height: 800 },
    box: rowY === null ? null : { x: 0, y: rowY, width: 400, height: 40 },
    label: rowY === null ? null : 'L5 · Fix the login',
    at
  })
  const running = (...ids: string[]) => new Set(ids)

  it('a running holder is parked on its line, with the line as its chip', () => {
    const holds = admitHold([], hold('q', 400), 0)
    const [c] = withHolds([], holds, running('q'), 1000)
    expect(c).toMatchObject({ agent: 'q', parked: true, verb: 'hold', label: 'L5 · Fix the login', at: { x: 0.25, y: 0.5125 } })
    expect(c.box).toEqual({ x: 0, y: 0.5, w: 1, h: 0.05 })
  })

  it('at rest, not parked; running again, back on the same line', () => {
    const holds = admitHold([], hold('q', 400), 0)
    expect(withHolds([], holds, running(), 1000)).toEqual([])
    expect(withHolds([], holds, running('q'), 2000)[0]).toMatchObject({ parked: true })
  })

  it('three holders, three lines; a release takes one away', () => {
    let holds = admitHold(admitHold(admitHold([], hold('a', 100), 0), hold('b', 200), 0), hold('c', 300), 0)
    expect(withHolds([], holds, running('a', 'b', 'c'), 10).map((c) => c.agent)).toEqual(['a', 'b', 'c'])
    holds = admitHold(holds, hold('b', null), 20)
    expect(withHolds([], holds, running('a', 'b', 'c'), 30).map((c) => c.agent)).toEqual(['a', 'c'])
  })

  it('an agent acting now is where it acts; once quiet it goes back to its line', () => {
    const holds = admitHold([], hold('q', 400), 0)
    const acting = admitUse([], sig('q', 'click', { x: 300, y: 100 }, 0))
    const now = withHolds(acting, holds, running('q'), 100)[0]
    expect(now.at).toEqual({ x: 0.75, y: 0.125 })
    expect(now.parked).toBeFalsy()
    const quiet = ageCursors(acting, CURSOR_IDLE_MS)
    expect(withHolds(quiet, holds, running('q'), CURSOR_IDLE_MS)[0]).toMatchObject({ parked: true, at: { x: 0.25, y: 0.5125 } })
  })

  it('a hold not said again goes stale, and another agent never parks on a line it does not hold', () => {
    const holds = admitHold([], hold('q', 400), 0)
    expect(withHolds([], holds, running('q'), HOLD_STALE_MS)).toEqual([])
    const other = admitUse([], sig('r', 'click', { x: 10, y: 10 }, 0))
    const quiet = ageCursors(other, CURSOR_IDLE_MS)
    expect(withHolds(quiet, holds, running('q', 'r'), CURSOR_IDLE_MS).find((c) => c.agent === 'r')).toMatchObject({ returningSince: CURSOR_IDLE_MS })
  })
})
