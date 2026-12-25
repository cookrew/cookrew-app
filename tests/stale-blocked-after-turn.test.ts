// NEEDS YOU AFTER A FINISHED TURN (owner, 2026-12-22, from a phone: "这是你自己的状态更新不及时吗").
// An agent asked one question mid-turn, was answered, worked on and finished with a plain reply.
// The second its file closed the turn, the card said NEEDS YOU, and the owner's next message was
// taken as a menu answer. herdr's detector stands down while Claude's hooks hold the pane; at the
// turn's release it fell back on the question it last saw, `blocked`. Claude's file had closed the
// turn and nothing on the screen asked anything: that `blocked` is stale.
// See postmortem/2026-12-22-needs-you-after-a-finished-turn.md.
import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { TurnRecord } from '../src/shared/turn'

const herdr = new Map<string, string>()
vi.mock('../src/main/herdr-agent-status', async (importOriginal) => {
  const real = await importOriginal<typeof import('../src/main/herdr-agent-status')>()
  return { ...real, agentStatus: (name: string) => herdr.get(name) ?? null }
})

const { TurnTracker } = await import('../src/main/turn-tracker')
type PtySession = import('../src/main/pty').PtySession

const CLAUDE = 'claude --permission-mode bypassPermissions'
const PROMPT = 'monitoring的AI数量和左下角胶囊里面数量不一致'
const REPLY = 'I pushed the fix to dev and CI is building it.'
const RULE = '─'.repeat(40)
const FOOT = '  ⏵⏵ bypass permissions on (shift+tab to cycle)'
const HEAD = '╭ Claude Code ╮'
const SPINNER = '✽ Harmonizing… (22s · ↓ 1.3k tokens · esc to interrupt)'
const MENU = [
  '────────────────────────────────────────',
  ' ☐ 胶囊口径',
  '胶囊该怎么数？',
  '❯ 1. 只数本工作区 (Recommended)',
  '  2. 胶囊=卡片的活跃数',
  '  3. 保持跨工作区，标清来源',
  '  4. Type something.',
  '────────────────────────────────────────',
  '  5. Chat about this',
  '',
  'Enter to select · ↑/↓ to navigate · Esc to cancel'
].join('\n')

class Session extends EventEmitter {
  full = HEAD
  screen = `${RULE}\n❯ \n${RULE}`
  lastOut = Date.now()
  constructor(public command: string, public terminalId = 't1', public sessionName = `cookrew_${terminalId}`) {
    super()
  }
  fullText(): string {
    return this.full
  }
  viewportText(): string {
    return this.screen
  }
  idleFor(): number {
    return Date.now() - this.lastOut
  }
  type(bytes: string): void {
    this.emit('input', bytes)
  }
  paint(screen: string, chunk: string): void {
    this.screen = screen
    this.full = `${this.full}\n${chunk}`
    this.lastOut = Date.now()
    this.emit('data', chunk)
  }
}

const record = (over: Partial<TurnRecord> = {}): TurnRecord => ({ index: 1, prompt: 'an older prompt', reply: 'an older reply', startedAt: 1, endedAt: 2, uuid: 'u1', final: true, seenAt: 3, ...over })

function card(): { turns: InstanceType<typeof TurnTracker>; s: Session } {
  const turns = new TurnTracker(async () => null)
  const s = new Session(CLAUDE)
  turns.track(s as unknown as PtySession, true)
  turns.setHistorySource('t1', 'file')
  turns.replaceHistory('t1', [record()])
  return { turns, s }
}

/** The prompt, a question asked and answered, more work, and a plain reply the file closes. */
function askAnswerFinish(turns: InstanceType<typeof TurnTracker>, s: Session): void {
  const askedAt = Date.now()
  s.type(`${PROMPT}\r`)
  s.paint(`❯ ${PROMPT}\n${SPINNER}\n${RULE}\n❯ \n${RULE}\n${FOOT}`, `❯ ${PROMPT}\n${SPINNER}`)
  herdr.set(s.sessionName, 'working')
  vi.advanceTimersByTime(20_000)
  // The question: herdr's detector reads it as blocked, and so does the tracker.
  s.paint(`❯ ${PROMPT}\n${MENU}`, MENU)
  herdr.set(s.sessionName, 'blocked')
  vi.advanceTimersByTime(3_000)
  expect(turns.phaseOf('t1')).toBe('waiting')
  // Answered: the hooks hold the pane again, and the work goes on.
  const work = Array.from({ length: 14 }, (_, i) => `⏺ Bash(go test ./app -run Case${i})\n  ⎿  ok  app ${i}.2s`).join('\n')
  s.paint(`❯ ${PROMPT}\n${work}\n${SPINNER}\n${RULE}\n❯ \n${RULE}\n${FOOT}`, `${work}\n${SPINNER}`)
  herdr.set(s.sessionName, 'working')
  vi.advanceTimersByTime(20_000)
  expect(turns.phaseOf('t1')).toBe('thinking')
  // The reply, the file closing the turn, and herdr back on the question it last saw.
  s.paint(`❯ ${PROMPT}\n⏺ ${REPLY}\n\n✻ Worked for 9m 51s\n\n${RULE}\n❯ \n${RULE}\n${FOOT}`, `⏺ ${REPLY}\n\n✻ Worked for 9m 51s`)
  turns.replaceHistory('t1', [record(), record({ index: 2, uuid: 'u2', prompt: PROMPT, reply: REPLY, startedAt: askedAt, endedAt: Date.now(), seenAt: undefined })])
  herdr.set(s.sessionName, 'blocked')
}

