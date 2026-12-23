import { describe, expect, it, vi } from 'vitest'
import { cookiesForNative, cookiesFromNative, ViewLogins, type NativeCookieDeps } from '../src/main/native-card-cookies'
import { cookieParamFor, type VaultCookie } from '../src/main/card-cookie-shape'

const NOW = Date.UTC(2026, 11, 7)
const session = { name: 'sid', value: 'live', domain: 'example.com', path: '/', httpOnly: true, secure: true, session: true, expires: -1, sameSite: 'Lax', size: 7 }
const partitioned = { name: 'p', value: 'x', domain: '.ads.example', path: '/', partitionKey: { topLevelSite: 'https://example.com', hasCrossSiteAncestor: false } }
const expired = { name: 'old', value: 'x', domain: '.example.com', path: '/', expires: NOW / 1000 - 10 }

function deps(over: Partial<NativeCookieDeps> = {}): NativeCookieDeps & { vault: { load: ReturnType<typeof vi.fn>; save: ReturnType<typeof vi.fn> } } {
  return {
    live: () => null,
    vault: { load: vi.fn(() => null), save: vi.fn(() => ({ saved: 1 })) },
    isCard: (id: string) => id === 'card-1',
    now: () => NOW,
    ...over
  } as never
}

describe('a card’s cookies for its web view', () => {
  it('come from its running Chrome, session cookies kept, partitioned and expired ones left there', async () => {
    const d = deps({ live: () => ({ getCookies: async () => [session, partitioned, expired] }) })
    expect(await cookiesForNative(d, 'card-1')).toEqual({ cookies: [{ name: 'sid', value: 'live', domain: 'example.com', path: '/', httpOnly: true, secure: true, sameSite: 'Lax' }] })
    expect(d.vault.load).not.toHaveBeenCalled()
  })

  it('come from the vault while its Chrome is not running', async () => {
    const kept: VaultCookie = { name: 'k', value: 'v', domain: '.example.com', path: '/', httpOnly: false, secure: true, expires: NOW / 1000 + 3600 }
    const d = deps()
    d.vault.load.mockReturnValue([kept])
    expect(await cookiesForNative(d, 'card-1')).toEqual({ cookies: [kept] })
  })

  it('are given for this machine’s cards only', async () => {
    expect(await cookiesForNative(deps(), 'someone-else')).toEqual({ reason: 'not_a_card' })
    expect(await cookiesForNative(deps(), 42)).toEqual({ reason: 'not_a_card' })
  })
})

