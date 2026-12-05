// EVERY CHROME THIS REPOSITORY STARTS ASKS ABOUT THE KEYCHAIN FIRST
// (src/main/chrome-keychain.mjs). A Chrome started with a HOME that is not the
// account's own makes macOS put a "Keychain Not Found" dialog on the owner's
// desk; 2026-12-03 counted 25 of them (the e2e runs, then a test that started
// its own Chrome outside HeadlessInstance). The judgment is one function; this
// guard fails any file that starts a Chrome without going through it.
//
// "Starts a Chrome": a process launch (spawn, execFile, fork, their Sync forms)
// and a string that begins with one of Chrome's launch flags (--headless…,
// --remote-debugging-port…). Electron, being Chromium, counts.

import { readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { keychainArgs, keychainOutOfReach } from '../src/main/chrome-keychain.mjs'
import { keychainOutOfReach as mainJudgment } from '../src/main/headless-chrome'

const ROOT = path.resolve(__dirname, '..')
const SCAN = ['src', 'tests', 'scripts', 'cli']
const SKIP_DIRS = new Set(['node_modules', 'out', 'dist', 'release', '.git'])
const SELF = 'tests/chrome-keychain-guard.test.ts'

const LAUNCH = /\b(spawn|spawnSync|execFile|execFileSync|fork)\s*\(/
const CHROME_FLAG = /['"`]--(remote-debugging-port|headless)\b/
const JUDGED = /\b(keychainOutOfReach|keychainArgs)\s*\(/

function sources(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (SKIP_DIRS.has(name)) continue
    const full = path.join(dir, name)
    if (statSync(full).isDirectory()) sources(full, out)
    else if (/\.(ts|tsx|mts|cts|mjs|cjs|js)$/.test(name) && !name.endsWith('.d.ts') && !name.endsWith('.d.mts')) out.push(full)
  }
  return out
}

/** Every file that starts a Chrome, and whether it asks about the keychain. */
function launchers(): Array<{ file: string; judged: boolean }> {
  const found: Array<{ file: string; judged: boolean }> = []
  for (const top of SCAN) {
    for (const full of sources(path.join(ROOT, top))) {
      // Repository paths, '/' on every OS: Windows' relative paths use '\\'.
      const file = path.relative(ROOT, full).split(path.sep).join('/')
      if (file === SELF) continue
      const text = readFileSync(full, 'utf8')
      if (LAUNCH.test(text) && CHROME_FLAG.test(text)) found.push({ file, judged: JUDGED.test(text) })
    }
  }
  return found.sort((a, b) => a.file.localeCompare(b.file))
}

describe('every Chrome this repository starts asks about the keychain (chrome-keychain.mjs)', () => {
  it('finds the places that start one, and each of them asks', () => {
    const found = launchers()
    // The detector still sees the known ones: a guard that found nothing would pass silently.
    expect(found.map((one) => one.file)).toEqual(
      expect.arrayContaining([
        'scripts/perf-cdp.mjs',
        'scripts/perf-dom-probe.mjs',
        'scripts/shell-smoke.mjs',
        'scripts/site-og.mjs',
        'src/main/headless-chrome.ts',
        'tests/cast-h264.integration.test.ts'
      ])
    )
    expect(found.filter((one) => !one.judged).map((one) => one.file)).toEqual([])
  })

  it('takes a HOME that is not the account\'s as one without a keychain, on macOS only', () => {
    const account = () => '/Users/q'
    const same = (dir: string): string => dir
    expect(keychainOutOfReach({ HOME: '/tmp/crn-1/home' }, account, 'darwin', same)).toBe(true)
    expect(keychainOutOfReach({ HOME: '/Users/q' }, account, 'darwin', same)).toBe(false)
    expect(keychainOutOfReach({ HOME: '/Users/q/' }, account, 'darwin', (dir) => path.resolve(dir))).toBe(false)
    // A symlink to the account's own HOME is the account's HOME.
    expect(keychainOutOfReach({ HOME: '/link' }, account, 'darwin', (dir) => (dir === '/link' ? '/Users/q' : dir))).toBe(false)
    expect(keychainOutOfReach({ HOME: '/tmp/x' }, account, 'linux', same)).toBe(false)
    expect(keychainOutOfReach({}, account, 'darwin', same)).toBe(false)
  })

  it('gives the flag only where it is needed, and main asks the same function', () => {
    const elsewhere = { HOME: '/tmp/cookrew-keychain-guard-no-such-home' }
    expect(keychainArgs(elsewhere)).toEqual(process.platform === 'darwin' ? ['--use-mock-keychain'] : [])
    expect(keychainArgs({ HOME: process.env.HOME })).toEqual(keychainOutOfReach({ HOME: process.env.HOME }) ? ['--use-mock-keychain'] : [])
    for (const env of [elsewhere, { HOME: process.env.HOME }, {}]) {
      expect(mainJudgment(env as NodeJS.ProcessEnv)).toBe(keychainOutOfReach(env))
    }
  })
})
