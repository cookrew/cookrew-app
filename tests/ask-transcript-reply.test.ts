import { describe, expect, it } from 'vitest'
import { deliverAndConfirm, type DeliveryDeps } from '../src/main/ask-delivery'
import { promptMatches, stillWorkingLine, transcriptReply } from '../src/main/ask-transcript-reply'
import type { TurnRecord } from '../src/shared/turn'

// Live 2026-12-18: a blocking `cookrew ask` to a Telegram liaison ran seven
// minutes and the caller printed nothing it could use. The reply was the
// pane's screen diff, the tail of a redrawn TUI, while the transcript held
// the agent's real answer. The ask now answers from the turn its prompt started.

const SENT = '[from: GOAT Pay Dev] 请把下面这段原样发到群里：今天的发布已经完成，版本号 1.4.2。'

function turn(over: Partial<TurnRecord>): TurnRecord {
  return { index: 1, uuid: 'u1', prompt: SENT, reply: 'posted as #204540', startedAt: 1_000, endedAt: 2_000, final: true, ...over }
}

const observe = (count: () => number): DeliveryDeps => ({
  turnCountOf: count,
  capture: () => '',
  submit: () => undefined,
  settle: async () => undefined
})

describe('transcriptReply: the answer is the turn our prompt started', () => {
  it('finds our turn and skips a monitor turn that ended after it', () => {
    const history = [
      turn({ index: 1 }),
      turn({ index: 2, prompt: '<task-notification> sidebar changed', reply: 'nothing new', startedAt: 2_100, endedAt: 2_500 })
    ]
    expect(transcriptReply(history, SENT, 900)).toBe('posted as #204540')
  })

  it('ignores an older turn with the same words (a resend before this ask)', () => {
    expect(transcriptReply([turn({ startedAt: 1_000, endedAt: 2_000 })], SENT, 10_000)).toBeNull()
  })

  it('waits for a final record: a turn still running is not the answer', () => {
    expect(transcriptReply([turn({ final: false })], SENT, 900)).toBeNull()
  })

  it('an empty reply falls back (null), it is not an answer', () => {
    expect(transcriptReply([turn({ reply: '  ' })], SENT, 900)).toBeNull()
  })

  it('matches across rewrapped whitespace, and a harness-trimmed prompt', () => {
    expect(promptMatches(SENT.replace(/ /g, '\n  '), SENT)).toBe(true)
    expect(promptMatches(SENT.slice(0, 40), SENT)).toBe(true)
    expect(promptMatches('ok', SENT)).toBe(false)
  })
})

describe('deliverAndConfirm answers from the transcript, the screen only as fallback', () => {
  it('returns the transcript reply over a screen diff of TUI scraps', async () => {
    let turns = 4
    const since = Date.now()
    const result = await deliverAndConfirm({
      terminalId: 't1',
      agentName: 'eyeon-chat',
      prompt: SENT,
      deliver: async () => {
        turns += 1
        return '⏺ Bash(cookrew browser key "TG" Enter)\n  ⎿ Pressed Enter\n\n'
      },
      observe: observe(() => turns),
      history: () => [turn({ startedAt: since, endedAt: since + 10 })]
    })
    expect(result.reply).toBe('posted as #204540')
  })

  it('says so when the turn is still open: the screen is not an answer', async () => {
    let turns = 4
    const since = Date.now()
    const result = await deliverAndConfirm({
      terminalId: 't1',
      agentName: 'Builder',
      prompt: SENT,
      deliver: async () => {
        turns += 1
        return 'half a screen'
      },
      observe: observe(() => turns),
      history: () => [turn({ startedAt: since, endedAt: since + 10, final: undefined, reply: '' })]
    })
    expect(result.reply.split('\n')[0]).toBe('(Builder is still working: this is not its answer, only its screen so far)')
    expect(result.reply).toContain('half a screen')
    expect(stillWorkingLine([turn({ final: undefined })], SENT, 1_000, 'Builder', 1_000 + 11 * 60_000)).toContain('after 11 min')
  })

  it('keeps the screen diff when the agent has no transcript turn', async () => {
    let turns = 4
    const result = await deliverAndConfirm({
      terminalId: 't1',
      agentName: 'codex-pane',
      prompt: SENT,
      deliver: async () => {
        turns += 1
        return 'screen answer'
      },
      observe: observe(() => turns),
      history: () => []
    })
    expect(result.reply).toBe('screen answer')
  })
})

describe('a brief into a running turn is not reported dropped', () => {
  const quietBox = (midTurn: boolean): DeliveryDeps => ({
    turnCountOf: () => 7,
    midTurn: () => midTurn,
    capture: () => '> ',
    submit: () => undefined,
    settle: async () => undefined
  })
  const ask = (midTurn: boolean) =>
    deliverAndConfirm({ terminalId: 't1', agentName: 'GOAT Pay Dev', prompt: SENT, deliver: async () => '', observe: quietBox(midTurn) })

  it('mid-turn: unverifiable, and it says not to resend', async () => {
    await expect(ask(true)).rejects.toMatchObject({ outcome: 'unverifiable' })
    await expect(ask(true)).rejects.toThrow(/mid-turn.*do not resend/s)
  })

  it('idle: still dropped, the resend advice stands', async () => {
    await expect(ask(false)).rejects.toMatchObject({ outcome: 'dropped' })
  })
})