beforeEach(() => {
  vi.useFakeTimers()
  herdr.clear()
})
afterEach(() => vi.useRealTimers())

describe("herdr's blocked after the file closed the turn", () => {
  it('ends the turn replied, not waiting', () => {
    const { turns, s } = card()
    askAnswerFinish(turns, s)
    vi.advanceTimersByTime(10_000)
    expect(turns.phaseOf('t1')).toBe('replied')
  })

  it('does not reopen a replied turn as waiting when herdr says blocked again', () => {
    const { turns, s } = card()
    askAnswerFinish(turns, s)
    vi.advanceTimersByTime(10_000)
    turns.observeBackendPhase('t1', 'thinking')
    turns.observeBackendPhase('t1', 'waiting')
    expect(turns.phaseOf('t1')).toBe('replied')
  })

  it('still waits when a question is on the screen after a closed turn', () => {
    const { turns, s } = card()
    askAnswerFinish(turns, s)
    vi.advanceTimersByTime(10_000)
    s.paint(`❯ ${PROMPT}\n⏺ ${REPLY}\n${MENU}`, MENU)
    turns.observeBackendPhase('t1', 'thinking')
    turns.observeBackendPhase('t1', 'waiting')
    expect(turns.phaseOf('t1')).toBe('waiting')
  })
})

// A reply's own numbered line looks like a menu's row: "4. Yes, I installed it". The card asked
// for the person until somebody wrote to it (2026-12-25).
describe('a closing reply that reads like a menu', () => {
  const LISTED = 'Checked, in your order:\n\n1. Notes are kept.\n2. **Allow** lists were left alone.\n3. No build was started here, and nothing on this machine was restarted for it at any time.\n4. Yes, done.'
  /** As the pane shows it: marked down, indented, and wrapped at its width. */
  const SHOWN = '⏺ Checked, in your order:\n\n  1. Notes are kept.\n  2. Allow lists were left alone.\n  3. No build was started here, and nothing on this machine\n     was restarted for it at any time.\n  4. Yes, done.'
  const closed = (startedAt: number): TurnRecord => record({ index: 2, uuid: 'u2', prompt: PROMPT, reply: LISTED, startedAt, endedAt: Date.now(), seenAt: undefined })
  const finish = (s: Session): void => s.paint(`❯ ${PROMPT}\n${SHOWN}\n\n✻ Worked for 51s\n\n${RULE}\n❯ \n${RULE}\n${FOOT}`, `${SHOWN}\n\n✻ Worked for 51s`)
  function working(): ReturnType<typeof card> & { askedAt: number } {
    const made = card()
    const askedAt = Date.now()
    made.s.type(`${PROMPT}\r`)
    made.s.paint(`❯ ${PROMPT}\n${SPINNER}\n${RULE}\n❯ \n${RULE}\n${FOOT}`, `❯ ${PROMPT}\n${SPINNER}`)
    herdr.set(made.s.sessionName, 'working')
    vi.advanceTimersByTime(20_000)
    return { ...made, askedAt }
  }

  it.each(['done', 'blocked'])('rests replied, whatever herdr says: %s', (word) => {
    const { turns, s, askedAt } = working()
    finish(s)
    turns.replaceHistory('t1', [record(), closed(askedAt)])
    herdr.set(s.sessionName, word)
    vi.advanceTimersByTime(10_000)
    expect(turns.phaseOf('t1')).toBe('replied')
    turns.observeBackendPhase('t1', 'thinking')
    turns.observeBackendPhase('t1', 'waiting')
    expect(turns.phaseOf('t1')).toBe('replied')
  })

  it('rests replied when the file closes the turn after the screen went quiet', () => {
    const { turns, s, askedAt } = working()
    finish(s)
    herdr.set(s.sessionName, 'done')
    vi.advanceTimersByTime(10_000)
    turns.replaceHistory('t1', [record(), closed(askedAt)])
    vi.advanceTimersByTime(10_000)
    expect(turns.phaseOf('t1')).toBe('replied')
  })

  it.each(['done', 'blocked'])('never rings in the moment before the file closes the turn: %s', (word) => {
    const { turns, s, askedAt } = working()
    const phases: string[] = []
    turns.on('activity', (activity) => phases.push(activity.phase))
    finish(s)
    herdr.set(s.sessionName, word)
    vi.advanceTimersByTime(3_500)
    turns.replaceHistory('t1', [record(), closed(askedAt)])
    vi.advanceTimersByTime(5_000)
    expect(turns.phaseOf('t1')).toBe('replied')
    expect(phases).not.toContain('waiting')
  })

  it('does not wait for a file that never closes the turn', () => {
    const { turns, s } = working()
    finish(s)
    herdr.set(s.sessionName, 'done')
    vi.advanceTimersByTime(12_000)
    expect(turns.phaseOf('t1')).toBe('waiting')
  })

  it('still waits on a question the reply does not hold', () => {
    const { turns, s, askedAt } = working()
    finish(s)
    turns.replaceHistory('t1', [record(), closed(askedAt)])
    vi.advanceTimersByTime(10_000)
    s.paint(`❯ ${PROMPT}\n${SHOWN}\n\nDo you want to proceed?\n❯ 1. Yes\n  2. No`, 'Do you want to proceed?\n❯ 1. Yes\n  2. No')
    turns.observeBackendPhase('t1', 'thinking')
    turns.observeBackendPhase('t1', 'waiting')
    expect(turns.phaseOf('t1')).toBe('waiting')
  })
})

