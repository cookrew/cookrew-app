import { readFileSync } from 'node:fs'
import { PassThrough } from 'node:stream'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LEASH_DRAIN_MS, holdLeash } from '../src/main/daemon/leash'

// THE LEASH (daemon/leash.ts): cookrewd's stdin, held by the app that launched
// it. When the app quits (Daemon.Stop) or crashes, the daemon QUITS — the drain
// that closes the cards' Chrome — and exits after LEASH_DRAIN_MS at most. It
// used to exit outright, and every card's Chrome went on under launchd
// (2026-12-03: 30 left by the e2e runs, 2.46 GB).

function leashed() {
  const stdin = new PassThrough()
  const exit = vi.fn()
  const quit = vi.fn()
  const leash = holdLeash(stdin, exit)
  // Registered after the leash's own listener, so it settles once the leash has heard the end.
  const ended = new Promise<void>((resolve) => stdin.once('end', () => resolve()))
  const drop = async (): Promise<void> => {
    stdin.end()
    await ended
  }
  return { stdin, exit, quit, leash, drop }
}

describe('the leash', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('quits when it drops, and does not exit before the drain has had its time', async () => {
    const { exit, quit, leash, drop } = leashed()
    leash.quitWith(quit)
    await drop()
    expect(quit).toHaveBeenCalledOnce()
    vi.advanceTimersByTime(LEASH_DRAIN_MS - 1)
    expect(exit).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(exit).toHaveBeenCalledOnce()
    expect(exit).toHaveBeenCalledWith(0)
  })

  it('a leash that dropped while main was loading quits once main can', async () => {
    const { exit, quit, leash, drop } = leashed()
    await drop()
    expect(quit).not.toHaveBeenCalled()
    leash.quitWith(quit)
    expect(quit).toHaveBeenCalledOnce()
    // The bound runs from the drop, not from the quit.
    vi.advanceTimersByTime(LEASH_DRAIN_MS)
    expect(exit).toHaveBeenCalledOnce()
  })

  it('quits and exits once, however it ends', async () => {
    const { stdin, exit, quit, leash, drop } = leashed()
    leash.quitWith(quit)
    await drop()
    stdin.emit('error', new Error('read EPIPE'))
    vi.advanceTimersByTime(LEASH_DRAIN_MS * 2)
    expect(quit).toHaveBeenCalledOnce()
    expect(exit).toHaveBeenCalledOnce()
  })

  it('does nothing while it holds', () => {
    const { exit, quit, leash } = leashed()
    leash.quitWith(quit)
    vi.advanceTimersByTime(LEASH_DRAIN_MS * 4)
    expect(quit).not.toHaveBeenCalled()
    expect(exit).not.toHaveBeenCalled()
  })

  it('a quit that throws is still bounded', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const { exit, leash, drop } = leashed()
    leash.quitWith(() => {
      throw new Error('before-quit threw')
    })
    await drop()
    vi.advanceTimersByTime(LEASH_DRAIN_MS)
    expect(exit).toHaveBeenCalledWith(0)
    expect(logged).toHaveBeenCalled()
    logged.mockRestore()
  })

  it('is what cookrewd holds, and it quits the app rather than exiting', () => {
    const entry = readFileSync(fileURLToPath(new URL('../src/main/daemon/entry.ts', import.meta.url)), 'utf8')
    expect(entry).toMatch(/holdLeash\(process\.stdin\)/)
    expect(entry).toMatch(/leash\.quitWith\(\(\) => shim\.app\.quit\(\)\)/)
    expect(entry).not.toMatch(/stdin\.on\('end'/)
  })
})
