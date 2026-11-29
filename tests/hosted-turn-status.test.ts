// A HOSTED AGENT'S TURN RUNS WHILE ITS HOST SAYS SO (owner, 2026-11-29). An
// Alma card read RESTING through a build: Alma polled BashOutput once a minute,
// nothing was drawn in between, and herdr's `working` holds a quiet turn for
// 60 s only (a guard against a stuck screen detector). The turn ended, and the
// host's screen has no spinner (on purpose, cli/cookrew-acp.mjs), so the
// output that followed could not open it again.
//
// For a hosted harness (harness-catalog · hosted) both words are the host's
// own: its transcript holds the turn open until it writes `end`, and it
// reports `working` to herdr itself. Together they hold the turn and reopen
// one that ended early. Either alone, and every other harness, as before.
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

const ALMA = 'cookrew-acp alma --resume mx01ixz2f9y87pn2m6t'
const PROMPT = '照这版更新workspace card，发布重启验证'

class Session extends EventEmitter {
  text = '\x1b[2mCookrew · Alma (Alma API) · /w\x1b[22m\n> '
  lastOut = Date.now()
  constructor(public command: string, public terminalId = 't1', public sessionName = `cookrew_${terminalId}`) {
    super()
  }
  fullText(): string {
    return this.text
  }
  viewportText(): string {
    return this.text
  }
  idleFor(): number {
    return Date.now() - this.lastOut
  }
  type(bytes: string): void {
    this.emit('input', bytes)
  }
  paint(chunk: string): void {
    this.text += `${chunk}\n`
    this.lastOut = Date.now()
    this.emit('data', chunk)
  }
}

const record = (over: Partial<TurnRecord> = {}): TurnRecord => ({ index: 1, prompt: PROMPT, reply: '', startedAt: 1, endedAt: 1, uuid: 'u1', ...over })

/** A card on a file-backed agent whose last turn its file has not closed. */
function card(command: string, last: TurnRecord = record()): { turns: InstanceType<typeof TurnTracker>; s: Session } {
  const turns = new TurnTracker(async () => null)
  const s = new Session(command)
  turns.track(s as unknown as PtySession, true)
  turns.setHistorySource('t1', 'file')
  turns.replaceHistory('t1', [last])
  return { turns, s }
}

/** The card's own prompt, as the host draws it. */
function ask(turns: InstanceType<typeof TurnTracker>, s: Session): void {
  s.type(`${PROMPT}\r`)
  s.paint(`\n❯ ${PROMPT}\n\x1b[2m… working (esc esc to stop)\x1b[22m`)
  herdr.set(s.sessionName, 'working')
  expect(turns.phaseOf('t1')).toBe('thinking')
}

/** One BashOutput poll of a build still running, then a minute of nothing. */
function buildPoll(s: Session): void {
  s.paint('⏺ BashOutput\n  ⎿ {"running":true,"exitCode":null}')
  vi.advanceTimersByTime(64_000)
}

beforeEach(() => {
  vi.useFakeTimers()
  herdr.clear()
})
afterEach(() => vi.useRealTimers())

describe('a hosted turn quiet past a minute', () => {
  it('stays working while its transcript is open and its host says working', () => {
    const { turns, s } = card(ALMA)
    ask(turns, s)
    vi.advanceTimersByTime(64_000)
    expect(turns.phaseOf('t1')).toBe('thinking')
    for (let i = 0; i < 4; i += 1) {
      buildPoll(s)
      expect(turns.phaseOf('t1')).toBe('thinking')
    }
  })

  it('ends once the host writes its end and says idle', () => {
    const { turns, s } = card(ALMA)
    ask(turns, s)
    buildPoll(s)
    turns.replaceHistory('t1', [record({ reply: '已发布', endedAt: 2, final: true })])
    herdr.set(s.sessionName, 'idle')
    s.paint('已发布\n> ')
    vi.advanceTimersByTime(4000)
    expect(turns.phaseOf('t1')).not.toBe('thinking')
  })

  it('still ends on quiet when the transcript closed the turn, whatever herdr still says', () => {
    const { turns, s } = card(ALMA, record({ final: true }))
    ask(turns, s)
    vi.advanceTimersByTime(64_000)
    expect(turns.phaseOf('t1')).not.toBe('thinking')
  })

  it('still ends on quiet when the host says idle over an open transcript (a host gone)', () => {
    const { turns, s } = card(ALMA)
    ask(turns, s)
    herdr.set(s.sessionName, 'idle')
    vi.advanceTimersByTime(4000)
    expect(turns.phaseOf('t1')).not.toBe('thinking')
  })

  it('gives up after half an hour of total silence (a host that died without a word)', () => {
    const { turns, s } = card(ALMA)
    ask(turns, s)
    vi.advanceTimersByTime(31 * 60_000)
    expect(turns.phaseOf('t1')).not.toBe('thinking')
  })

  it('changes nothing for a harness that is not hosted: a minute of quiet ends it', () => {
    const { turns, s } = card('claude --resume 0b5f')
    ask(turns, s)
    vi.advanceTimersByTime(64_000)
    expect(turns.phaseOf('t1')).not.toBe('thinking')
  })
})

