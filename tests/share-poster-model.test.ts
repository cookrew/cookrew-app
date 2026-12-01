// A turn as a picture (renderer share/, owner 2026-12-02): what a turn reads
// as on paper, which paths are hidden, how a pick grows, how big it may get.
import { describe, expect, it } from 'vitest'
import type { TraceBlock } from '../src/shared/trace-blocks'
import {
  POSTER_MAX_PIXELS,
  agentInitial,
  hideHomePaths,
  openingTurn,
  pickTurn,
  posterFileName,
  posterScale,
  posterTurnOf,
  turnRangeLabel
} from '../src/renderer/src/share/poster-model'

const block = (over: Partial<TraceBlock>): TraceBlock => ({
  id: 'b1',
  index: 3,
  prompt: 'Fix the build',
  reply: 'Fixed it.',
  activity: [],
  startedAt: 0,
  endedAt: 1,
  final: true,
  ...over
})

describe('hideHomePaths', () => {
  it('turns a Mac, Linux or Windows home into ~ and leaves other paths alone', () => {
    expect(hideHomePaths('see /Users/drej/workspace/app.ts')).toBe('see ~/workspace/app.ts')
    expect(hideHomePaths('cd /home/ubuntu && ls')).toBe('cd ~ && ls')
    expect(hideHomePaths('C:\\Users\\Ann\\code')).toBe('~\\code')
    expect(hideHomePaths('/usr/local/bin and /Users/Shared/x')).toBe('/usr/local/bin and ~/x')
    expect(hideHomePaths('`/Users/a.b-c/x`')).toBe('`~/x`')
    // A URL's /home/ is a page, not a folder; and a path at the very start still goes.
    expect(hideHomePaths('https://example.com/home/x')).toBe('https://example.com/home/x')
    expect(hideHomePaths('/Users/drej/run.sh')).toBe('~/run.sh')
    // The boundaries real replies carry: env output, file URLs, flags, globs.
    expect(hideHomePaths('HOME=/Users/drej')).toBe('HOME=~')
    expect(hideHomePaths('file:///Users/drej/project')).toBe('file://~/project')
    expect(hideHomePaths('--cwd=/Users/drej/x')).toBe('--cwd=~/x')
    expect(hideHomePaths('**/Users/drej/x**')).toBe('**~/x**')
  })
})

describe('posterTurnOf', () => {
  it('prints your prompt and the answer, counting steps instead of printing them', () => {
    const turn = posterTurnOf(
      block({
        reply: 'Let me look.All green now.',
        activity: [
          { tool: 'Bash', args: 'npm test', result: 'ok', at: 12 },
          { tool: 'Read', args: 'a.ts', result: '', at: 12 }
        ]
      }),
      { hidePaths: false }
    )
    expect(turn.index).toBe(3)
    expect(turn.pieces[0]).toEqual({ kind: 'you', text: 'Fix the build' })
    expect(turn.pieces[1]).toMatchObject({ kind: 'agent', text: 'All green now.' })
    // 'Let me look.' + two calls: the steps folded away.
    expect(turn.pieces[1]).toMatchObject({ steps: 3 })
    expect(JSON.stringify(turn)).not.toContain('npm test')
  })

  it('keeps the words you added mid-turn between the stretches of work', () => {
    const turn = posterTurnOf(
      block({
        reply: 'First part.Second part.',
        added: [{ at: 11, calls: 0, thoughts: 0, text: 'also check the docs' }]
      }),
      { hidePaths: false }
    )
    expect(turn.pieces.map((p) => p.kind)).toEqual(['you', 'agent', 'you', 'agent'])
    expect(turn.pieces[2]).toEqual({ kind: 'you', text: 'also check the docs' })
  })

  it('leaves out slash commands typed mid-turn: they are not the conversation', () => {
    const turn = posterTurnOf(
      block({ reply: 'A.B.', added: [{ at: 2, calls: 0, thoughts: 0, text: '/model opus', command: true, output: 'ok' }] }),
      { hidePaths: false }
    )
    expect(turn.pieces.filter((p) => p.kind === 'you')).toHaveLength(1)
  })

  it('hides home paths in both your words and the answer when asked', () => {
    const turn = posterTurnOf(block({ prompt: 'open /Users/drej/a.ts', reply: 'Opened /Users/drej/a.ts' }), { hidePaths: true })
    expect(JSON.stringify(turn)).not.toContain('drej')
    expect(turn.pieces[0]).toEqual({ kind: 'you', text: 'open ~/a.ts' })
  })

  it('counts pasted pictures without carrying their bytes', () => {
    const turn = posterTurnOf(block({ images: [{} as never, {} as never] }), { hidePaths: true })
    expect(turn.pictures).toBe(2)
  })

  it('a turn with no prompt text prints no empty bubble', () => {
    const turn = posterTurnOf(block({ prompt: '   ' }), { hidePaths: true })
    expect(turn.pieces.map((p) => p.kind)).toEqual(['agent'])
  })
})

