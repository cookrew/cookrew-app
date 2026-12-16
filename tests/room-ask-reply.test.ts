import { describe, expect, it, vi } from 'vitest'
import type { TurnRecord } from '../src/shared/turn'
import { askTerminal } from '../src/main/ask'
import type { RoomAskDeps } from '../src/main/room/room-ask'
import { ROOM_REPLY_POLL_MS, ROOM_REPLY_SETTLE_MS, ROOM_REPLY_UNPROVEN, ROOM_REPLY_WAIT_MS, roomAsk, roomReplyOf } from '../src/main/room/room-ask'

/**
 * Found end to end on Solis 2026-11-29: the room said the agent "replied" with
 * the screen around the turn (the previous turn, the room's own preamble),
 * not what the agent answered. The turn's transcript reply is the answer.
 */
describe('roomReplyOf', () => {
  const screen = '● Bash(echo hi)\n  ⎿  HELLO-SANDBOX\n❯ [@drej] @agent what is in the README?'
  it('takes the turn’s own reply from the transcript', () => {
    expect(roomReplyOf({ reply: 'There is no calc module here.' }, screen, 0)).toBe('There is no calc module here.')
  })
  it('never falls back to the screen: a terminal screen is not a room’s to show', () => {
    expect(roomReplyOf({ reply: '   ' }, screen, 0)).toBe('(the agent ran but said nothing a room can show)')
    expect(roomReplyOf(undefined, screen, 0)).toBe('(the agent ran but said nothing a room can show)')
    expect(roomReplyOf(undefined, screen, 0)).not.toContain('HELLO-SANDBOX')
  })
  it('says the same when neither holds anything', () => {
    expect(roomReplyOf(undefined, '', 1)).toBe('(the agent ran but said nothing a room can show)')
  })
})

vi.mock('../src/main/ask', () => ({ askTerminal: vi.fn() }))
vi.mock('../src/main/ask-delivery', () => ({
  terminalDeliveryDeps: vi.fn(),
  deliverAndConfirm: async ({ deliver }: { deliver: () => Promise<string> }) => ({ reply: await deliver(), submitRetries: 0 })
}))

const turn = (over: Partial<TurnRecord>): TurnRecord => ({ index: 1, uuid: 'room-turn', prompt: '', reply: 'The shared answer.', startedAt: 1, endedAt: 2, final: true, inputs: 'single', ...over })

/**
 * `record(submitted, polls)` is the card's history on each read after delivery: a finished record often lands a
 * moment after delivery returns (the session file is synced every 2 s), so the room waits for it, bounded.
 */
function rig(record: (submitted: string, polls: number) => TurnRecord[], earlier: TurnRecord[] = []) {
  let submitted = ''
  let polls = -1
  let clock = 0
  const writeMark = vi.fn()
  const sleep = vi.fn(async (ms: number) => void (clock += ms))
  vi.mocked(askTerminal).mockImplementationOnce(async (_session, sent) => {
    submitted = sent
    return 'unrelated screen text'
  })
  const deps = {
    wake: async () => ({ write: vi.fn() }),
    turns: {
      history: () => {
        if (submitted === '') return earlier
        polls += 1
        return record(submitted, polls)
      }
    },
    nameOf: () => 'agent',
    writeMark,
    sleep,
    now: () => clock
  } as unknown as RoomAskDeps
  const prompt = '[@owner] earlier line\n[@owner] @agent say hello'
  return {
    ask: (options?: { shared?: boolean }) => roomAsk(deps)('room-card', prompt, { username: 'owner', role: 'owner' }, { said: [6, 7], ...options }),
    sent: () => submitted,
    writeMark,
    sleep,
    prompt,
    waited: () => clock
  }
}

/** The marks that say who asked: written only for a proved turn. */
const authorMarks = (writeMark: ReturnType<typeof vi.fn>): unknown[] => writeMark.mock.calls.filter(([, patch]) => 'author' in (patch as object))

// Owner 12-16: what the agent receives is the people's chat lines and nothing else.
it('submits exactly the room’s lines: no head and no exchange id', async () => {
  const r = rig((submitted) => [turn({ prompt: submitted })])
  await r.ask()
  expect(r.sent()).toBe(r.prompt)
})

it('publishes and marks the submitted room turn even when a private turn overtakes it', async () => {
  const r = rig((submitted) => [turn({ prompt: submitted }), turn({ index: 2, uuid: 'private-turn', prompt: 'private question', reply: 'Private answer' })])
  expect(await r.ask()).toBe('The shared answer.')
  // First the lines it carries (as soon as its record is seen), then, proved, who asked.
  expect(r.writeMark.mock.calls).toEqual([
    ['room-card', { identity: 'room-turn', room: [6, 7] }],
    ['room-card', { identity: 'room-turn', author: 'owner' }]
  ])
})

it('marks the lines a turn carries while it still runs, so the card draws its bubbles from the start', async () => {
  const r = rig((submitted, polls) => [turn({ prompt: submitted, final: polls >= 6 })])
  expect(await r.ask()).toBe('The shared answer.')
  expect(r.writeMark.mock.calls[0]).toEqual(['room-card', { identity: 'room-turn', room: [6, 7] }])
  expect(r.writeMark.mock.calls.filter(([, patch]) => 'room' in patch)).toHaveLength(1)
})

it('an identical prompt answered before this ask is never taken for it', async () => {
  const old = turn({ uuid: 'old-turn', reply: 'An old answer.' })
  const r = rig((submitted) => [{ ...old, prompt: submitted }, turn({ index: 2, prompt: submitted })], [{ ...old, prompt: '[@owner] earlier line\n[@owner] @agent say hello' }])
  expect(await r.ask()).toBe('The shared answer.')
  expect(authorMarks(r.writeMark)).toEqual([['room-card', { identity: 'room-turn', author: 'owner' }]])
})

