// PARKED ON ITS SUBAGENTS, AND THE CARD SAID WORKING (owner, 2026-12-02, from a
// phone: "有subagent但状态没识别对"). Relay had ended its turn and sat at an
// empty prompt while one background agent ran. Claude 2.1.332 draws its agents
// under the prompt and repaints the running one's clock every second:
//
//   ⏺ main
//   ◯ tdd-guide  … 5m 25s · ↓ 955.6k tokens
//
// The tracker ends a turn on a quiet screen, and that screen is never quiet:
// the turn it had opened 6.7 hours before was still open, herdr said `done`
// and Claude's own file had closed the turn. A working agent keeps its own
// word, so "waiting for 1 subagent" never showed.
//
// Claude's file closing the turn is the end; quiet is only how a screen is
// read when no file says so.
import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { TurnRecord } from '../src/shared/turn'
import { parseAgentGlance } from '../src/shared/turn'

const herdr = new Map<string, string>()
vi.mock('../src/main/herdr-agent-status', async (importOriginal) => {
  const real = await importOriginal<typeof import('../src/main/herdr-agent-status')>()
  return { ...real, agentStatus: (name: string) => herdr.get(name) ?? null }
})

const { TurnTracker } = await import('../src/main/turn-tracker')
type PtySession = import('../src/main/pty').PtySession

