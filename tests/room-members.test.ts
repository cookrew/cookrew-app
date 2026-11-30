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

describe('a change’s fresh read (confirmWrite) is shared, never stale', () => {
  it('reuses a read that started at or after the body arrived, and shares one in flight', async () => {
    let clock = 10_000
    const guests = vi.fn(async () => ['mira'] as readonly string[])
    const members = createRoomMembers({ owner, guests, now: () => clock })
    const after = members.readMark()
    const [a, b] = await Promise.all([members.confirmWrite('mira', after), members.confirmWrite('mira', after)])
    expect([a, b]).toEqual(['in', 'in'])
    expect(guests).toHaveBeenCalledTimes(1)
    clock += 500
    // A POST whose body arrived before that read started may use it; one whose body arrived after it may not.
    expect(await members.confirmWrite('mira', after)).toBe('in')
    expect(guests).toHaveBeenCalledTimes(1)
    expect(await members.confirmWrite('mira', members.readMark())).toBe('in')
    expect(guests).toHaveBeenCalledTimes(2)
  })

  it('never answers from a read that started before the body arrived', async () => {
    let clock = 10_000
    let release: (list: readonly string[]) => void = () => undefined
    const guests = vi.fn().mockImplementationOnce(() => new Promise<readonly string[]>((resolve) => (release = resolve))).mockResolvedValue([])
    const members = createRoomMembers({ owner, guests, now: () => clock })
    // A read already in flight (started for another request) says mira is in...
    void members.refresh()
    clock += 100
    const confirmed = members.confirmWrite('mira', members.readMark())
    release(['mira'])
    // ...but she was removed before this body arrived: only a read started after it counts.
    expect(await confirmed).toBe('out')
    expect(guests).toHaveBeenCalledTimes(2)
  })
})