describe('turnRangeLabel', () => {
  it('names one turn, a run, a few apart, or a count', () => {
    expect(turnRangeLabel([])).toBe('')
    expect(turnRangeLabel([7])).toBe('T7')
    expect(turnRangeLabel([5, 3, 4])).toBe('T3–T5')
    expect(turnRangeLabel([2, 9, 6])).toBe('T2 · T6 · T9')
    expect(turnRangeLabel([1, 3, 5, 7, 9])).toBe('5 turns')
  })
})

describe('pickTurn', () => {
  const order = [1, 2, 3, 4, 5, 6]
  it('a click toggles one turn and keeps the list in stream order', () => {
    expect(pickTurn([4], order, 2, 4, false)).toEqual([2, 4])
    expect(pickTurn([2, 4], order, 4, 2, false)).toEqual([2])
  })
  it('the last turn left cannot be taken out', () => {
    expect(pickTurn([4], order, 4, 4, false)).toEqual([4])
  })
  it('shift-click fills the run between the anchor and the click, either way', () => {
    expect(pickTurn([2], order, 5, 2, true)).toEqual([2, 3, 4, 5])
    expect(pickTurn([6], order, 3, 6, true)).toEqual([3, 4, 5, 6])
  })
  it('shift-click with no anchor is a plain click', () => {
    expect(pickTurn([2], order, 5, null, true)).toEqual([2, 5])
  })
})

describe('openingTurn', () => {
  it('opens on the turn in view, else the newest, else nothing', () => {
    expect(openingTurn([1, 2, 3], 2)).toBe(2)
    expect(openingTurn([1, 2, 3], 9)).toBe(3)
    expect(openingTurn([1, 2, 3], null)).toBe(3)
    expect(openingTurn([], null)).toBeNull()
  })
})

describe('posterScale', () => {
  it('draws at 2x while the picture is small', () => {
    expect(posterScale(600, 2000)).toBe(2)
  })
  it('gives up sharpness before it passes the canvas limits', () => {
    const scale = posterScale(600, 12_000)
    expect(scale).not.toBeNull()
    expect(scale!).toBeLessThan(2)
    expect(scale!).toBeGreaterThanOrEqual(1)
    expect(600 * scale! * 12_000 * scale!).toBeLessThanOrEqual(POSTER_MAX_PIXELS)
  })
  it('refuses below 1x, and refuses an empty node', () => {
    expect(posterScale(600, 40_000)).toBeNull()
    expect(posterScale(0, 100)).toBeNull()
  })
})

describe('posterFileName', () => {
  it('is safe on every file system and says which turns', () => {
    expect(posterFileName('Fix bug #12', [5, 3, 4])).toBe('cookrew-fix-bug-12-T3-T5.png')
    expect(posterFileName('Alma', [9])).toBe('cookrew-alma-T9.png')
    expect(posterFileName('设计', [1])).toBe('cookrew-agent-T1.png')
    expect(posterFileName('../../etc', [1])).toBe('cookrew-etc-T1.png')
    // Picks that are apart are not a run.
    expect(posterFileName('Alma', [2, 9])).toBe('cookrew-alma-2-turns.png')
  })
})

describe('agentInitial', () => {
  it('is the first character, uppercased, or ? for no name', () => {
    expect(agentInitial('alma')).toBe('A')
    expect(agentInitial('  设计')).toBe('设')
    expect(agentInitial('')).toBe('?')
  })
})
