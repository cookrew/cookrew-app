import { spawn, type ChildProcess } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it, vi } from 'vitest'

// A CHROME STILL RUNNING WHEN THIS PROCESS ENDS (headless-chrome.ts ·
// trackChrome): the quit closes each card's Chrome, and whatever ends the
// process before that is done kills the rest on the way out, rather than
// leaving them under launchd (2026-12-03: 30 left by the e2e runs, 2.46 GB).

function exited(proc: ChildProcess): Promise<string | null> {
  return new Promise((resolve) => proc.once('exit', (_code, signal) => resolve(signal)))
}

describe('a Chrome still running when the process ends', () => {
  it('is killed on the way out, by the one handler the first Chrome arms', async () => {
    vi.resetModules()
    const before = process.listenerCount('exit')
    const { trackChrome } = await import('../src/main/headless-chrome')
    const a = spawn('/bin/sleep', ['30'], { stdio: 'ignore' })
    const b = spawn('/bin/sleep', ['30'], { stdio: 'ignore' })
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
    const proc = spawn('/usr/bin/true', [], { stdio: 'ignore' })
    trackChrome(proc)
    await exited(proc)
    expect(killRunningChromes()).toEqual([])
  })

  it('is held from the moment a card starts its Chrome', () => {
    const source = readFileSync(fileURLToPath(new URL('../src/main/headless-chrome.ts', import.meta.url)), 'utf8')
    expect(source).toMatch(/this\.proc = spawn\(launch\.command, launch\.args, \{ stdio: 'ignore' \}\)\s*\n\s*trackChrome\(this\.proc\)/)
  })
})