// Claude 2.1.358 at its usage limit: the file closes the turn as failed, and the notice under the box
// says when it goes on by itself, "· esc to cancel". The card said NEEDS YOU until then, with nothing
// to answer (the real Claude against a made-up service, 2026-12-25, at 140 columns and at a card's 43).
describe("Claude's notice that it goes on by itself after a usage limit", () => {
  const SAID = "You've hit your 5-hour limit · resets 10:34pm (Asia/Singapore)"
  const WIDE = `  ⎿  ${SAID}\n\n∷ Usage limit reached · set to continue automatically at 10:34pm\n${RULE}\n❯ \n${RULE}\n  ⚠ Usage limit reached · limit resets 10:34pm\n    Continuing automatically at 10:34pm · esc to cancel\n${FOOT}`
  const NARROW = `  ⎿  You've hit your 5-hour limit · resets\n     10:34pm (Asia/Singapore)\n\n∷ Usage limit reached · set to\n  continue automatically at 10:34pm\n${RULE}\n❯ \n${RULE}\n  ⚠ Usage limit reached · limit resets\n  10:34pm\n    Continuing automatically at 10:34pm ·\n    esc to cancel`
  const SHORTLY = `  ⎿  ${SAID}\n${RULE}\n❯ \n${RULE}\n  ⚠ Usage limit reached · limit resets\n  10:34pm\n    Continuing shortly · esc to cancel`

  it.each([['wide', WIDE], ['narrow', NARROW], ['once the reset has passed', SHORTLY]])('is no question: %s', (_name, shown) => {
    const { turns, s } = card()
    const phases: string[] = []
    turns.on('activity', (activity) => phases.push(activity.phase))
    const askedAt = Date.now()
    s.type(`${PROMPT}\r`)
    s.paint(`❯ ${PROMPT}\n${SPINNER}\n${RULE}\n❯ \n${RULE}\n${FOOT}`, `❯ ${PROMPT}\n${SPINNER}`)
    vi.advanceTimersByTime(5_000)
    herdr.set(s.sessionName, 'working')
    vi.advanceTimersByTime(5_000)
    s.paint(`❯ ${PROMPT}\n${shown}`, shown)
    s.full = `${HEAD}\n❯ ${PROMPT}\n${shown}` // the spinner is painted over
    herdr.set(s.sessionName, 'done')
    turns.replaceHistory('t1', [record(), record({ index: 2, uuid: 'u2', prompt: PROMPT, reply: SAID, outcome: 'failed', startedAt: askedAt, endedAt: Date.now(), seenAt: undefined })])
    vi.advanceTimersByTime(15_000)
    expect(turns.phaseOf('t1')).toBe('replied')
    expect(phases).not.toContain('waiting')
  })

  it("leaves a menu's own footer a question", () => {
    const { turns, s } = card()
    s.type(`${PROMPT}\r`)
    s.paint(`❯ ${PROMPT}\n${SPINNER}`, SPINNER)
    vi.advanceTimersByTime(5_000)
    s.paint(`❯ ${PROMPT}\n${MENU}`, MENU)
    vi.advanceTimersByTime(5_000)
    expect(turns.phaseOf('t1')).toBe('waiting')
  })
})
