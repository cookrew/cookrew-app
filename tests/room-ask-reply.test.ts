import { describe, expect, it, vi } from 'vitest'
import type { TurnRecord } from '../src/shared/turn'
import { askTerminal } from '../src/main/ask'
import type { RoomAskDeps } from '../src/main/room/room-ask'
import { ROOM_REPLY_POLL_MS, ROOM_REPLY_UNPROVEN, ROOM_REPLY_WAIT_MS, roomAsk, roomReplyOf } from '../src/main/room/room-ask'

/**
 * Found end to end on Solis 2026-11-29: the room said the agent "replied" with
 * the screen around the turn (the previous turn, the room's own preamble),
 * not what the agent answered. The turn's transcript reply is the answer.
 */
describe('roomReplyOf', () => {
  const screen = '● Bash(echo hi)\n  ⎿  HELLO-SANDBOX\n❯ Room chat on this sandbox (its members wrote these lines'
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
function rig(record: (submitted: string, polls: number) => TurnRecord[]) {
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
        if (submitted === '') return []
        polls += 1
        return record(submitted, polls)
      }
    },
    nameOf: () => 'agent',
    writeMark,
    sleep,
    now: () => clock
  } as unknown as RoomAskDeps
  const prompt = 'Room chat\n[@owner] @agent say hello'
  return { ask: () => roomAsk(deps)('room-card', prompt, { username: 'owner', role: 'owner' }), writeMark, sleep, prompt, waited: () => clock }
}

it('publishes and marks the submitted room turn even when a private turn overtakes it', async () => {
  const r = rig((submitted) => [turn({ prompt: submitted }), turn({ index: 2, uuid: 'private-turn', prompt: 'private question', reply: 'Private answer' })])
  expect(await r.ask()).toBe('The shared answer.')
  expect(r.writeMark.mock.calls).toEqual([['room-card', { identity: 'room-turn', author: 'owner' }]])
})

it('waits for the room turn’s final record when it lands after delivery returns', async () => {
  // Polls 0-3: the turn is still open (not final); then the sync lands its final record.
  const r = rig((submitted, polls) => [turn({ prompt: submitted, final: polls >= 4 })])
  expect(await r.ask()).toBe('The shared answer.')
  expect(r.writeMark).toHaveBeenCalledTimes(1)
  expect(r.waited()).toBeGreaterThan(0)
  expect(r.waited()).toBeLessThan(ROOM_REPLY_WAIT_MS)
})

it.each(['no match', 'duplicate', 'not final', 'no stable identity', 'repeated private text', 'private input queued into the turn', 'inputs unknown (another harness, an older record)'])(
  'publishes and marks nothing when correlation stays uncertain, and fails so the room says so: %s',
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
        case 'inputs unknown (another harness, an older record)':
          return [turn({ prompt: submitted, inputs: undefined })]
        default:
          return [turn({ prompt: 'Room chat\n[@owner] @agent say hello', reply: 'Private answer' })]
      }
    })
    // A failure, not an "empty reply": room-agent.ts turns it into its failure NOTICE, which is not the agent speaking.
    await expect(r.ask()).rejects.toThrow(ROOM_REPLY_UNPROVEN)
    expect(r.writeMark).not.toHaveBeenCalled()
    // Bounded: it gave up at the deadline, and did not spin.
    expect(r.waited()).toBeGreaterThanOrEqual(ROOM_REPLY_WAIT_MS)
    expect(r.sleep.mock.calls.length).toBeLessThanOrEqual(Math.ceil(ROOM_REPLY_WAIT_MS / ROOM_REPLY_POLL_MS) + 1)
  }
)

it('a duplicate that appears while waiting is never resolved in favour of either', async () => {
  const r = rig((submitted, polls) => (polls < 2 ? [turn({ prompt: submitted, final: false })] : [turn({ prompt: submitted }), turn({ index: 2, uuid: 'twin', prompt: submitted })]))
  await expect(r.ask()).rejects.toThrow(ROOM_REPLY_UNPROVEN)
  expect(r.writeMark).not.toHaveBeenCalled()
})
