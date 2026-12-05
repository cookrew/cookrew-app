import { spawn, type ChildProcess } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it, vi } from 'vitest'

// A CHROME STILL RUNNING WHEN THIS PROCESS ENDS (headless-chrome.ts ·
// trackChrome): the quit closes each card's Chrome, and whatever ends the
// process before that is done kills the rest on the way out, rather than
// leaving them under launchd (2026-12-03: 30 left by the e2e runs, 2.46 GB).
// A Chrome leads its own process group, and its helpers go with it: in the full
// gate at load ~100 a network service outlived its browser by more than 5 s.

function exited(proc: ChildProcess): Promise<string | null> {
  return new Promise((resolve) => proc.once('exit', (_code, signal) => resolve(signal)))
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

/** A group leader (as a card's Chrome is, spawned detached) with a helper in its group; the helper's pid. */
async function leaderWithHelper(): Promise<{ leader: ChildProcess; helper: number }> {
  const leader = spawn('/bin/sh', ['-c', 'sleep 30 & echo $!; wait'], { stdio: ['ignore', 'pipe', 'ignore'], detached: true })
  const helper = await new Promise<number>((resolve) => leader.stdout!.once('data', (chunk) => resolve(Number(String(chunk).trim()))))
  return { leader, helper }
}

/**
 * A stand-in Chrome: this same node, idle until killed. A real program on
 * every OS, where /bin/sleep is not (Windows has no /bin).
 */
function idle(): ChildProcess {
  return spawn(process.execPath, ['-e', 'setTimeout(() => {}, 30_000)'], { stdio: 'ignore' })
}

/** Process groups are POSIX: on Windows a Chrome is started in none (ownGroup false), so it has no group to take. */
const groupsOnly = describe.skipIf(process.platform === 'win32')

async function gone(pid: number): Promise<boolean> {
  for (let i = 0; i < 40 && alive(pid); i++) await new Promise((r) => setTimeout(r, 50))
  return !alive(pid)
}

describe('a Chrome still running when the process ends', () => {
  it('is killed on the way out, by the one handler the first Chrome arms', async () => {
    vi.resetModules()
    const before = process.listenerCount('exit')
    const { trackChrome } = await import('../src/main/headless-chrome')
    const a = idle()
    const b = idle()
    trackChrome(a)
    trackChrome(b)
    const added = process.listeners('exit').slice(before)
    expect(added).toHaveLength(1)
    const gone = Promise.all([exited(a), exited(b)])
    ;(added[0] as () => void)()
    expect(await gone).toEqual(['SIGKILL', 'SIGKILL'])
  })

  it('never signals a Chrome it has seen exit', async () => {
    const { trackChrome, killRunningChromes } = await import('../src/main/headless-chrome')
    const proc = spawn(process.execPath, ['-e', ''], { stdio: 'ignore' })
    trackChrome(proc)
    await exited(proc)
    expect(killRunningChromes()).toEqual([])
  })

  groupsOnly('with its own process group', () => {
    it('takes a Chrome\'s helpers with it on the way out', async () => {
      const { trackChrome, killRunningChromes } = await import('../src/main/headless-chrome')
      const { leader, helper } = await leaderWithHelper()
      trackChrome(leader, true)
      const leaderGone = exited(leader)
      expect(killRunningChromes()).toEqual([leader.pid])
      expect(await leaderGone).toBe('SIGKILL')
      expect(await gone(helper)).toBe(true)
    })

    it('kills the helpers a browser leaves behind when it exits', async () => {
      const { trackChrome } = await import('../src/main/headless-chrome')
      const { leader, helper } = await leaderWithHelper()
      trackChrome(leader, true)
      // The browser goes alone (as a SIGTERM in stop does); its helper is still there.
      leader.kill('SIGKILL')
      await exited(leader)
      expect(await gone(helper)).toBe(true)
    })
  })

  it('is held from the moment a card starts its Chrome, in its own group', () => {
    const source = readFileSync(fileURLToPath(new URL('../src/main/headless-chrome.ts', import.meta.url)), 'utf8')
    expect(source).toMatch(
      /this\.proc = spawn\(launch\.command, launch\.args, \{ stdio: 'ignore', detached: ownGroup \}\)\s*\n\s*trackChrome\(this\.proc, ownGroup\)/
    )
  })
})
