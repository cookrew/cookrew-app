// THE NOT PAIRED CARD IS NOW THE ONLY PAIRING SURFACE.
//
// Reach v2.1 took SCAN QR, TYPE KEY, the key field and LINK off the /me
// Desktops row, so this card is where a phone is paired — and copy that only
// exists in a constant is copy nobody can pair with. A static render runs the
// component body and the markup IS the picture, so the four things the owner
// specified are asserted on the markup: the title, the sentence that names
// both routes to the credential, the field label and the button.

import { afterEach, describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'

const stubPhone = (): void => {
  const store = new Map<string, string>()
  const storage = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => void store.set(key, value),
    removeItem: (key: string) => void store.delete(key)
  }
  ;(globalThis as unknown as { window: Record<string, unknown> }).window = {
    COOKREW_MOBILE: 1,
    location: { origin: 'https://cookrew.dev', search: '', hash: '', href: 'https://cookrew.dev/' },
    localStorage: storage,
    sessionStorage: storage,
    history: { replaceState: () => undefined },
    setTimeout: () => 0,
    clearTimeout: () => undefined
  }
}

/** The card, rendered in whichever blocked state is asked for. */
const card = async (scope: 'none' | 'read-only'): Promise<string> => {
  stubPhone()
  vi.resetModules()
  const gate = await import('../src/renderer/src/auth-gate')
  const { ReauthOverlay } = await import('../src/renderer/src/ReauthOverlay')
  gate.authStore().report(new gate.AuthError('refused', scope))
  return renderToStaticMarkup(<ReauthOverlay />)
}

afterEach(() => vi.resetModules())

describe('the Not paired card', () => {
  it('says what it is and names both ways to the credential', async () => {
    const markup = await card('none')
    expect(markup).toContain('Not paired')
    // Owner 2026-11-09: the account is the way in on a machine of the
    // account, and the card asks the machine before it says which. Until the
    // machine answers, the card names the doors that work without an account,
    // in the neutral word — "Mac" on a Linux box is the one thing it must not say.
    expect(markup).not.toContain('USE WI-FI')
    // The typographic apostrophe, not the escaped straight one: React escapes
    // ' to &#x27; and leaves \u2019 alone, so an assertion written with the
    // wrong one passes only while the copy uses the wrong one too.
    expect(markup).toContain('Scan the QR in the machine\u2019s first-run hint')
    expect(markup).toContain('Pair a phone')
    expect(markup).toContain('cookrew mobile --token')
    expect(markup).not.toMatch(/\bMac\b/)
  })

  it('carries the field label and the PAIR button', async () => {
    // Both read uppercase on screen; .cr-reauth-label and .cr-btn own that,
    // so the markup stays sentence case and the CSS stays the single place
    // the companion's small-caps voice is decided.
    const markup = await card('none')
    expect(markup).toContain('Pairing URL or token')
    expect(markup).toContain('>Pair</button>')
  })

  it('keeps the credential out of autofill and off the keyboard’s memory', async () => {
    const markup = await card('none')
    expect(markup).toContain('type="password"')
    expect(markup).toContain('autoComplete="off"')
  })

  it('leaves the read-only device wording exactly as it was', async () => {
    const markup = await card('read-only')
    expect(markup).toContain('Read-only device')
    expect(markup).toContain('This device is paired read-only.')
    expect(markup).toContain('Continue read-only')
  })
})

describe('on the console', () => {
  const consoleCard = async (scope: 'none' | 'read-only'): Promise<string> => {
    stubPhone()
    vi.resetModules()
    const machines = await import('../src/renderer/src/machine-scope')
    machines.configureMachineScope({ relay: { origin: 'https://api.cookrew.dev', session: () => 'account-session' } })
    machines.enterMachine('11111111-1111-4111-8111-111111111111')
    const gate = await import('../src/renderer/src/auth-gate')
    const { ReauthOverlay } = await import('../src/renderer/src/ReauthOverlay')
    gate.authStore().report(new gate.AuthError('refused', scope))
    return renderToStaticMarkup(<ReauthOverlay />)
  }

  it('never asks for a token or a password: a machine that refuses this browser’s key is the console’s to re-enter', async () => {
    const markup = await consoleCard('none')
    expect(markup).toBe('')
  })

  it('still says a read-only device is read-only', async () => {
    expect(await consoleCard('read-only')).not.toBe('')
  })
})

