// Launching Cookrew from inside a Cookrew terminal kills Cookrew.
//
// 2026-08-27: the app died by SIGTERM ~90s into every boot. No crash report, no
// stack, only `[vite] server connection lost`. It was not a crash at all — the
// parent chain was
//
//     Electron . <- electron-vite dev <- npm run dev <- codex <- herdr server
//
// so an agent had run the dev server inside a pane the app itself hosts. A pane
// exports HERDR_SESSION / COOKREW_TERMINAL_ID into whatever runs in it, the new
// instance adopted that same session, reattached every pane with --takeover,
// and killed the process group it was hanging from.
//
// The environments below are verbatim from the failing process.

import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { EXIT_REFUSED } from '../src/main/daemon/exit-refused'
import { refuseSelfHostedLaunch, selfHostRefusalMessage, selfHostedLaunch } from '../src/main/self-host-guard'

const OWN = 'cookrew'

/** Captured from the app process that kept dying (pid 25034). */
const INSIDE_OUR_OWN_CARD = {
  TERM_PROGRAM: 'Cookrew',
  HERDR_SESSION: 'cookrew',
  HERDR_TAB_ID: 'w1:t1',
  HERDR_ENV: '1',
  COOKREW_TERMINAL_ID: 'db9b45d0-1793-4ca3-904a-696374e6446a',
  COOKREW_MULTI_INSTANCE: '1'
}

describe('the launch that killed the app', () => {
  it('is refused', () => {
    const refusal = selfHostedLaunch(INSIDE_OUR_OWN_CARD, OWN)
    expect(refusal).not.toBeNull()
    expect(refusal?.terminalId).toBe('db9b45d0-1793-4ca3-904a-696374e6446a')
  })

  it('says which pane, and how to get out of it', () => {
    // A refusal nobody can act on just moves the confusion, so the message has
    // to name the terminal and the fix, not only the fact.
    const message = selfHostRefusalMessage(selfHostedLaunch(INSIDE_OUR_OWN_CARD, OWN)!)
    expect(message).toContain('db9b45d0-1793-4ca3-904a-696374e6446a')
    expect(message).toContain('outside')
    // The app opened with `open -a` from a card sees these words in its window
    // (crash issue #141): the Dock is its way out, not only another terminal.
    expect(message).toContain('Dock')
  })
})

// Crash issue #141 (2026-12-05): 0.7.7 opened with `open -a` from a Cookrew card
// got that card's environment; cookrewd refused to start and left with 1, and the
// MyGo app filed the refusal as "cookrewd quit unexpectedly (exit code 1)": a
// crash sheet, a report sent, a GitHub issue. A refusal leaves with the code its
// owner reads as one, and before main's modules load and start working (they
// count a start's usage as they load: usage.ts · app_started, update_installed).
describe('a refusal is no crash (crash issue #141)', () => {
  const src = (file: string): string => readFileSync(new URL(`../${file}`, import.meta.url), 'utf8')

  it('says why, then leaves with the refusal code, never 1', () => {
    const exits: number[] = []
    const said: string[] = []
    const refused = refuseSelfHostedLaunch(INSIDE_OUR_OWN_CARD, OWN, (code) => void exits.push(code), (m) => void said.push(m))
    expect(refused).toBe(true)
    expect(said).toEqual([selfHostRefusalMessage(selfHostedLaunch(INSIDE_OUR_OWN_CARD, OWN)!)])
    expect(exits).toEqual([EXIT_REFUSED])
  })

  it('lets a normal launch go on, and says nothing', () => {
    const exits: number[] = []
    const said: string[] = []
    const refused = refuseSelfHostedLaunch({ TERM_PROGRAM: 'Apple_Terminal' }, OWN, (code) => void exits.push(code), (m) => void said.push(m))
    expect(refused).toBe(false)
    expect(exits).toEqual([])
    expect(said).toEqual([])
  })

  it("is sysexits' EX_CONFIG, the code the MyGo app reads as a refusal (native/core/daemon · ExitRefused)", () => {
    expect(EXIT_REFUSED).toBe(78)
    expect(Number(/^const ExitRefused = (\d+)$/m.exec(src('native/core/daemon/daemon.go'))?.[1])).toBe(EXIT_REFUSED)
  })

  it("runs in cookrewd's entry before main loads, on a session name that loads nothing", () => {
    const entry = src('src/main/daemon/entry.ts')
    const guard = entry.indexOf('refuseSelfHostedLaunch(process.env, HERDR_SESSION')
    expect(guard).toBeGreaterThan(-1)
    expect(guard).toBeLessThan(entry.indexOf("await import('../index')"))
    expect(entry).toMatch(/from '\.\.\/herdr-session'/)
    expect(src('src/main/herdr-session.ts')).not.toMatch(/^import /m)
  })

  it('every refusal of cookrewd, and the Electron shell reading one, use the one constant', () => {
    const entry = src('src/main/daemon/entry.ts')
    const shell = src('src/main/shell/index.ts')
    expect(entry).toMatch(/process\.exit\(EXIT_REFUSED\)/)
    expect(shell).toMatch(/code === EXIT_REFUSED/)
    expect(`${entry}\n${shell}`).not.toMatch(/\b78\b/)
    expect(src('src/main/index.ts')).toMatch(/refuseSelfHostedLaunch\(process\.env, HERDR_SESSION, \(code\) => app\.exit\(code\)\)/)
  })
})

describe('what it must NOT refuse', () => {
  it('a normal terminal', () => {
    expect(selfHostedLaunch({ TERM_PROGRAM: 'Apple_Terminal', SHELL: '/bin/zsh' }, OWN)).toBeNull()
  })

  it("a pane belonging to somebody else's herdr session", () => {
    // Not our multiplexer, not our business — we will never take this pane over.
    expect(
      selfHostedLaunch({ HERDR_SESSION: 'someones-own', COOKREW_TERMINAL_ID: 'abc' }, OWN)
    ).toBeNull()
  })

  it('a herdr session of our name with no Cookrew card behind it', () => {
    // A developer may run a herdr session called cookrew by hand. Without a
    // terminal id there is no pane of ours to stand on.
    expect(selfHostedLaunch({ HERDR_SESSION: 'cookrew' }, OWN)).toBeNull()
    expect(selfHostedLaunch({ HERDR_SESSION: 'cookrew', COOKREW_TERMINAL_ID: '' }, OWN)).toBeNull()
  })

  it('a Cookrew-looking env with no session at all', () => {
    expect(selfHostedLaunch({ TERM_PROGRAM: 'Cookrew', COOKREW_TERMINAL_ID: 'abc' }, OWN)).toBeNull()
  })

  it('an empty environment', () => {
    expect(selfHostedLaunch({}, OWN)).toBeNull()
  })
})
