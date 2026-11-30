import { describe, expect, it } from 'vitest'
import { roomReplyOf } from '../src/main/room/room-ask'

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
