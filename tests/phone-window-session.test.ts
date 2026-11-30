import { afterEach, describe, expect, it, vi } from 'vitest'
import { PhoneWindowSession, PHONE_SCREEN_JOIN_MS, PHONE_SCREEN_RECONNECT_MS } from '../src/main/phone-window-session'
import type { ViewerWho } from '../src/shared/remote-access'

const who: ViewerWho = { key: 'device:one', name: 'Phone', here: false }
const other: ViewerWho = { ...who, key: 'device:two' }
const ask = { workspace: 'ws', card: 'card', who, windowId: 41, app: 'Safari', viewport: { width: 400, height: 860, dpr: 3 } }
const phoneDisplay = { id: 47, x: -1200, y: 0, width: 1200, height: 2580 }

function bed() {
  vi.useFakeTimers()
  const restore = vi.fn(async () => undefined)
  const start = vi.fn(async () => phoneDisplay)
  const stop = vi.fn()
  const window = vi.fn(async () => ({ pid: 123, moveTo: async () => restore }))
  const authorized = vi.fn(async () => true)
  const session = new PhoneWindowSession({ display: { start, stop, held: () => phoneDisplay }, window })
  return { session, restore, start, stop, window, authorized }
}

afterEach(() => vi.useRealTimers())

describe('a phone screen belongs to one viewing session', () => {
  it('places the window before publishing the card and restores before removing its screen', async () => {
    const { session, restore, stop, authorized } = bed()
    const publish = vi.fn(() => 'opened')
    await expect(session.open(ask, authorized, publish)).resolves.toBe('opened')
    expect(publish).toHaveBeenCalledOnce()
    await session.end({ card: 'card', who })
    expect(restore).toHaveBeenCalledOnce()
    expect(restore.mock.invocationCallOrder[0]).toBeLessThan(stop.mock.invocationCallOrder[0])
  })

  it('a different card or phone cannot keep it open or end it', async () => {
    const { session, restore, authorized } = bed()
    await session.open(ask, authorized, () => 'opened')
    session.enter('card', other)
    session.enter('other', who)
    await session.end({ card: 'card', who: other })
    expect(restore).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(PHONE_SCREEN_JOIN_MS)
    expect(restore).toHaveBeenCalledOnce()
  })

  it('survives a brief reconnection, then restores on the last viewer leaving', async () => {
    const { session, restore, authorized } = bed()
    await session.open(ask, authorized, () => 'opened')
    const leave = session.enter('card', who)
    await vi.advanceTimersByTimeAsync(PHONE_SCREEN_JOIN_MS)
    expect(restore).not.toHaveBeenCalled()
    leave()
    await vi.advanceTimersByTimeAsync(PHONE_SCREEN_RECONNECT_MS - 1)
    const leaveAgain = session.enter('card', who)
    await vi.advanceTimersByTimeAsync(PHONE_SCREEN_RECONNECT_MS)
    expect(restore).not.toHaveBeenCalled()
    leaveAgain()
    await vi.advanceTimersByTimeAsync(PHONE_SCREEN_RECONNECT_MS)
    expect(restore).toHaveBeenCalledOnce()
  })

  it('does not replace a phone screen that is already in use', async () => {
    const { session, start, authorized } = bed()
    await session.open(ask, authorized, () => 'opened')
    await expect(session.open({ ...ask, who: other }, authorized, () => 'not opened')).rejects.toThrow('already in use')
    expect(start).toHaveBeenCalledOnce()
  })

  it('does not publish when authorization changes during window placement', async () => {
    const { session, authorized, restore, stop } = bed()
    authorized.mockResolvedValueOnce(true).mockResolvedValueOnce(true).mockResolvedValueOnce(false)
    const publish = vi.fn()
    await expect(session.open(ask, authorized, publish)).rejects.toThrow()
    expect(publish).not.toHaveBeenCalled()
    expect(restore).toHaveBeenCalledOnce()
    expect(stop).toHaveBeenCalledOnce()
  })

  it('cancels a pending setup and waits for its move to finish before restoring', async () => {
    const { session, window, restore, stop, authorized } = bed()
    let release = (_restore: typeof restore): void => undefined
    const moveTo = vi.fn(() => new Promise<typeof restore>((resolve) => { release = resolve }))
    window.mockResolvedValueOnce({ pid: 123, moveTo })
    const publish = vi.fn()
    const opening = session.open(ask, authorized, publish)
    const rejected = expect(opening).rejects.toThrow('no longer allowed')
    await vi.advanceTimersByTimeAsync(0)
    expect(moveTo).toHaveBeenCalledOnce()
    const ending = session.end({ workspace: ask.workspace })
    expect(stop).not.toHaveBeenCalled()
    release(restore)
    await Promise.all([rejected, ending])
    expect(restore).toHaveBeenCalledOnce()
    expect(publish).not.toHaveBeenCalled()
  })

  it('restores on failure to create the card, and stops even when restore fails', async () => {
    const { session, authorized, restore, stop } = bed()
    restore.mockRejectedValueOnce(new Error('Window is gone'))
    await expect(session.open(ask, authorized, () => { throw new Error('Card not made') })).rejects.toThrow('Card not made')
    expect(restore).toHaveBeenCalledOnce()
    expect(stop).toHaveBeenCalledOnce()
  })
})

describe('a phone screen is bound to the credential that opened it', () => {
  it('another credential of the same device does not own it, and a revoked one closes it', async () => {
    vi.useFakeTimers()
    const restore = vi.fn(async () => undefined)
    let active = true
    const owner: ViewerWho = { ...who, admission: 'hash-1' }
    const session = new PhoneWindowSession({
      display: { start: async () => phoneDisplay, stop: vi.fn(), held: () => phoneDisplay },
      window: async () => ({ pid: 123, moveTo: async () => restore }),
      viewerActive: () => active
    })
    await session.open({ ...ask, who: owner }, async () => true, () => 'opened')
    expect(session.owns('card', owner)).toBe(true)
    expect(session.owns('card', { ...owner, admission: 'hash-2' })).toBe(false)
    expect(session.reserves(41)).toBe(true)
    active = false
    expect(session.active('card')).toBe(false)
    await vi.advanceTimersByTimeAsync(0)
    expect(restore).toHaveBeenCalledOnce()
    expect(session.reserves(41)).toBe(false)
  })
})