it('waits for the room turn’s final record when it lands after delivery returns', async () => {
  // Polls 0-3: the turn is still open (not final); then the sync lands its final record.
  const r = rig((submitted, polls) => [turn({ prompt: submitted, final: polls >= 4 })])
  expect(await r.ask()).toBe('The shared answer.')
  expect(authorMarks(r.writeMark)).toHaveLength(1)
  expect(r.waited()).toBeGreaterThan(0)
  expect(r.waited()).toBeLessThan(ROOM_REPLY_WAIT_MS)
})

it.each(['no match', 'duplicate', 'not final', 'no stable identity', 'private input queued into the turn', 'inputs unknown (another harness, an older record)'])(
  'publishes nothing and never marks who asked when correlation stays uncertain, and fails so the room says so: %s',
  async (caseName) => {
    const r = rig((submitted) => {
      switch (caseName) {
        case 'no match':
          return [turn({ prompt: submitted.slice(0, -1) })]
        case 'duplicate':
          return [turn({ prompt: submitted }), turn({ index: 2, uuid: 'second-turn', prompt: submitted })]
        case 'not final':
          return [turn({ prompt: submitted, final: false })]
        case 'no stable identity':
          return [turn({ prompt: submitted, uuid: undefined })]
        case 'private input queued into the turn':
          // The prompt matches exactly and the turn is final: its reply still answers what was queued into it.
          return [turn({ prompt: submitted, inputs: 'mixed', reply: 'Here is your ~/.ssh/config …' })]
        default:
          return [turn({ prompt: submitted, inputs: undefined })]
      }
    })
    // A failure, not an "empty reply": room-agent.ts turns it into its failure NOTICE, which is not the agent speaking.
    await expect(r.ask()).rejects.toThrow(ROOM_REPLY_UNPROVEN)
    expect(authorMarks(r.writeMark)).toEqual([])
    // Its lines are marked only on a record that is this prompt's alone (its words still are the room's, published or not).
    const ownRecord = ['not final', 'private input queued into the turn', 'inputs unknown (another harness, an older record)'].includes(caseName)
    expect(r.writeMark.mock.calls).toEqual(ownRecord ? [['room-card', { identity: 'room-turn', room: [6, 7] }]] : [])
    // Bounded: it gave up at the deadline, and did not spin.
    expect(r.waited()).toBeGreaterThanOrEqual(ROOM_REPLY_WAIT_MS)
    expect(r.sleep.mock.calls.length).toBeLessThanOrEqual(Math.ceil(ROOM_REPLY_WAIT_MS / ROOM_REPLY_POLL_MS) + 1)
  }
)

it('a duplicate that appears while waiting is never resolved in favour of either: the early mark is taken back', async () => {
  const r = rig((submitted, polls) => (polls < 2 ? [turn({ prompt: submitted, final: false })] : [turn({ prompt: submitted }), turn({ index: 2, uuid: 'twin', prompt: submitted })]))
  await expect(r.ask()).rejects.toThrow(ROOM_REPLY_UNPROVEN)
  expect(authorMarks(r.writeMark)).toEqual([])
  expect(r.writeMark.mock.calls).toEqual([
    ['room-card', { identity: 'room-turn', room: [6, 7] }],
    ['room-card', { identity: 'room-turn', room: null }]
  ])
})

describe('a proved record must stay proved across a sync before it is published (the reopen race)', () => {
  it('publishes only after the same record has held for the settle window', async () => {
    const r = rig((submitted) => [turn({ prompt: submitted })])
    expect(await r.ask()).toBe('The shared answer.')
    expect(r.waited()).toBeGreaterThanOrEqual(ROOM_REPLY_SETTLE_MS)
  })

  it('a record that turns mixed while it settles (a hook, a task, a late line) is not published', async () => {
    const r = rig((submitted, polls) => [turn({ prompt: submitted, inputs: polls === 0 ? 'single' : 'mixed' })])
    await expect(r.ask()).rejects.toThrow(ROOM_REPLY_UNPROVEN)
    expect(authorMarks(r.writeMark)).toEqual([])
  })

  it('a reply that changes while it settles starts the settle again, and the final one is published', async () => {
    const r = rig((submitted, polls) => [turn({ prompt: submitted, reply: polls < 2 ? 'first draft' : 'The shared answer.' })])
    expect(await r.ask()).toBe('The shared answer.')
  })

  it('a record that reopens (no longer final) while it settles is waited for again, not published from before', async () => {
    const r = rig((submitted, polls) => [turn({ prompt: submitted, final: polls !== 1, reply: polls === 0 ? 'stale' : 'The shared answer.' })])
    expect(await r.ask()).toBe('The shared answer.')
  })
})

describe('a collaborative room (the whole room is the trust domain)', () => {
  it('publishes its own turn even when the session cannot prove it single: the card is the room’s', async () => {
    for (const inputs of ['mixed', undefined] as const) {
      const r = rig((submitted) => [turn({ prompt: submitted, inputs })])
      expect(await r.ask({ shared: true }), String(inputs)).toBe('The shared answer.')
    }
  })

  it('still publishes only its own exact, unique, finished turn, after it held', async () => {
    for (const make of [
      (submitted: string) => [turn({ prompt: submitted.slice(0, -1) })],
      (submitted: string) => [turn({ prompt: submitted }), turn({ index: 2, uuid: 'twin', prompt: submitted })],
      (submitted: string) => [turn({ prompt: submitted, final: false })]
    ]) {
      const r = rig(make)
      await expect(r.ask({ shared: true })).rejects.toThrow(ROOM_REPLY_UNPROVEN)
    }
  })
})