describe('cookies the web view set', () => {
  it('go into the running Chrome, host-only by url and domain cookies by domain', async () => {
    const setCookies = vi.fn(async () => undefined)
    const d = deps({ live: () => ({ setCookies }) })
    const given = [
      { name: 'sid', value: 'new', domain: 'example.com', path: '/', httpOnly: true, secure: true, sameSite: 'Lax' },
      { name: 'pref', value: '1', domain: '.example.com', path: '/', httpOnly: false, secure: false, expires: NOW / 1000 + 60 }
    ]
    expect(await cookiesFromNative(d, 'card-1', given)).toEqual({ saved: 2 })
    expect(setCookies).toHaveBeenCalledWith([
      { name: 'sid', value: 'new', url: 'https://example.com/', path: '/', httpOnly: true, secure: true, sameSite: 'Lax' },
      { name: 'pref', value: '1', domain: '.example.com', path: '/', expires: NOW / 1000 + 60, httpOnly: false, secure: false }
    ])
    expect(d.vault.save).not.toHaveBeenCalled()
  })

  it('go one at a time when Chrome refuses the batch', async () => {
    const setCookies = vi.fn(async (batch: readonly unknown[]) => {
      if (batch.length > 1 || (batch[0] as { name: string }).name === 'bad') throw new Error('refused')
    })
    const d = deps({ live: () => ({ setCookies }) })
    const given = [{ name: 'ok', value: '1', domain: '.a.example', path: '/' }, { name: 'bad', value: '2', domain: '.a.example', path: '/' }]
    expect(await cookiesFromNative(d, 'card-1', given)).toEqual({ saved: 1 })
  })

  it('merge into the vault while Chrome is not running, the web view’s winning', async () => {
    const d = deps()
    d.vault.load.mockReturnValue([
      { name: 'sid', value: 'old', domain: 'example.com', path: '/', httpOnly: true, secure: true },
      { name: 'other', value: 'keep', domain: '.example.com', path: '/', httpOnly: false, secure: false }
    ])
    expect(await cookiesFromNative(d, 'card-1', [{ name: 'sid', value: 'new', domain: 'example.com', path: '/', httpOnly: true, secure: true }])).toEqual({ saved: 1 })
    const [[id, saved]] = d.vault.save.mock.calls as [[string, VaultCookie[]]]
    expect(id).toBe('card-1')
    expect(saved.map(({ name, value }) => `${name}=${value}`).sort()).toEqual(['other=keep', 'sid=new'])
  })

  it('refuse what is not a list of cookies, and another machine’s card', async () => {
    expect(await cookiesFromNative(deps(), 'card-1', 'sid=1')).toEqual({ reason: 'bad_cookies' })
    expect(await cookiesFromNative(deps(), 'card-1', new Array(5001).fill({}))).toEqual({ reason: 'bad_cookies' })
    expect(await cookiesFromNative(deps(), 'nope', [])).toEqual({ reason: 'not_a_card' })
    expect(await cookiesFromNative(deps(), 'card-1', [{ name: 'x' }])).toEqual({ saved: 0 })
  })
})

// Read from WebKit 2026-12-23: a cookie whose site named no SameSite comes as None, Secure or not.
describe("WebKit's None", () => {
  const cookie = { name: 'sid', value: 'v', domain: 'example.com', path: '/', httpOnly: true, sameSite: 'None' as const }
  it('is not said to Chrome for a cookie that is not Secure: Chrome would drop it without a word', () => {
    expect(cookieParamFor({ ...cookie, secure: false })).not.toHaveProperty('sameSite')
    expect(cookieParamFor({ ...cookie, secure: true })).toHaveProperty('sameSite', 'None')
  })
})

describe('whose logins the web view loads with', () => {
  const cookie = (name: string, value: string): VaultCookie => ({ name, value, domain: 'dash.test', path: '/', httpOnly: true, secure: true })
  const values = (list: VaultCookie[] | null) => list?.map((c) => `${c.name}=${c.value}`).sort() ?? null
  function rig() {
    const at = { now: 100, acted: 0, loaded: true }
    return { at, logins: new ViewLogins({ actedAt: () => at.acted, viewLoaded: () => at.loaded, now: () => at.now }) }
  }
  const turnedAway = [cookie('sid', 'anonymous'), cookie('theme', 'dark')]

  it("the Chrome's, before the view has given any", () => {
    expect(values(rig().logins.forView('c', turnedAway))).toEqual(['sid=anonymous', 'theme=dark'])
    expect(rig().logins.forView('c', [])).toEqual([])
  })

  it('its own, once it gave them: a signed-out visit in the Chrome does not replace the sign-in', () => {
    const { at, logins } = rig()
    logins.gave('c', [cookie('sid', 'signed-in')])
    expect(logins.forView('c', turnedAway)).toBeNull()
    at.loaded = false
    expect(values(logins.forView('c', turnedAway))).toEqual(['sid=signed-in', 'theme=dark'])
  })

  it("the Chrome's again, once someone acted there", () => {
    const { at, logins } = rig()
    logins.gave('c', [cookie('sid', 'signed-in')])
    at.acted = 200
    expect(values(logins.forView('c', [cookie('sid', 'signed-in-here')]))).toEqual(['sid=signed-in-here'])
  })
})
