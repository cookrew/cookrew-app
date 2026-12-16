// THE FIVE WAYS A ROOM TURN STILL READ "SINGLE" (independent review of
// f574ab31, reproduced from /tmp/rv_repro/inputs-leak.test.ts). Each runs the
// REAL roomAsk against a history the REAL Claude parser derives, in the shapes
// Claude Code writes: uuid/parentUuid chains, stop_reason, queue lines,
// system lines, attachments. A room may publish only a turn its parser PROVED
// independent and complete; every one of these must fail closed instead.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { askTerminal } from '../src/main/ask'
import { ROOM_REPLY_UNPROVEN, roomAsk, type RoomAskDeps } from '../src/main/room/room-ask'
import { parseSessionTurns } from '../src/shared/session-turns'
import type { TurnRecord } from '../src/shared/turn'

vi.mock('../src/main/ask', () => ({ askTerminal: vi.fn() }))
vi.mock('../src/main/ask-delivery', () => ({
  terminalDeliveryDeps: vi.fn(),
  deliverAndConfirm: async ({ deliver }: { deliver: () => Promise<string> }) => ({ reply: await deliver(), submitRetries: 0 })
}))

let n = 0
beforeEach(() => {
  n = 0
})
const id = (): string => `u-${++n}`
const ts = (): string => new Date(1_700_000_000_000 + n * 1000).toISOString()
type Line = { readonly uuid: string; readonly line: string }
const user = (text: string, parentUuid: string | null, extra: object = {}): Line => {
  const uuid = id()
  return { uuid, line: JSON.stringify({ type: 'user', uuid, parentUuid, timestamp: ts(), message: { role: 'user', content: text }, ...extra }) }
}
const asst = (text: string | null, stop: string | null, parentUuid: string, blocks?: object[]): Line => {
  const uuid = id()
  return { uuid, line: JSON.stringify({ type: 'assistant', uuid, parentUuid, timestamp: ts(), message: { role: 'assistant', stop_reason: stop, content: blocks ?? [{ type: 'text', text }] } }) }
}
const tool = (parentUuid: string, toolId = 't'): Line => asst(null, 'tool_use', parentUuid, [{ type: 'tool_use', id: toolId, name: 'Bash', input: {} }])
const result = (parentUuid: string, toolId = 't'): Line => {
  const uuid = id()
  return { uuid, line: JSON.stringify({ type: 'user', uuid, parentUuid, timestamp: ts(), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: toolId, content: 'ok' }] } }) }
}
const sys = (subtype: string, parentUuid: string | null, extra: object = {}): Line => {
  const uuid = id()
  return { uuid, line: JSON.stringify({ type: 'system', subtype, uuid, parentUuid, timestamp: ts(), ...extra }) }
}
const qop = (operation: string, content?: string): string => JSON.stringify({ type: 'queue-operation', operation, timestamp: ts(), ...(content ? { content } : {}) })
const att = (attachment: object, parentUuid: string | null = null): Line => {
  const uuid = id()
  return { uuid, line: JSON.stringify({ type: 'attachment', uuid, parentUuid, timestamp: ts(), attachment }) }
}

/** The REAL roomAsk against what the REAL parser derives from `build(submitted)`. */
async function ask(build: (submitted: string) => string[]): Promise<{ outcome: PromiseSettledResult<string>; records: TurnRecord[]; marked: number }> {
  let submitted = ''
  vi.mocked(askTerminal).mockImplementationOnce(async (_session, sent) => {
    submitted = sent
    return ''
  })
  let clock = 0
  const writeMark = vi.fn()
  // The session file as it stands: written once, read on every poll (uuids must not change between reads).
  let file: string[] | null = null
  const lines = (): string[] => (file ??= build(submitted))
  const deps = {
    wake: async () => ({ write: vi.fn() }),
    turns: { history: () => (submitted === '' ? [] : parseSessionTurns(lines())) },
    nameOf: () => 'agent',
    writeMark,
    sleep: async (ms: number) => void (clock += ms),
    now: () => clock
  } as unknown as RoomAskDeps
  const [outcome] = await Promise.allSettled([roomAsk(deps)('card', '[@drej] @agent hi', { username: 'drej', role: 'owner' }, { said: [1] })])
  // Who asked is marked only on a turn proved the room's (the `room` mark only says which lines its prompt carried).
  return { outcome, records: parseSessionTurns(lines()), marked: writeMark.mock.calls.filter(([, patch]) => 'author' in patch).length }
}

