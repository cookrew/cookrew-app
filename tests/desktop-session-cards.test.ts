import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createDesktopSessionCards } from '../src/main/desktop-session-cards'
import { readCardSignin, writeCardSignin, type CardSigninDeps } from '../src/main/card-signin'
import type { VaultCookie } from '../src/main/card-cookie-shape'

/**
 * A card signed in to on the desktop is desktop-session-only, PERSISTENTLY. The
 * mark is set when the sign-in handoff starts and never cleared by hand-back,
 * expiry, reconnect or restart — so the Mac keeps failing closed on its cookies
 * and the card's session is never fetched onto the phone.
 */

const dirs: string[] = []
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })))
function file(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'cookrew-dsc-'))
  dirs.push(dir)
  return path.join(dir, 'desktop-session-cards.json')
}

describe('desktop-session-only cards persist', () => {
  it('remembers a marked card across a reload (restart), and forgets one removed', () => {
    const f = file()
    const first = createDesktopSessionCards({ file: f })
    expect(first.has('gh')).toBe(false)
    expect(first.add('gh')).toBe(true)
    expect(first.add('gh')).toBe(true) // idempotent, still durable
    expect(first.has('gh')).toBe(true)
    expect(first.list()).toEqual(['gh'])

    // A fresh instance on the same file = the Mac restarted: the mark is still there.
    const afterRestart = createDesktopSessionCards({ file: f })
    expect(afterRestart.has('gh')).toBe(true)

    // Only an explicit remove (the card was deleted) clears it.
    afterRestart.remove('gh')
    expect(afterRestart.has('gh')).toBe(false)
    expect(createDesktopSessionCards({ file: f }).has('gh')).toBe(false)
  })

  it('a missing or junk file is an empty set, never a throw', () => {
    expect(createDesktopSessionCards({ file: file() }).list()).toEqual([])
  })

  it('a persist write error does not silently mark: add returns false and nothing is kept', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'cookrew-dsc-'))
    dirs.push(dir)
    // The parent directory does not exist, so the write throws.
    const unwritable = path.join(dir, 'no-such-subdir', 'cards.json')
    const cards = createDesktopSessionCards({ file: unwritable, log: () => {} })
    expect(cards.add('gh')).toBe(false) // the caller refuses to start --signin on this
    expect(cards.has('gh')).toBe(false) // rolled back, not a memory-only half-protection
    expect(cards.list()).toEqual([])
  })
})

describe('the cookie door stays closed for a desktop-session-only card after the handoff is over', () => {
  const c = (name: string, domain: string): VaultCookie => ({ name, value: `${name}-v`, domain, path: '/', httpOnly: true, secure: true })
  function deps(cards: ReturnType<typeof createDesktopSessionCards>): { d: CardSigninDeps; reads: () => number } {
    let reads = 0
    const d: CardSigninDeps = {
      underSigninHandoff: (id) => cards.has(id),
      pageOf: () => 'https://github.com/login',
      cookiesOf: async () => { reads++; return [c('dummy_session', 'github.com')] },
      lacking: () => [],
      save: async () => ({ saved: 1 })
    }
    return { d, reads: () => reads }
  }

  it('refuses read and write with no active handoff at all (handback / expiry / reconnect / restart)', async () => {
    const f = file()
    const cards = createDesktopSessionCards({ file: f })
    cards.add('gh') // the sign-in handoff started earlier; it is long over now.
    const { d, reads } = deps(cards)
    // No handoff is live — only the persistent mark — yet the door is closed.
    expect(await readCardSignin(d, 'gh')).toEqual({ reason: 'signin_handoff' })
    expect(await writeCardSignin(d, 'gh', [c('new_session', 'github.com')])).toEqual({ reason: 'signin_handoff' })
    expect(reads()).toBe(0) // the newly signed-in session was never read onto the phone

    // After a restart (fresh instance, same file) it is still closed.
    const { d: afterRestart } = deps(createDesktopSessionCards({ file: f }))
    expect(await readCardSignin(afterRestart, 'gh')).toEqual({ reason: 'signin_handoff' })
  })
})
