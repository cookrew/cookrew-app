import { describe, expect, it, vi } from 'vitest'
import { checkHandback, compareLooks, handbackWords, type PageLook } from '../src/main/handback-signin'

const ADDRESS = 'https://dash.test/domains?tab=1'
const signedIn: PageLook = { url: 'https://dash.test/domains', password: false, words: 'Domains Register Transfer Account', ready: true }
const signIn: PageLook = { url: 'https://dash.test/login?redirect_uri=secret-thing', password: true, words: 'Sign in Email Password', ready: true }

function rig(view: PageLook | null, chrome: PageLook[], address = ADDRESS) {
  const navigate = vi.fn(async () => undefined)
  const looks = [...chrome]
  const clock = { t: 0 }
  const deps = {
    view: () => (view ? { evaluate: async () => view } : null),
    chrome: async () => ({ navigate, evaluate: async () => (looks.length > 1 ? looks.shift() : looks[0]) }),
    addressOf: () => address,
    now: () => clock.t,
    sleep: async (ms: number) => { clock.t += ms }
  }
  return { deps, navigate, clock }
}

describe('whether a sign-in reached the card its agent drives', () => {
  it('says missing, and where, when the site turns the Chrome away', async () => {
    const r = rig(signedIn, [signIn])
    const got = await checkHandback(r.deps, 'c')
    expect(got).toEqual({ reached: 'missing', chromeAt: 'dash.test/login' })
    expect(r.navigate).toHaveBeenCalledWith(ADDRESS)
    const words = handbackWords(got)
    expect(words).toContain('DID NOT REACH')
    expect(words).not.toContain('secret-thing')
  })

  it('opens the address again: a Chrome left on the sign-in page may have the cookies by now', async () => {
    const r = rig(signedIn, [signIn, { ...signedIn, ready: false }, signedIn])
    expect((await checkHandback(r.deps, 'c'))?.reached).toBe('reached')
  })

  it('leaves a Chrome that shows the same page alone', async () => {
    const r = rig(signedIn, [signedIn])
    expect(await checkHandback(r.deps, 'c')).toEqual({ reached: 'reached', chromeAt: 'dash.test/domains' })
    expect(r.navigate).not.toHaveBeenCalled()
  })

  it('does not guess: the same address with another page on it is unsure, within its time', async () => {
    const challenge = { url: ADDRESS, password: false, words: 'Performing security verification', ready: true }
    const r = rig(signedIn, [challenge])
    const got = await checkHandback(r.deps, 'c')
    expect(got?.reached).toBe('unsure')
    expect(r.clock.t).toBeLessThan(10_000)
    expect(handbackWords(got)).toContain('may not be signed in')
  })

  it('has nothing to say with no web view of the card: the sign-in was made in its Chrome', async () => {
    const r = rig(null, [signIn])
    expect(await checkHandback(r.deps, 'c')).toBeNull()
    expect(handbackWords(null)).toBe('Take a snapshot and check it worked.')
  })

  it('a Chrome signed in where the view is not is no missing sign-in', () => {
    expect(compareLooks(signIn, signedIn, ADDRESS)).toBe('reached')
  })
})
