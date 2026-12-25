import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { OPEN_TURN_QUIET_MS, carryFile, endedAway, type AwayFacts, type CarriedTurn, type TurnCarry } from '../src/main/board-carry'
import { BoardTurns, CLAIM_DELAY_MS, ENDED_AWAY, RECOVER_LOOKS, RECOVER_MS, SETTLE_MS, boardLine, turnStep, type BoardLineView } from '../src/main/board-turns'
import { applyOp, emptyDoc, renameAgent } from '../note-site/board.mjs'
import type { TerminalActivity, TurnPhase } from '../src/shared/turn'

describe('a phase change, for the board', () => {
  it('starts, waits, resumes and ends a turn', () => {
    expect(turnStep(null, 'thinking')).toBe('start')
    expect(turnStep('replied', 'thinking')).toBe('start')
    expect(turnStep('idle', 'waiting')).toBe('start')
    expect(turnStep('thinking', 'waiting')).toBe('wait')
    expect(turnStep('waiting', 'thinking')).toBe('resume')
    expect(turnStep('thinking', 'replied')).toBe('end')
    expect(turnStep('waiting', 'idle')).toBe('end')
    expect(turnStep('thinking', 'thinking')).toBeNull()
    expect(turnStep('replied', 'idle')).toBeNull()
  })
})

describe('a prompt as one board line', () => {
  it('takes the first real line and keeps paths, hosts, addresses and tokens off the board', () => {
    expect(boardLine('\n[Image #1]\nFix the sort in /Users/drej/workspace/app/src/x.ts for ann@corp.io')).toBe('Fix the sort in <path> for <email>')
    expect(boardLine('Deploy to https://admin.corp.io/x and 10.0.0.4:22')).toBe('Deploy to <link> and <host>')
    expect(boardLine(`use key ${'a'.repeat(40)} now`)).toBe('use key <token> now')
    expect(boardLine('word '.repeat(60))?.length).toBe(120)
    expect(boardLine('   ')).toBeNull()
    expect(boardLine(null)).toBeNull()
  })
})

/** A board in memory, behind the same rules the site runs. */
function fakeBoard() {
  let doc = emptyDoc()
  const posts: string[] = []
  return {
    posts,
    get doc() {
      return doc
    },
    seed(input: string, value: string, crew?: Record<string, string>) {
      doc = applyOp(doc, { input, value }, 1, crew).doc
    },
    rename(was: string, name: string) {
      doc = renameAgent(doc, 't1', was, name)
    },
    post: vi.fn(async (_url: string, op: { input: string; value: string; via: 'cookrew' }) => {
      posts.push(`${op.input} ${op.value}`)
      const step = applyOp(doc, op, 1, { [op.value.split(':')[0]]: 't1' })
      doc = step.doc
      return step.result
    }),
    lines: vi.fn(async (): Promise<BoardLineView[]> => doc.lines)
  }
}

const act = (phase: TurnPhase, extra: Partial<TerminalActivity> = {}): TerminalActivity =>
  ({ terminalId: 't1', agent: true, phase, prompt: 'Fix the board sort', pendingInput: null, lines: [], reply: null, glance: null, title: null, turnCount: 1, ...extra }) as TerminalActivity

