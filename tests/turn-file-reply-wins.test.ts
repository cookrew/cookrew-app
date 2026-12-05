// THE CARD SAYS WHAT CHAT SAYS (owner, 2026-12-04). A room's Claude card on a
// cloud sandbox: the face popover read "Thought for 4s (ctrl+o to expand)" and
// other screen rows where CHAT read the agent's clean reply. The turn ended on
// the screen (quiet, no spinner) a moment before Claude's session file closed
// it — the file syncs every 2 s — so the card's reply was the screen's, and
// nothing replaced it once the file's own record for that turn landed.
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
const PROMPT = 'who is in this room?'
const REPLY = 'This Room has two members: @anvztor (the owner) and @pseudoyu. @anvztor is speaking.'
const RULE = '─'.repeat(40)
const FOOT = '  ⏵⏵ bypass permissions on (shift+tab to cycle)'
const HEAD = '╭ Claude Code ╮'
const SPINNER = '✽ Harmonizing… (2s · ↓ 1.3k tokens)'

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
    this.full = `${HEAD}\n${screen}`
    this.lastOut = Date.now()
    this.emit('data', chunk)
  }
}

const record = (over: Partial<TurnRecord> = {}): TurnRecord => ({ index: 1, prompt: 'an older prompt', reply: 'an older reply', startedAt: 1, endedAt: 2, uuid: 'u1', final: true, seenAt: 3, ...over })

beforeEach(() => {
  vi.useFakeTimers()
  herdr.clear()
})
afterEach(() => vi.useRealTimers())

const replyOf = (turns: InstanceType<typeof TurnTracker>): string | null | undefined => turns.list().find((a) => a.terminalId === 't1')?.reply

describe('a turn the screen ended before its file did', () => {
  it('takes the reply its file holds once the file closes that turn', () => {
    const turns = new TurnTracker(async () => null)
    const s = new Session(CLAUDE)
    turns.track(s as unknown as PtySession, true)
    turns.setHistorySource('t1', 'file')
    turns.replaceHistory('t1', [record()])
    const askedAt = Date.now()
    s.type(`${PROMPT}\r`)
    s.paint(`❯ ${PROMPT}\n${SPINNER}\n${RULE}\n❯ \n${RULE}\n${FOOT}`, `❯ ${PROMPT}\n${SPINNER}`)
    herdr.set(s.sessionName, 'working')
    expect(turns.phaseOf('t1')).toBe('thinking')
    vi.advanceTimersByTime(3_000)
    // The screen as Claude leaves it: its thinking row, and the reply cut where the pane wrapped it.
    s.paint(`❯ ${PROMPT}\n  Thought for 4s (ctrl+o to expand)\n⏺ This Room has two members:\n${RULE}\n❯ \n${RULE}\n${FOOT}`, '  Thought for 4s (ctrl+o to expand)\n⏺ This Room has two members:')
    herdr.set(s.sessionName, 'done')
    vi.advanceTimersByTime(10_000)
    expect(turns.phaseOf('t1')).toBe('replied')
    expect(replyOf(turns)).not.toBe(REPLY)
    // Two seconds on, the session file closes the turn.
    turns.replaceHistory('t1', [record(), record({ index: 2, uuid: 'u2', prompt: PROMPT, reply: REPLY, startedAt: askedAt, endedAt: Date.now(), seenAt: undefined })])
    expect(replyOf(turns)).toBe(REPLY)
    expect(turns.phaseOf('t1')).toBe('replied')
  })

  it('keeps its own words when the file’s newest record is an older turn', () => {
    const turns = new TurnTracker(async () => null)
    const s = new Session(CLAUDE)
    turns.track(s as unknown as PtySession, true)
    turns.setHistorySource('t1', 'file')
    turns.replaceHistory('t1', [record()])
    s.type(`${PROMPT}\r`)
    s.paint(`❯ ${PROMPT}\n${SPINNER}\n${RULE}\n❯ \n${RULE}\n${FOOT}`, `❯ ${PROMPT}\n${SPINNER}`)
    vi.advanceTimersByTime(3_000)
    s.paint(`❯ ${PROMPT}\n⏺ ${REPLY}\n${RULE}\n❯ \n${RULE}\n${FOOT}`, `⏺ ${REPLY}`)
    herdr.set(s.sessionName, 'done')
    vi.advanceTimersByTime(10_000)
    expect(turns.phaseOf('t1')).toBe('replied')
    const screenWords = replyOf(turns)
    expect(screenWords).toContain(REPLY)
    turns.replaceHistory('t1', [record({ seenAt: undefined })])
    expect(replyOf(turns)).toBe(screenWords)
  })
})