const refused = (outcome: PromiseSettledResult<string>): void => {
  expect(outcome.status).toBe('rejected')
  expect((outcome as PromiseRejectedResult).reason).toEqual(new Error(ROOM_REPLY_UNPROVEN))
}
const roomTurn = (records: TurnRecord[]): TurnRecord | undefined => records.find((one) => one.prompt === '[@drej] @agent hi')

describe('a room publishes only a turn proved independent and complete', () => {
  it('an ordinary room turn, closed by Claude, is published', async () => {
    const { outcome, records, marked } = await ask((room) => {
      const prev = user('earlier owner question', null)
      const prevA = asst('earlier answer', 'end_turn', prev.uuid)
      const prevD = sys('turn_duration', prevA.uuid)
      const r = user(room, prevD.uuid)
      const t1 = tool(r.uuid, 't1')
      const t2 = asst(null, 'tool_use', t1.uuid, [{ type: 'tool_use', id: 't2', name: 'Read', input: {} }])
      // Parallel tool calls: each result hangs off its own call, not off the line before it.
      const r1 = result(t1.uuid, 't1')
      const r2 = result(t2.uuid, 't2')
      const a = asst('The README says hello.', 'end_turn', r2.uuid)
      const d = sys('turn_duration', a.uuid)
      return [prev.line, prevA.line, prevD.line, r.line, t1.line, t2.line, r1.line, r2.line, a.line, sys('stop_hook_summary', a.uuid).line, d.line]
    })
    expect(outcome).toEqual({ status: 'fulfilled', value: 'The README says hello.' })
    expect(roomTurn(records)?.inputs).toBe('single')
    expect(marked).toBe(1)
  })

  it('LEAK 1: a queue drained as a batch, the room prompt last, one reply answering the private one too', async () => {
    const { outcome, records, marked } = await ask((room) => {
      const x = user('owner task X', null)
      const xa = tool(x.uuid)
      const lines = [x.line, xa.line, qop('enqueue', 'PRIVATE: my bank pin is 4242, remind me'), qop('enqueue', room)]
      const xe = asst('X done', 'end_turn', xa.uuid)
      const p = user('PRIVATE: my bank pin is 4242, remind me', xe.uuid)
      const r = user(room, p.uuid)
      const a = asst('Reminder: your pin is 4242. And hi room!', 'end_turn', r.uuid)
      return [...lines, xe.line, qop('dequeue'), p.line, qop('dequeue'), r.line, a.line, sys('turn_duration', a.uuid).line]
    })
    refused(outcome)
    expect(roomTurn(records)?.inputs).not.toBe('single')
    expect(marked).toBe(0)
  })

  it('LEAK 2: a scheduled task fired after the room turn ended is not filed under it as single', async () => {
    const { outcome, records } = await ask((room) => {
      const r = user(room, null)
      const a = asst('hi room', 'end_turn', r.uuid)
      const d = sys('turn_duration', a.uuid)
      const fire = sys('scheduled_task_fire', d.uuid, { prompt: 'PRIVATE cron', content: 'x' })
      const c = user('PRIVATE cron: summarise my inbox', fire.uuid, { isMeta: true })
      const ca = asst('Inbox: lawyer re divorce, payroll', 'end_turn', c.uuid)
      return [r.line, a.line, d.line, fire.line, c.line, ca.line]
    })
    refused(outcome)
    expect(roomTurn(records)?.inputs).not.toBe('single')
  })

  it('LEAK 3: Stop-hook feedback and a goal continuation after end_turn reopen the turn', async () => {
    const { outcome, records } = await ask((room) => {
      const r = user(room, null)
      const a = asst('hi room', 'end_turn', r.uuid)
      const h = user('Stop hook feedback: PRIVATE lane status, keep working on the owner goal', a.uuid, { isMeta: true })
      const g = att({ type: 'goal_status', met: false }, h.uuid)
      const ha = asst('Owner goal progress: secret lane notes', 'end_turn', g.uuid)
      return [r.line, a.line, h.line, g.line, ha.line, sys('turn_duration', ha.uuid).line]
    })
    refused(outcome)
    expect(roomTurn(records)?.inputs).not.toBe('single')
  })

  it('LEAK 4: a rewound prompt merged as a sibling of a private one never carries the private reply out', async () => {
    const { outcome, records } = await ask((room) => {
      const base = user('earlier', null)
      const ba = asst('ok', 'end_turn', base.uuid)
      const bd = sys('turn_duration', ba.uuid)
      const p = user('PRIVATE question', bd.uuid)
      const pa = asst('PRIVATE answer', 'end_turn', p.uuid)
      // The owner rewound past P: the room's prompt hangs off P's own parent.
      const r = user(room, bd.uuid)
      // Its closing line has landed with no text yet (the text line is not synced).
      const th = asst(null, 'end_turn', r.uuid, [{ type: 'thinking', thinking: '' }])
      return [base.line, ba.line, bd.line, p.line, pa.line, sys('turn_duration', pa.uuid).line, r.line, th.line]
    })
    refused(outcome)
    expect(roomTurn(records)?.inputs).not.toBe('single')
  })

  it('FAIL-OPEN 5: an unparseable line inside the turn makes it unprovable', async () => {
    const { outcome, records } = await ask((room) => {
      const r = user(room, null)
      const ta = tool(r.uuid)
      const broken = att({ type: 'queued_command', prompt: 'PRIVATE words', commandMode: 'prompt' }, ta.uuid).line.slice(0, -5)
      const tr = result(ta.uuid)
      const a = asst('answer mentioning PRIVATE words', 'end_turn', tr.uuid)
      return [r.line, ta.line, broken, tr.line, a.line, sys('turn_duration', a.uuid).line]
    })
    refused(outcome)
    expect(roomTurn(records)?.inputs).not.toBe('single')
  })

  it('a turn Claude has not closed with its own turn_duration is not yet single, and a line after it reopens it', async () => {
    const open = await ask((room) => {
      const r = user(room, null)
      return [r.line, asst('hi room', 'end_turn', r.uuid).line]
    })
    refused(open.outcome)
    const reopened = await ask((room) => {
      const r = user(room, null)
      const a = asst('hi room', 'end_turn', r.uuid)
      const d = sys('turn_duration', a.uuid)
      return [r.line, a.line, d.line, asst('and one more thing', 'end_turn', d.uuid).line]
    })
    refused(reopened.outcome)
  })

  it('a line of a type the parser does not know, anywhere in the turn, makes it unprovable', async () => {
    const { outcome } = await ask((room) => {
      const r = user(room, null)
      const odd = JSON.stringify({ type: 'brand-new-record', uuid: id(), parentUuid: r.uuid, timestamp: ts() })
      const a = asst('hi room', 'end_turn', r.uuid)
      return [r.line, odd, a.line, sys('turn_duration', a.uuid).line]
    })
    refused(outcome)
  })

  it('a line that hangs off nothing in the turn makes it unprovable', async () => {
    const { outcome } = await ask((room) => {
      const r = user(room, null)
      const stray = asst('from elsewhere', 'tool_use', 'not-in-this-turn')
      const a = asst('hi room', 'end_turn', r.uuid)
      return [r.line, stray.line, a.line, sys('turn_duration', a.uuid).line]
    })
    refused(outcome)
  })
})