describe('Cookrew keeps a line per turn', () => {
  let board: ReturnType<typeof fakeBoard>
  let turns: BoardTurns
  beforeEach(() => {
    vi.useFakeTimers()
    board = fakeBoard()
    turns = new BoardTurns({
      cardOf: (id) => (id === 't1' ? { url: 'http://b/d/w', name: 'Remy' } : null),
      post: board.post,
      lines: board.lines,
      setTimer: (fn, ms) => setTimeout(fn, ms),
      clearTimer: (h) => clearTimeout(h as ReturnType<typeof setTimeout>)
    })
  })
  afterEach(() => vi.useRealTimers())

  const settle = async (ms = 0): Promise<void> => {
    await vi.advanceTimersByTimeAsync(ms)
  }

  it('adds and holds the turn, marks its wait, and puts it up for review with the reply', async () => {
    turns.onActivity(act('thinking', { title: 'Sorting the board by activity' }))
    await settle(CLAIM_DELAY_MS)
    expect(board.doc.lines[0]).toMatchObject({ text: 'Sorting the board by activity', claim: 'Remy', via: 'cookrew', status: 'doing' })
    turns.onActivity(act('waiting'))
    await settle()
    expect(board.doc.lines[0].status).toBe('waiting')
    turns.onActivity(act('thinking'))
    await settle()
    expect(board.doc.lines[0].status).toBe('doing')
    turns.onActivity(act('replied', { reply: 'Sorted by the activity clock; 12/12 tests pass.\nMore.' }))
    await settle()
    expect(board.doc.lines[0]).toMatchObject({ status: 'review', claim: 'Remy', result: 'Sorted by the activity clock; 12/12 tests pass.' })
    // The person accepts it: done, in Remy's name.
    board.seed('L1', 'You: accept')
    expect(board.doc.lines[0]).toMatchObject({ status: 'done', doneBy: 'Remy', result: 'Sorted by the activity clock; 12/12 tests pass.' })
  })

  // Owner 12-08: lines an agent added stayed in progress for days when it never marked them done.
  it('puts a line the agent took over up for review too, never leaving it in progress', async () => {
    turns.onActivity(act('thinking'))
    await settle(CLAIM_DELAY_MS)
    board.seed('new', 'Remy: Sort the board by activity')
    turns.onActivity(act('replied', { reply: 'Sorted.' }))
    await settle()
    expect(board.doc.lines).toHaveLength(1)
    expect(board.doc.lines[0]).toMatchObject({ text: 'Sort the board by activity', status: 'review', result: 'Sorted.', via: null })
  })

  it('follows a rename in the middle of a turn: the line it moved to closes under the new name', async () => {
    turns.onActivity(act('thinking'))
    await settle(CLAIM_DELAY_MS)
    board.rename('Remy', 'Board Sorter')
    turns.renamed('t1', 'Board Sorter')
    turns.onActivity(act('replied', { reply: 'Sorted.' }))
    await settle()
    expect(board.doc.lines).toHaveLength(1)
    expect(board.doc.lines[0]).toMatchObject({ claim: 'Board Sorter', status: 'review', result: 'Sorted.' })
  })

  it('leaves the line of an earlier agent of the same name where it is', async () => {
    board.seed('new', 'Remy: what the agent before it did', { Remy: 'gone' })
    board.seed('L1', 'Remy: review done')
    turns.onActivity(act('thinking', { title: 'Sort the board' }))
    await settle(CLAIM_DELAY_MS)
    turns.onActivity(act('replied', { reply: 'Sorted.' }))
    await settle()
    expect(board.doc.lines.map((l) => [l.claimId, l.status, l.result])).toEqual([['gone', 'review', 'done'], ['t1', 'review', 'Sorted.']])
  })

  it('puts what a removed agent held up for review, where anyone can accept it', async () => {
    turns.onActivity(act('thinking', { title: 'Sort the board' }))
    await settle(CLAIM_DELAY_MS)
    board.seed('new', 'Remy: and the footer')
    board.seed('new', 'Remy: a second line of its own')
    turns.forget('t1')
    await settle()
    expect(board.doc.lines.map((l) => [l.claim, l.status])).toEqual([['Remy', 'review'], ['Remy', 'review']])
    board.seed('L1', 'Pike: accept')
    expect(board.doc.lines[0]).toMatchObject({ status: 'done', doneBy: 'Remy', note: 'accepted by Pike' })
    // The removal says no more, and no line is made of it.
    await settle(CLAIM_DELAY_MS)
    expect(board.doc.lines).toHaveLength(2)
  })

  it('puts what a removed agent was given and never began up for review too', async () => {
    board.seed('new', 'Remy: given to it at rest')
    turns.forget('t1')
    await settle()
    expect(board.doc.lines[0]).toMatchObject({ claim: 'Remy', status: 'review' })
  })

  it('leaves a short turn off the board', async () => {
    turns.onActivity(act('thinking'))
    await settle(5_000)
    turns.onActivity(act('replied', { reply: 'ok' }))
    await settle(CLAIM_DELAY_MS)
    expect(board.posts).toEqual([])
  })

  it('adopts the line an agent reported itself, marks its wait, and puts it up for review at the end', async () => {
    board.seed('new', 'Remy: My own line')
    turns.onActivity(act('thinking'))
    turns.onActivity(act('waiting'))
    await settle(CLAIM_DELAY_MS)
    expect(board.doc.lines).toHaveLength(1)
    expect(board.doc.lines[0].status).toBe('waiting')
    turns.onActivity(act('replied', { reply: 'done' }))
    await settle()
    expect(board.doc.lines[0]).toMatchObject({ status: 'review', result: 'done', via: null })
  })

  it('a line the agent finished itself stays done; every line it still holds goes for review', async () => {
    board.seed('new', 'Remy: First')
    board.seed('new', 'Remy: Second')
    board.seed('L1', 'Remy: done shipped')
    turns.onActivity(act('thinking'))
    await settle(CLAIM_DELAY_MS)
    turns.onActivity(act('replied', { reply: 'Both handled' }))
    await settle()
    expect(board.doc.lines.map((l) => l.status)).toEqual(['done', 'review'])
  })

  it('a new turn with nothing in progress takes back only its newest line for review', async () => {
    board.seed('new', 'Remy: Old task')
    board.seed('new', 'Remy: Latest task')
    board.seed('L1', 'Remy: review old')
    board.seed('L2', 'Remy: review latest')
    turns.onActivity(act('thinking'))
    await settle()
    expect(board.doc.lines.map((l) => l.status)).toEqual(['review', 'doing'])
  })

  it('its next turn takes its line back, and the cards it made go in the result', async () => {
    const wired: { id: string; kind: 'browser' | 'note'; name: string; url: string | null }[] = [{ id: 'old', kind: 'note', name: 'Plan', url: null }]
    const made = new BoardTurns({
      cardOf: () => ({ url: 'http://b/d/w', name: 'Remy' }),
      post: board.post,
      lines: board.lines,
      artifactsOf: () => wired,
      setTimer: (fn, ms) => setTimeout(fn, ms),
      clearTimer: (h) => clearTimeout(h as ReturnType<typeof setTimeout>)
    })
    board.seed('new', 'Remy: Ship the report')
    made.onActivity(act('thinking'))
    await settle(CLAIM_DELAY_MS)
    wired.push({ id: 'rep', kind: 'browser', name: 'Report', url: 'file:///tmp/report.html' })
    made.onActivity(act('replied', { reply: 'Report ready' }))
    await settle()
    expect(board.doc.lines[0]).toMatchObject({ status: 'review', artifacts: [{ id: 'rep', kind: 'browser', name: 'Report', url: 'file:///tmp/report.html' }] })
    made.onActivity(act('thinking'))
    await settle()
    expect(board.doc.lines[0]).toMatchObject({ status: 'doing' })
  })

  it('puts a line whose add was still in flight when the turn ended up for review, once', async () => {
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    const real = board.post.getMockImplementation()!
    board.post.mockImplementationOnce(async (u, op) => {
      await gate
      return real(u, op)
    })
    turns.onActivity(act('thinking'))
    await settle(CLAIM_DELAY_MS)
    turns.onActivity(act('replied', { reply: 'All done' }))
    release()
    await settle()
    expect(board.doc.lines[0]).toMatchObject({ status: 'review', result: 'All done' })
    expect(board.posts.filter((p) => p.includes('review'))).toHaveLength(1)
  })

  it('says a review again that the board did not take, and not over a turn begun since', async () => {
    const kept: { turns: readonly CarriedTurn[] } = { turns: [] }
    const real = board.post.getMockImplementation()!
    const world = (): BoardTurns => new BoardTurns({
      cardOf: () => ({ url: 'http://b/d/w', name: 'Remy' }),
      post: board.post,
      lines: board.lines,
      setTimer: (fn, ms) => setTimeout(fn, ms),
      clearTimer: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
      carry: { load: () => [], save: (turns) => void (kept.turns = turns) }
    })
    const one = world()
    one.onActivity(act('thinking'))
    await settle(CLAIM_DELAY_MS)
    let refuse: 'said' | 'cut' | null = 'said'
    board.post.mockImplementation(async (url, op) => {
      if (refuse === 'cut') throw new Error('ECONNRESET')
      return refuse ? { ok: false, msg: 'not now', line: null } : real(url, op)
    })
    one.onActivity(act('replied', { reply: 'Sorted.' }))
    await settle()
    refuse = 'cut'
    await settle(RECOVER_MS)
    expect(board.doc.lines[0].status).toBe('doing')
    expect(kept.turns).toHaveLength(1)
    refuse = null
    await settle(RECOVER_MS)
    expect(board.doc.lines[0]).toMatchObject({ status: 'review', result: 'Sorted.' })
    expect(kept.turns).toEqual([])

    // Refused, and the agent is at work again before it is said again: the line is that turn's.
    one.onActivity(act('thinking'))
    await settle(CLAIM_DELAY_MS)
    refuse = 'said'
    one.onActivity(act('replied', { reply: 'Half.' }))
    await settle()
    refuse = null
    one.onActivity(act('thinking'))
    await settle(RECOVER_MS * 2)
    expect(board.doc.lines[0].status).toBe('doing')
  })

  it('writes nothing for a card off the board, or a shell', async () => {
    turns.onActivity(act('thinking', { terminalId: 't2' }))
    turns.onActivity(act('thinking', { terminalId: 't1', agent: false }))
    await settle(CLAIM_DELAY_MS)
    expect(board.posts).toEqual([])
  })

  // The demo, 12-05: Remy and Pike, resumed after a restart and never opened,
  // were known only by detection, and got no line and no wait mark.
  it('keeps the line of a card known only by detection, once its end and wait hold', async () => {
    const m = { mirrorless: true as const }
    board.seed('new', 'Remy: Tests for wc-lite')
    turns.onActivity(act('thinking', m))
    await settle(CLAIM_DELAY_MS)
    turns.onActivity(act('waiting', m))
    await settle(SETTLE_MS)
    expect(board.doc.lines[0].status).toBe('waiting')
    turns.onActivity(act('thinking', m))
    await settle()
    expect(board.doc.lines[0].status).toBe('doing')
  })

  it('takes a detector that flaps for one turn, not two', async () => {
    const m = { mirrorless: true as const }
    turns.onActivity(act('thinking', { ...m, title: 'Writing the README' }))
    await settle(CLAIM_DELAY_MS)
    turns.onActivity(act('idle', m))
    await settle(SETTLE_MS / 2)
    turns.onActivity(act('thinking', m))
    await settle(SETTLE_MS)
    expect(board.doc.lines).toHaveLength(1)
    expect(board.doc.lines[0]).toMatchObject({ status: 'doing', via: 'cookrew' })
    turns.onActivity(act('replied', { ...m, reply: 'README written.' }))
    await settle(SETTLE_MS)
    expect(board.doc.lines[0]).toMatchObject({ status: 'review', result: 'README written.' })
  })

  it('keeps going when the board is down', async () => {
    const log = vi.fn()
    const down = new BoardTurns({
      cardOf: () => ({ url: 'http://b/d/w', name: 'Remy' }),
      post: async () => Promise.reject(new Error('ECONNREFUSED')),
      lines: async () => Promise.reject(new Error('ECONNREFUSED')),
      setTimer: (fn, ms) => setTimeout(fn, ms),
      clearTimer: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
      log
    })
    down.onActivity(act('thinking'))
    await settle(CLAIM_DELAY_MS)
    down.onActivity(act('replied'))
    await settle()
    expect(log).toHaveBeenCalledWith(expect.stringContaining('board unreachable'))
  })
})

