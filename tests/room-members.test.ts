import { describe, expect, it, vi } from 'vitest'
import { createRoomMembers, MEMBERS_CHECK_MS, MEMBERS_SHOW_MS } from '../src/main/room/room-members'

/**
 * WHO IS STILL IN THE ROOM (security review 2026-11-30): the list is read at
 * most every 30 s and shown from a copy at most 60 s old, but a read that
 * never answers cannot hold a request forever — after 3 s it is treated as
 * no list (fail closed), and the room's own reads still answer with the owner.
 * Membership is checked against the 30 s window, not the 60 s one it is shown for.
 */

const owner = (): string => 'drej'
const never = (): Promise<readonly string[] | null> => new Promise(() => undefined)

describe('a list that never answers', () => {
  it('is given up on after three seconds, and the room’s own reads still answer', async () => {
    vi.useFakeTimers()
    try {
      const members = createRoomMembers({ owner, guests: never, now: () => Date.now() })
      const reading = members.members()
      await vi.advanceTimersByTimeAsync(3_000)
      expect(await reading).toEqual([{ username: 'drej', role: 'owner' }])
    } finally {
      vi.useRealTimers()
    }
  })

  it('admits nobody while the list cannot be read', async () => {
    vi.useFakeTimers()
    try {
      const members = createRoomMembers({ owner, guests: never, now: () => Date.now() })
      const admitted = members.admits('mira', 'jti-1')
      await vi.advanceTimersByTimeAsync(3_000)
      expect(await admitted).toBe(false)
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('the windows', () => {
  it('admits on the 30 s window, though the list is shown for 60', async () => {
    let at = 1_000_000
    let guests: readonly string[] | null = ['mira']
    const members = createRoomMembers({ owner, guests: async () => guests, now: () => at })
    expect(await members.admits('mira', 'jti-1')).toBe(true)
    at += MEMBERS_SHOW_MS - 1
    expect(await members.admits('mira', 'jti-1')).toBe(true)
    // Past 30 s the list is read again before it admits; when the registry still lists her, she stays.
    at += MEMBERS_CHECK_MS
    expect(await members.admits('mira', 'jti-1')).toBe(true)
    expect(await members.members()).toContainEqual({ username: 'mira', role: 'guest' })
    // Taken off the list: no longer admitted, though the shown list is still recent enough to draw.
    guests = []
    at += MEMBERS_CHECK_MS + 1
    expect(await members.admits('mira', 'jti-1')).toBe(false)
  })
})