describe('a hosted turn the card took for over', () => {
  it('opens again on the next output while the host still runs it', () => {
    const { turns, s } = card(ALMA)
    expect(turns.phaseOf('t1')).toBe('idle') // attached mid-turn, or rested early
    herdr.set(s.sessionName, 'working')
    s.paint('⏺ BashOutput')
    expect(turns.phaseOf('t1')).toBe('thinking')
  })

  it('opens a turn begun in the Alma app', () => {
    const { turns, s } = card(ALMA, record({ final: true }))
    turns.replaceHistory('t1', [record({ final: true }), record({ index: 2, uuid: 'u2', prompt: 'from the app' })])
    herdr.set(s.sessionName, 'working')
    s.paint('\n❯ from the app\n\x1b[2m… from Alma · working (esc esc to stop)\x1b[22m')
    expect(turns.phaseOf('t1')).toBe('thinking')
  })

  it('opens an app turn as itself, not as the card turn that ended minutes before', () => {
    const { turns, s } = card(ALMA, record({ prompt: 'first ask' }))
    const heard: Array<{ prompt: string | null; durationMs: number }> = []
    turns.on('turn', (turn: { prompt: string | null; durationMs: number }) => heard.push(turn))
    s.type('first ask\r')
    s.paint('\n❯ first ask\n\x1b[2m… working (esc esc to stop)\x1b[22m')
    herdr.set(s.sessionName, 'working')
    turns.replaceHistory('t1', [record({ prompt: 'first ask', reply: 'done', endedAt: 2, final: true })])
    herdr.set(s.sessionName, 'idle')
    s.paint('done\n> ')
    vi.advanceTimersByTime(4000)
    expect(turns.phaseOf('t1')).not.toBe('thinking')
    vi.advanceTimersByTime(10 * 60_000)
    const appStart = Date.now()
    turns.replaceHistory('t1', [
      record({ prompt: 'first ask', reply: 'done', endedAt: 2, final: true }),
      record({ index: 2, uuid: 'u2', prompt: 'from the app', startedAt: appStart, endedAt: appStart })
    ])
    s.paint('\n❯ from the app') // the host draws before its working report lands
    herdr.set(s.sessionName, 'working')
    s.paint('\x1b[2m… from Alma · working (esc esc to stop)\x1b[22m')
    expect(turns.phaseOf('t1')).toBe('thinking')
    expect(turns.list().find((a) => a.terminalId === 't1')?.prompt).toBe('from the app')
    turns.replaceHistory('t1', [
      record({ prompt: 'first ask', reply: 'done', endedAt: 2, final: true }),
      record({ index: 2, uuid: 'u2', prompt: 'from the app', reply: 'ok', startedAt: appStart, endedAt: appStart + 5000, final: true })
    ])
    herdr.set(s.sessionName, 'idle')
    s.paint('ok\n> ')
    vi.advanceTimersByTime(4000)
    expect(turns.phaseOf('t1')).not.toBe('thinking')
    expect(heard.every((turn) => turn.durationMs < 60_000)).toBe(true)
  })

  it('stays at rest on output once the host says idle', () => {
    const { turns, s } = card(ALMA)
    herdr.set(s.sessionName, 'idle')
    s.paint('> ')
    expect(turns.phaseOf('t1')).toBe('idle')
  })

  it('stays at rest on output once the transcript closed the turn', () => {
    const { turns, s } = card(ALMA, record({ final: true }))
    herdr.set(s.sessionName, 'working')
    s.paint('> ')
    expect(turns.phaseOf('t1')).not.toBe('thinking')
  })

  it('does not open for a harness that is not hosted', () => {
    const { turns, s } = card('claude --resume 0b5f')
    herdr.set(s.sessionName, 'working')
    s.paint('⏺ Bash')
    expect(turns.phaseOf('t1')).toBe('idle')
  })
})