// The app is replaced several times a day while the agents work on: a turn that ended in between
// was closed by nobody, and its line stayed in progress (measured 12-21 to 12-25, 4 of 47 updates).
describe('a turn that ends while the app is down', () => {
  let board: ReturnType<typeof fakeBoard>
  let kept: readonly CarriedTurn[]
  const carry: TurnCarry = { load: () => kept, save: (turns) => void (kept = turns) }
  beforeEach(() => {
    vi.useFakeTimers()
    board = fakeBoard()
    kept = []
  })
  afterEach(() => vi.useRealTimers())

  const settle = async (ms = 0): Promise<void> => {
    await vi.advanceTimersByTimeAsync(ms)
  }
  type Ended = (id: string, since: number) => { reply: string | null } | null
  const run = (ended: Ended = () => null, wired: { id: string; kind: 'note'; name: string; url: null }[] = []): BoardTurns =>
    new BoardTurns({
      cardOf: (id) => (id === 't1' ? { url: 'http://b/d/w', name: 'Remy' } : null),
      post: board.post,
      lines: board.lines,
      artifactsOf: () => wired,
      setTimer: (fn, ms) => setTimeout(fn, ms),
      clearTimer: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
      carry,
      ended
    })

  it('puts its line up for review at the next start, with the reply nobody heard', async () => {
    const before = run()
    before.onActivity(act('thinking'))
    await settle(CLAIM_DELAY_MS)
    before.stop()
    before.onActivity(act('idle')) // the teardown's word, not the turn's
    await settle()
    expect(board.doc.lines[0].status).toBe('doing')
    const ended = vi.fn<Ended>(() => ({ reply: 'Sorted.' }))
    run(ended).onActivity(act('replied')) // at rest from the first word on
    await settle(RECOVER_MS)
    expect(board.doc.lines[0]).toMatchObject({ claim: 'Remy', status: 'review', result: 'Sorted.' })
    expect(ended).toHaveBeenCalledWith('t1', expect.any(Number))
    expect(kept).toEqual([])
  })

  it('says so when no reply can be read, and waits while the end is not certain', async () => {
    const before = run()
    before.onActivity(act('thinking'))
    await settle(CLAIM_DELAY_MS)
    before.stop()
    let sure = false
    run(() => (sure ? { reply: null } : null))
    await settle(RECOVER_MS * 3)
    expect(board.doc.lines[0].status).toBe('doing')
    sure = true
    await settle(RECOVER_MS)
    expect(board.doc.lines[0]).toMatchObject({ status: 'review', result: ENDED_AWAY })
  })

  it('a detected end that had not settled when the app went down is closed by the next start', async () => {
    const before = run()
    before.onActivity(act('thinking', { mirrorless: true }))
    await settle(CLAIM_DELAY_MS)
    before.onActivity(act('idle', { mirrorless: true }))
    before.stop()
    vi.clearAllTimers() // the process is gone before SETTLE_MS
    run(() => ({ reply: 'Sorted.' }))
    await settle(RECOVER_MS)
    expect(board.doc.lines[0].status).toBe('review')
  })

  it('leaves a turn that goes on alone, and counts the cards it made on both sides of the restart', async () => {
    const wired: { id: string; kind: 'note'; name: string; url: null }[] = []
    const before = run(undefined, wired)
    before.onActivity(act('thinking'))
    await settle(CLAIM_DELAY_MS)
    wired.push({ id: 'n1', kind: 'note', name: 'Plan', url: null })
    before.stop()
    const ended = vi.fn<Ended>(() => ({ reply: 'wrong' }))
    const after = run(ended, wired)
    after.onActivity(act('thinking', { mirrorless: true }))
    await settle(RECOVER_MS * 2)
    expect(ended).not.toHaveBeenCalled()
    expect(board.doc.lines[0].status).toBe('doing')
    after.onActivity(act('replied', { reply: 'Sorted.' }))
    await settle()
    expect(board.doc.lines[0]).toMatchObject({ status: 'review', result: 'Sorted.', artifacts: [{ id: 'n1' }] })
    expect(kept).toEqual([])
  })

  it('stops looking after a while, and touches no line of an agent it did not see at work', async () => {
    board.seed('new', 'Remy: given to it, not begun')
    const ended = vi.fn<Ended>(() => null)
    run(ended)
    await settle(RECOVER_MS * 3)
    expect(ended).not.toHaveBeenCalled()
    kept = [{ id: 't1', since: 1, had: [] }]
    run(ended)
    await settle(RECOVER_MS * (RECOVER_LOOKS + 5))
    expect(ended).toHaveBeenCalledTimes(RECOVER_LOOKS)
    expect(board.doc.lines[0].status).toBe('doing')
  })

  it('is written to a file and read back; what is no turn in it is left out', () => {
    const file = path.join(mkdtempSync(path.join(tmpdir(), 'board-carry-')), 'board-turns.json')
    expect(carryFile(file).load()).toEqual([])
    carryFile(file).save([{ id: 't1', since: 5, had: ['n1'] }, { id: 7 } as never])
    expect(carryFile(file).load()).toEqual([{ id: 't1', since: 5, had: ['n1'] }])
  })
})