const CLAUDE = 'claude --permission-mode bypassPermissions'
const PROMPT = '再跑QA验证'
const REPLY = '我已要求改为无法证明安全时直接退回画面。'
const RULE = '─'.repeat(40)
const FOOT = '  ⏵⏵ bypass permissions on · ← 8 agents …'
const panel = (seconds: number): string => `  ⏺ main\n  ◯ tdd-guide  … 5m ${seconds}s · ↓ 955.${seconds % 10}k tokens`
const HEAD = '╭ Claude Code ╮'
const SPINNER = '✽ Harmonizing… (22s · ↓ 1.3k tokens)'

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
  /** The screen as it now stands, and the bytes that drew the change. */
  paint(screen: string, chunk: string): void {
    // The buffer is what was drawn, not the bytes that drew it: a spinner is painted over.
    this.screen = screen
    this.full = `${HEAD}\n${screen}`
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

/** The owner's prompt, and Claude at work on it. */
function ask(turns: InstanceType<typeof TurnTracker>, s: Session): number {
  const askedAt = Date.now()
  s.type(`${PROMPT}\r`)
  s.paint(`❯ ${PROMPT}\n${SPINNER}\n${RULE}\n❯ \n${RULE}\n${FOOT}`, `❯ ${PROMPT}\n${SPINNER}`)
  herdr.set(s.sessionName, 'working')
  expect(turns.phaseOf('t1')).toBe('thinking')
  return askedAt
}

const parkedScreen = (seconds: number): string => `❯ ${PROMPT}\n⏺ ${REPLY}\n${RULE}\n❯ \n${RULE}\n${FOOT}\n${panel(seconds)}`

/** Claude ends its turn with a subagent still out: its file closes the turn, herdr reads done. */
function park(turns: InstanceType<typeof TurnTracker>, s: Session, askedAt: number): void {
  s.paint(parkedScreen(0), `⏺ ${REPLY}\n${panel(0)}`)
  turns.replaceHistory('t1', [record(), record({ index: 2, uuid: 'u2', prompt: PROMPT, reply: REPLY, startedAt: askedAt, endedAt: Date.now(), seenAt: undefined })])
  herdr.set(s.sessionName, 'done')
}

/** The agents list repaints its clock once a second. */
function tick(s: Session, seconds: number, each: () => void = () => {}): void {
  for (let i = 1; i <= seconds; i += 1) {
    vi.advanceTimersByTime(1000)
    s.paint(parkedScreen(i), `◯ tdd-guide  … 5m ${i}s · ↓ 955.${i % 10}k tokens`)
    each()
  }
}

beforeEach(() => {
  vi.useFakeTimers()
  herdr.clear()
})
afterEach(() => vi.useRealTimers())

describe('an agent parked on its subagents, under a clock that never stops', () => {
  it('ends its turn once its own file has closed it', () => {
    const { turns, s } = card()
    const askedAt = ask(turns, s)
    vi.advanceTimersByTime(20_000)
    park(turns, s, askedAt)
    tick(s, 5)
    expect(turns.phaseOf('t1')).toBe('replied')
  })

  it('reads the reply its file holds, not the agents list', () => {
    const { turns, s } = card()
    const askedAt = ask(turns, s)
    vi.advanceTimersByTime(20_000)
    park(turns, s, askedAt)
    tick(s, 5)
    expect(turns.list().find((a) => a.terminalId === 't1')?.reply).toBe(REPLY)
  })

  it('stays ended while the clock runs on: the list is not the agent at work', () => {
    const { turns, s } = card()
    const askedAt = ask(turns, s)
    vi.advanceTimersByTime(20_000)
    park(turns, s, askedAt)
    tick(s, 5)
    const seen = new Set<string | undefined>()
    tick(s, 90, () => seen.add(turns.phaseOf('t1')))
    expect([...seen]).toEqual(['replied'])
  })

  it('stays ended while the owner types a draft and the whole list is redrawn under it', () => {
    const { turns, s } = card()
    const askedAt = ask(turns, s)
    vi.advanceTimersByTime(20_000)
    park(turns, s, askedAt)
    tick(s, 5)
    const seen = new Set<string | undefined>()
    let typed = ''
    for (const key of 'next please') {
      typed += key
      s.type(key)
      vi.advanceTimersByTime(300)
      s.paint(`❯ ${PROMPT}\n⏺ ${REPLY}\n${RULE}\n❯ ${typed}\n${RULE}\n${FOOT}\n${panel(7)}`, `❯ ${typed}\n${RULE}\n${FOOT}\n${panel(7)}`)
      vi.advanceTimersByTime(700)
      seen.add(turns.phaseOf('t1'))
    }
    expect([...seen]).toEqual(['replied'])
  })

  it('keeps working while a spinner still runs, whatever the file last said', () => {
    const { turns, s } = card()
    const askedAt = ask(turns, s)
    vi.advanceTimersByTime(20_000)
    turns.replaceHistory('t1', [record(), record({ index: 2, uuid: 'u2', prompt: PROMPT, reply: REPLY, startedAt: askedAt, endedAt: Date.now(), seenAt: undefined })])
    herdr.set(s.sessionName, 'done')
    for (let i = 1; i <= 8; i += 1) {
      vi.advanceTimersByTime(1000)
      s.paint(`❯ ${PROMPT}\n⏺ ${REPLY}\n${SPINNER}\n${RULE}\n❯ \n${RULE}\n${FOOT}\n${panel(i)}`, `◯ tdd-guide  … 5m ${i}s`)
      expect(turns.phaseOf('t1')).toBe('thinking')
    }
  })

  it('ends it though herdr still says working: herdr reads the parked agent as working too', () => {
    // The live screen of 2026-12-02 (Claude 2.1.332), herdr `working` throughout.
    const { turns, s } = card()
    const askedAt = ask(turns, s)
    vi.advanceTimersByTime(20_000)
    park(turns, s, askedAt)
    herdr.set(s.sessionName, 'working')
    const live = (i: number): string =>
      `⏺ ${REPLY}\n\n✻ Waiting for 1 background agent to finish\n\n${RULE}\n❯ \n${RULE}\n${FOOT}\n\n  ⏺ main\n  ◯ general-purpose  waiting on 1 shell · Sleep four minutes · since 7:52 AM\n  ◯ general-purpose  Calling time.sleep in python3                          2m ${i}s · ↓ 25.2k tokens`
    const seen = new Set<string | undefined>()
    for (let i = 1; i <= 30; i += 1) {
      vi.advanceTimersByTime(1000)
      s.paint(live(i), `◯ general-purpose  Calling time.sleep in python3                          2m ${i}s · ↓ 25.2k tokens`)
      if (i > 3) seen.add(turns.phaseOf('t1'))
    }
    expect([...seen]).toEqual(['replied'])
    expect(turns.list().find((a) => a.terminalId === 't1')?.reply).toBe(REPLY)
  })

  it('keeps working while herdr says so and a spinner runs', () => {
    const { turns, s } = card()
    const askedAt = ask(turns, s)
    vi.advanceTimersByTime(20_000)
    park(turns, s, askedAt)
    herdr.set(s.sessionName, 'working')
    for (let i = 1; i <= 8; i += 1) {
      vi.advanceTimersByTime(1000)
      s.paint(`❯ ${PROMPT}\n⏺ ${REPLY}\n${SPINNER}\n${RULE}\n❯ \n${RULE}\n${FOOT}\n${panel(i)}`, `◯ tdd-guide  … 5m ${i}s`)
      expect(turns.phaseOf('t1')).toBe('thinking')
    }
  })

  it('a closed turn OLDER than this one is not its end: the new prompt is not on file yet', () => {
    const { turns, s } = card()
    ask(turns, s)
    herdr.set(s.sessionName, 'done')
    // No spinner drawn yet, the list ticking: only the old record is on file.
    for (let i = 1; i <= 8; i += 1) {
      vi.advanceTimersByTime(1000)
      s.paint(`❯ ${PROMPT}\n${RULE}\n❯ \n${RULE}\n${FOOT}\n${panel(i)}`, `◯ tdd-guide  … 5m ${i}s`)
      expect(turns.phaseOf('t1')).toBe('thinking')
    }
  })

  it('a turn its file has not closed still waits for quiet', () => {
    const { turns, s } = card()
    const askedAt = ask(turns, s)
    vi.advanceTimersByTime(20_000)
    s.paint(parkedScreen(0), `⏺ ${REPLY}\n${panel(0)}`)
    turns.replaceHistory('t1', [record(), record({ index: 2, uuid: 'u2', prompt: PROMPT, reply: REPLY, startedAt: askedAt, endedAt: Date.now(), seenAt: undefined, final: false })])
    herdr.set(s.sessionName, 'done')
    tick(s, 8, () => expect(turns.phaseOf('t1')).toBe('thinking'))
  })
})

describe('the agents list under the prompt is not a reply', () => {
  it('the glance reads the reply above it', () => {
    const glance = parseAgentGlance(`⏺ ${REPLY}\n\n${RULE}\n❯ \n${RULE}\n${FOOT}\n\n${panel(25)}`)
    expect(glance.message).toBe(REPLY)
  })

  it('reads several agents, and a list scrolled to one of them', () => {
    const list = '  ◯ main\n  ⏺ tdd-guide  … 5m 25s · ↓ 955.6k tokens\n  ◯ code-reviewer  … 12s · ↓ 3.1k tokens'
    expect(parseAgentGlance(`⏺ ${REPLY}\n\n${RULE}\n❯ \n${RULE}\n${FOOT}\n${list}`).message).toBe(REPLY)
  })

  it('reads the rows of 2026-12-02: one waiting on a shell, one busy, neither with an ellipsis', () => {
    const list = '  ⏺ main\n  ◯ general-purpose  waiting on 1 shell · Sleep four minutes · since 7:52 AM\n  ◯ general-purpose  Calling time.sleep in python3                          2m 0s · ↓ 25.2k tokens'
    expect(parseAgentGlance(`⏺ ${REPLY}\n\n✻ Waiting for 1 background agent to finish\n\n❯\n\n${list}`).message).toBe(REPLY)
  })

  it('leaves a reply that only says "main" alone, and one followed by a tool call', () => {
    expect(parseAgentGlance('⏺ Bash(git status)\n⏺ main').message).toBe('main')
    expect(parseAgentGlance('⏺ main\n⏺ Bash(git status)').message).toBe('main')
  })
})