describe('whether a turn left open has ended', () => {
  const NOW = 1_800_000_000_000
  const SINCE = NOW - 60 * 60_000
  const rest: AwayFacts = { phase: 'idle', status: 'idle', paneAlive: true, keepsFile: true, last: undefined }
  const turn = (final: boolean, endedAt: number) => ({ final, endedAt, reply: 'Sorted.' })
  const ended = (over: Partial<AwayFacts>) => endedAway({ ...rest, ...over }, SINCE, NOW)

  it("is read off its own file first, whatever herdr says of a pane at rest", () => {
    expect(ended({ last: turn(true, NOW - 5_000) })).toEqual({ reply: 'Sorted.' })
    // herdr says idle of an agent whose turn wrote a line seconds ago (review of 2026-12-25).
    expect(ended({ last: turn(false, NOW - 5_000) })).toBeNull()
    expect(ended({ last: turn(false, NOW - OPEN_TURN_QUIET_MS) })).toEqual({ reply: null })
    // The file has not been read as far as that turn.
    expect(ended({ last: turn(true, SINCE - 1) })).toBeNull()
    expect(ended({ last: undefined })).toBeNull()
  })

  it("takes herdr's word where no file tells, and a pane that is gone for an end", () => {
    expect(ended({ keepsFile: false })).toEqual({ reply: null })
    expect(ended({ keepsFile: false, status: null })).toBeNull()
    expect(ended({ paneAlive: false, status: null, last: turn(false, NOW - 5_000) })).toEqual({ reply: null })
  })

  it('is no while it is seen at work or waiting', () => {
    for (const over of [{ phase: 'thinking' }, { phase: 'waiting' }, { status: 'working' }, { status: 'blocked' }] as Partial<AwayFacts>[]) {
      expect(ended({ ...over, last: turn(true, NOW) })).toBeNull()
    }
  })
})
