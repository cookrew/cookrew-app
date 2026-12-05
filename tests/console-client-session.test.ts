import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { CONSOLE_SESSION_TTL_MS } from '../registry/src/v2-tokens'
import { PASSWORD, Client, bearer, bootAuthSite, desktopDevice, type AuthSite, type Device } from './support/auth-site-harness'
import { backFrom, browser, memory, openConsolePage, signInOnAuthHost, typePasswordOnAuthHost } from './support/console-client'
import { PENDING_KEY, PENDING_TTL_MS, RENEW_BEFORE_MS, SESSION_KEY, safeReturn } from '../src/renderer/src/console/console-session'

/**
 * THE CONSOLE'S PAGE SIGNS IN, STAYS SIGNED IN AND SIGNS OUT, against the real
 * registry on its split hosts, with a real browser key.
 *
 * What this holds: the page never sees a password; the only place it sends the
 * browser is the auth host; the code that comes back is spent only by the tab
 * that asked; the fifteen-minute token is renewed by the device key; and
 * signing out ends it at the registry, not just on the page.
 */

const MINUTE = 60_000
let clock = Date.UTC(2026, 10, 11, 9, 0, 0)
const now = (): number => clock
let site: AuthSite
const username = 'pageowner'
let desktop: { token: string; device: Device }

beforeAll(async () => {
  site = await bootAuthSite({ split: true, now })
  const device = desktopDevice('Studio Mac')
  const made = await new Client(site).api('POST', '/v2/accounts', { username, password: PASSWORD, device: device.payload })
  expect(made.status, made.text).toBe(201)
  desktop = { token: String((made.body.session as { token: string }).token), device }
})

afterAll(async () => {
  await site.close()
})

const who = (): { username: string; approver: string } => ({ username, approver: desktop.token })

async function signedIn(from = browser()): Promise<ReturnType<typeof openConsolePage>> {
  const page = openConsolePage(site, now, from)
  await page.session.boot()
  expect((await page.session.signIn('/')).ok).toBe(true)
  const back = await signInOnAuthHost(site, page.went.at(-1) ?? '', who())
  expect((await page.session.complete(backFrom(back))).ok).toBe(true)
  return page
}

describe('a page nobody has signed in on', () => {
  it('is signed out, holds no token and asked the registry nothing to learn that', async () => {
    const page = openConsolePage(site, now)
    expect(page.session.get()).toEqual({ status: 'starting' })
    await page.session.boot()
    expect(page.session.get()).toEqual({ status: 'signed-out' })
    expect(page.session.token()).toBeNull()
    expect(page.calls).toEqual([])
  })
})

describe('creating an account from a room invitation', () => {
  it('opens account creation and comes back signed in to the invite route', async () => {
    const page = openConsolePage(site, now)
    await page.session.boot()
    expect(await page.session.signIn('/invite', 'create')).toEqual({ ok: true })
    const target = new URL(page.went[0])
    const request = target.searchParams.get('request') ?? ''
    const auth = new Client(site, 'invite-signup')
    const claimed = await auth.page('POST', '/auth/api/claim', null, { request })
    expect(claimed.body.intent).toBe('create')
    const made = await auth.page('POST', '/v2/accounts', request, { username: 'invited-guest', password: PASSWORD })
    expect(made.status, made.text).toBe(200)
    const back = String((made.body.handoff as { url: string }).url)
    // Made with a password typed on the auth host: the sign-in is the proof, and brings the pass with it.
    const done = await page.session.complete(backFrom(back))
    expect(done).toMatchObject({ ok: true, intent: 'sign-in', returnTo: '/invite', grant: { deviceId: (await page.device()).id } })
    expect(page.session.get()).toEqual({ status: 'signed-in', username: 'invited-guest' })
  })
})

describe('signing in', () => {
  it('sends the browser to the auth host and nowhere else, and comes back signed in to where it was going', async () => {
    const page = openConsolePage(site, now)
    await page.session.boot()
    const heard: string[] = []
    page.session.subscribe(() => heard.push(page.session.get().status))
    const started = await page.session.signIn('/d/11111111-1111-4111-8111-111111111111')
    expect(started).toEqual({ ok: true })
    expect(page.went).toHaveLength(1)
    expect(page.went[0].startsWith(`${site.A}/?request=`)).toBe(true)
    // Nothing the page sent carried a password or a session: there is none yet.
    expect(page.calls.every((call) => call.headers.authorization === undefined)).toBe(true)

    const back = await signInOnAuthHost(site, page.went[0], who())
    expect(back.startsWith(`${site.C}/auth/complete?`)).toBe(true)
    const done = await page.session.complete(backFrom(back))
    // The password was typed on the auth host: the sign-in is the proof, and the pass for this browser's key comes with it.
    const device = (await page.device()).id
    expect(done).toEqual({ ok: true, intent: 'sign-in', returnTo: '/d/11111111-1111-4111-8111-111111111111', grant: { grant: expect.any(String), exp: expect.any(Number), deviceId: device } })
    expect(site.v2.tokens.verify(String(done.ok ? done.grant?.grant : ''), 'grant')?.dev).toBe(device)
    expect(page.session.get()).toEqual({ status: 'signed-in', username })
    expect(heard).toEqual(['signed-in'])
    const token = page.session.token()
    expect(token).not.toBeNull()
    // The registry takes it, as a console's: the machines list, and no sensitive act.
    expect((await page.registry('GET', '/v2/me/desktops', undefined, bearer(token ?? ''))).status).toBe(200)
    expect((await page.registry('POST', '/v2/me/password', { next: 'another-password-123' }, bearer(token ?? ''))).status).toBe(403)
    // The verifier is gone the moment it is spent.
    expect(page.pending.getItem(PENDING_KEY)).toBeNull()
    expect(page.kept.getItem(PENDING_KEY)).toBeNull()
  })

  it('is the same device every time this browser signs in', async () => {
    const one = browser()
    const first = await signedIn(one)
    const firstDevice = (await first.device()).id
    await first.session.signOut()
    const second = await signedIn(one)
    expect((await second.device()).id).toBe(firstDevice)
    const devices = await new Client(site).api('GET', '/v2/me', undefined, bearer(desktop.token))
    const named = ((devices.body.devices ?? []) as { id: string; name: string }[]).filter((device) => device.id === firstDevice)
    expect(named.map((device) => device.name)).toEqual(['Console in Chrome on macOS'])
  })

  it('does not spend a code this tab did not ask for', async () => {
    const asking = openConsolePage(site, now)
    await asking.session.boot()
    await asking.session.signIn('/')
    const back = backFrom(await signInOnAuthHost(site, asking.went[0], who()))
    // Another tab, or a link somebody sent: no verifier, no state of its own.
    const other = openConsolePage(site, now)
    await other.session.boot()
    const refused = await other.session.complete(back)
    expect(refused.ok).toBe(false)
    expect(other.session.get()).toEqual({ status: 'signed-out' })
    expect(other.calls.some((call) => call.path === '/v2/auth/token')).toBe(false)
    // And a state that is not the one this tab made is not spent either.
    const wrong = await asking.session.complete({ ...back, state: 'not-the-state-this-tab-made' })
    expect(wrong.ok).toBe(false)
    expect(asking.calls.some((call) => call.path === '/v2/auth/token')).toBe(false)
    // The round trip is over: the right state afterwards finds no verifier waiting.
    expect((await asking.session.complete(back)).ok).toBe(false)
  })

  it('says so when the person cancelled, or took too long, and stays signed out', async () => {
    const page = openConsolePage(site, now)
    await page.session.boot()
    await page.session.signIn('/d/x')
    const state = (JSON.parse(page.kept.getItem(PENDING_KEY) ?? '[]') as { state: string }[]).at(-1)?.state as string
    expect(await page.session.complete({ code: null, state, error: 'cancelled' })).toMatchObject({ ok: false, message: 'Cancelled.' })

    await page.session.signIn('/')
    const back = backFrom(await signInOnAuthHost(site, page.went.at(-1) ?? '', who()))
    clock += PENDING_TTL_MS + 1
    expect(await page.session.complete(back)).toMatchObject({ ok: false, message: 'That took too long. Start again.' })
    expect(page.session.get()).toEqual({ status: 'signed-out' })
  })

  it('goes nowhere when the registry points the browser at another host', async () => {
    const page = openConsolePage(site, now)
    const lying = openConsolePage(site, now)
    await page.session.boot()
    // The same module over a registry whose answer names another origin to open.
    const { createConsoleSession } = await import('../src/renderer/src/console/console-session')
    const went: string[] = []
    const session = createConsoleSession({
      registry: async (method, path, body, headers) => {
        const answer = await lying.registry(method, path, body, headers)
        if (path !== '/v2/auth/requests' || typeof answer.body !== 'object' || answer.body === null) return answer
        return { status: answer.status, body: { ...answer.body, authorizeUrl: 'https://auth.cookrew.dev.evil.example/?request=x' } }
      },
      authOrigin: site.A,
      device: lying.device,
      kept: lying.kept,
      pending: lying.pending,
      navigate: (url) => void went.push(url),
      now
    })
    const started = await session.signIn('/')
    expect(started.ok).toBe(false)
    expect(went).toEqual([])
    // And it proved nothing to that registry: no signature was sent.
    expect(lying.calls.some((call) => call.path.endsWith('/proof'))).toBe(false)
  })
})

describe('where it comes back to', () => {
  it('is a path of this page, or the root', () => {
    expect(safeReturn('/d/abc/w/def')).toBe('/d/abc/w/def')
    expect(safeReturn('/')).toBe('/')
    for (const bad of ['https://evil.example/', '//evil.example/', 'd/abc', '/auth/complete?code=x', '/a b', '/a\\b', '']) expect(safeReturn(bad), bad).toBe('/')
  })
})

describe('staying signed in', () => {
  it('a reopened page is still signed in, from what the browser kept', async () => {
    const one = browser()
    const first = await signedIn(one)
    const token = first.session.token()
    const reopened = openConsolePage(site, now, one)
    await reopened.session.boot()
    expect(reopened.session.get()).toEqual({ status: 'signed-in', username })
    expect(reopened.session.token()).toBe(token)
    expect(reopened.calls).toEqual([])
  })

  it('renews before the fifteen minutes are up, with the device key and nothing else', async () => {
    const timers: { run: () => void; ms: number }[] = []
    const one = browser()
    await signedIn(one)
    const page = openConsolePage(site, now, one, { set: (run, ms) => timers.push({ run, ms }), clear: () => undefined })
    await page.session.boot()
    const before = page.session.token()
    expect(timers.at(-1)?.ms).toBe(CONSOLE_SESSION_TTL_MS - RENEW_BEFORE_MS)
    clock += CONSOLE_SESSION_TTL_MS - RENEW_BEFORE_MS
    timers.at(-1)?.run()
    await expect.poll(() => page.session.token()).not.toBe(before)
    const renewed = page.session.token() ?? ''
    expect((await page.registry('GET', '/v2/me/desktops', undefined, bearer(renewed))).status).toBe(200)
    // The renewal named the device and carried no session: the key is the credential.
    const renewal = page.calls.filter((call) => call.path.startsWith('/v2/sessions/renew'))
    expect(renewal.map((call) => call.path)).toEqual(['/v2/sessions/renew-nonce', '/v2/sessions/renew'])
    expect(renewal.every((call) => call.headers.authorization === undefined)).toBe(true)
    expect(JSON.parse(page.kept.getItem(SESSION_KEY) ?? '{}').token).toBe(renewed)
  })

  it('a page opened after the token ran out renews on the way in, and never hands out the dead one', async () => {
    const one = browser()
    await signedIn(one)
    clock += CONSOLE_SESSION_TTL_MS + MINUTE
    const page = openConsolePage(site, now, one)
    expect(page.session.token()).toBeNull()
    await page.session.boot()
    expect(page.session.get()).toEqual({ status: 'signed-in', username })
    const token = page.session.token() ?? ''
    expect((await page.registry('GET', '/v2/me/desktops', undefined, bearer(token))).status).toBe(200)
  })

  it('is signed out when the registry says the sign-in is over: the device was taken back', async () => {
    const one = browser()
    const first = await signedIn(one)
    const device = (await first.device()).id
    const revoked = await new Client(site).api('DELETE', `/v2/me/devices/${device}`, { current: PASSWORD }, bearer(desktop.token))
    expect(revoked.status, revoked.text).toBeLessThan(300)
    clock += CONSOLE_SESSION_TTL_MS + MINUTE
    const page = openConsolePage(site, now, one)
    await page.session.boot()
    expect(page.session.get()).toEqual({ status: 'signed-out', ended: true, why: 'removed' })
    expect(page.session.token()).toBeNull()
    expect(page.kept.getItem(SESSION_KEY)).toBeNull()
  })

  it('keeps the session while the registry cannot be reached, and asks again', async () => {
    const one = browser()
    await signedIn(one)
    const timers: { run: () => void; ms: number }[] = []
    const { createConsoleSession } = await import('../src/renderer/src/console/console-session')
    const real = openConsolePage(site, now, one)
    const session = createConsoleSession({
      registry: async () => ({ status: 0, body: null }),
      authOrigin: site.A,
      device: real.device,
      kept: one.kept,
      pending: one.pending,
      navigate: () => undefined,
      now,
      setTimer: (run, ms) => timers.push({ run, ms }),
      clearTimer: () => undefined
    })
    clock += CONSOLE_SESSION_TTL_MS - MINUTE
    await session.boot()
    expect(session.get()).toEqual({ status: 'signed-in', username })
    expect(session.token()).not.toBeNull()
    expect(timers.at(-1)?.ms).toBe(30_000)
  })
})

describe('two tabs of one browser', () => {
  it('one renews; the other takes the renewed token from what the browser kept, and renews nothing itself', async () => {
    const one = browser()
    await signedIn(one)
    const a = openConsolePage(site, now, one)
    const b = openConsolePage(site, now, one)
    await a.session.boot()
    await b.session.boot()
    clock += CONSOLE_SESSION_TTL_MS - MINUTE
    const renewed = await a.session.fresh()
    expect(renewed).not.toBeNull()
    // The registry closed the token both tabs started with. Tab B is told the browser kept another.
    b.session.reread()
    expect(b.session.token()).toBe(renewed)
    expect(b.calls.filter((call) => call.path === '/v2/sessions/renew')).toHaveLength(0)
    // And a tab that only finds out by being refused looks there first, too.
    const c = openConsolePage(site, now, one)
    await c.session.boot()
    clock += CONSOLE_SESSION_TTL_MS - MINUTE
    const again = await a.session.fresh()
    c.session.refused()
    await expect.poll(() => c.session.token()).toBe(again)
    expect(c.calls.filter((call) => call.path === '/v2/sessions/renew')).toHaveLength(0)
  })

  it('both renewing at once: neither ends the sign-in, and both end up on the token the registry still takes', async () => {
    const one = browser()
    await signedIn(one)
    const a = openConsolePage(site, now, one)
    const real = openConsolePage(site, now, one)
    await a.session.boot()
    // Tab B, with its renewal's answer held back until tab A's has landed and been taken up.
    const { createConsoleSession } = await import('../src/renderer/src/console/console-session')
    let release: () => void = () => undefined
    const held = new Promise<void>((resolve) => void (release = resolve))
    const b = createConsoleSession({
      registry: async (method, path, body, headers) => {
        const answer = await real.registry(method, path, body, headers)
        if (path === '/v2/sessions/renew') await held
        return answer
      },
      authOrigin: site.A,
      device: real.device,
      kept: one.kept,
      pending: one.pending,
      navigate: () => undefined,
      now,
      setTimer: () => null,
      clearTimer: () => undefined
    })
    await b.boot()
    clock += CONSOLE_SESSION_TTL_MS - MINUTE
    const renewingB = b.fresh()
    // B's renewal reaches the registry first; then A's, which closes B's new token's predecessors... and B's.
    await expect.poll(() => real.calls.filter((call) => call.path === '/v2/sessions/renew').length).toBe(1)
    const tokenA = await a.session.fresh()
    b.reread()
    release()
    await renewingB
    // Nobody deleted anything: the sign-in stands.
    expect(real.calls.some((call) => call.method === 'DELETE')).toBe(false)
    expect(a.calls.some((call) => call.method === 'DELETE')).toBe(false)
    // The registry takes A's (the later one); B, holding it or told to look, ends up there too.
    expect((await a.registry('GET', '/v2/me/desktops', undefined, bearer(tokenA ?? ''))).status).toBe(200)
    b.refused()
    b.reread()
    await expect.poll(async () => (await a.registry('GET', '/v2/me/desktops', undefined, bearer(b.token() ?? ''))).status).toBe(200)
    expect(b.get()).toEqual({ status: 'signed-in', username })
  })

  it('signing out from a tab whose token another tab’s renewal replaced still ends the sign-in', async () => {
    const one = browser()
    await signedIn(one)
    const a = openConsolePage(site, now, one)
    await a.session.boot()
    // A tab that never hears of the renewal: its own copy of what the browser kept.
    const apart = { keys: one.keys, kept: memory(), pending: memory() }
    apart.kept.setItem(SESSION_KEY, one.kept.getItem(SESSION_KEY) ?? '')
    const b = openConsolePage(site, now, apart)
    await b.session.boot()
    clock += CONSOLE_SESSION_TTL_MS - MINUTE
    const live = await a.session.fresh()
    expect((await a.registry('GET', '/v2/me/desktops', undefined, bearer(live ?? ''))).status).toBe(200)
    expect(await b.session.signOut()).toEqual({ ended: true })
    // The token tab A still holds is ended, and the key renews nothing.
    expect((await a.registry('GET', '/v2/me/desktops', undefined, bearer(live ?? ''))).status).toBe(401)
    const reopened = openConsolePage(site, now, browser())
    void reopened
    const again = openConsolePage(site, now, { keys: one.keys, kept: memory(), pending: memory() })
    again.kept.setItem(SESSION_KEY, one.kept.getItem(SESSION_KEY) ?? JSON.stringify({ token: live, exp: clock + MINUTE, username, deviceId: (await a.device()).id }))
    clock += CONSOLE_SESSION_TTL_MS
    await again.session.boot()
    expect(again.session.get()).toEqual({ status: 'signed-out', ended: true, why: 'signed-out' })
  })

  it('signing out in one signs the other out', async () => {
    const one = browser()
    await signedIn(one)
    const a = openConsolePage(site, now, one)
    const b = openConsolePage(site, now, one)
    await a.session.boot()
    await b.session.boot()
    await a.session.signOut()
    b.session.reread()
    expect(b.session.get()).toEqual({ status: 'signed-out' })
    expect(b.session.token()).toBeNull()
  })
})

describe('the relay refusing the session', () => {
  it('renews it, and a burst of refusals is one renewal', async () => {
    const one = browser()
    await signedIn(one)
    const page = openConsolePage(site, now, one)
    await page.session.boot()
    const before = page.session.token()
    for (let i = 0; i < 5; i += 1) page.session.refused()
    await expect.poll(() => page.session.token()).not.toBe(before)
    expect(page.calls.filter((call) => call.path === '/v2/sessions/renew')).toHaveLength(1)
    page.session.refused()
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(page.calls.filter((call) => call.path === '/v2/sessions/renew')).toHaveLength(1)
  })
})

describe('signing out when the registry cannot be told', () => {
  it('after the token ran out: renews first, so the sign-in is ended at the registry and the device key cannot bring it back', async () => {
    const one = browser()
    const page = await signedIn(one)
    clock += CONSOLE_SESSION_TTL_MS + MINUTE
    expect(page.session.token()).toBeNull()
    expect(await page.session.signOut()).toEqual({ ended: true })
    expect(page.calls.some((call) => call.method === 'DELETE' && call.path === '/v2/sessions/current')).toBe(true)
    const reopened = openConsolePage(site, now, one)
    await reopened.session.boot()
    expect(reopened.session.get()).toEqual({ status: 'signed-out' })
    // The key itself, used directly, renews nothing: the sign-in is over at the registry.
    const device = await page.device()
    const nonce = await page.registry('GET', '/v2/sessions/renew-nonce')
    const sig = Buffer.from(await device.sign(new TextEncoder().encode(`cookrew-renew/1 ${username} ${device.id} ${(nonce.body as { nonce: string }).nonce}`))).toString('base64url')
    expect((await page.registry('POST', '/v2/sessions/renew', { device: device.id, nonce: (nonce.body as { nonce: string }).nonce, sig })).status).toBe(401)
  })

  it('with the registry out of reach: says so, and erases this browser’s key, which is what could have renewed the sign-in', async () => {
    const one = browser()
    await signedIn(one)
    const { createConsoleSession } = await import('../src/renderer/src/console/console-session')
    const real = openConsolePage(site, now, one)
    const forgot = { times: 0 }
    const session = createConsoleSession({
      registry: async () => ({ status: 0, body: null }),
      authOrigin: site.A,
      device: real.device,
      forgetDevice: async () => void (forgot.times += 1),
      kept: one.kept,
      pending: one.pending,
      navigate: () => undefined,
      now
    })
    await session.boot()
    expect(session.get().status).toBe('signed-in')
    expect(await session.signOut()).toEqual({ ended: false })
    expect(session.get()).toEqual({ status: 'signed-out' })
    expect(forgot.times).toBe(1)
    expect(one.kept.getItem(SESSION_KEY)).toBeNull()
  })
})

describe('signing out', () => {
  it('ends the session at the registry and on the page', async () => {
    const one = browser()
    const page = await signedIn(one)
    const token = page.session.token() ?? ''
    expect(await page.session.signOut()).toEqual({ ended: true })
    expect(page.session.get()).toEqual({ status: 'signed-out' })
    expect(page.session.token()).toBeNull()
    expect(page.kept.getItem(SESSION_KEY)).toBeNull()
    expect((await page.registry('GET', '/v2/me/desktops', undefined, bearer(token))).status).toBe(401)
    // And the device key does not bring it back: the sign-in itself is over.
    const reopened = openConsolePage(site, now, one)
    await reopened.session.boot()
    expect(reopened.session.get()).toEqual({ status: 'signed-out' })
  })
})

describe('the device pass by password', () => {
  it('is typed on the auth host and comes back as a pass for this browser’s own key', async () => {
    const page = await signedIn()
    const device = (await page.device()).id
    const before = page.calls.length
    expect(await page.session.passElsewhere('/d/22222222-2222-4222-8222-222222222222')).toEqual({ ok: true })
    expect(page.went.at(-1)?.startsWith(`${site.A}/?request=`)).toBe(true)
    // The page asked with its session and sent no password anywhere.
    const opened = page.calls.slice(before).find((call) => call.path === '/v2/auth/requests')
    expect(opened?.headers.authorization).toBe(`Bearer ${page.session.token()}`)

    const back = await typePasswordOnAuthHost(site, page.went.at(-1) ?? '')
    const done = await page.session.complete(backFrom(back))
    expect(done).toMatchObject({ ok: true, intent: 'grant', returnTo: '/d/22222222-2222-4222-8222-222222222222' })
    const grant = done.ok ? done.grant : undefined
    expect(grant?.deviceId).toBe(device)
    expect(site.v2.tokens.verify(String(grant?.grant), 'grant')?.dev).toBe(device)
    // Still the same sign-in.
    expect(page.session.get()).toEqual({ status: 'signed-in', username })
  })

  it('is not started by a page that is not signed in', async () => {
    const page = openConsolePage(site, now)
    await page.session.boot()
    expect(await page.session.passElsewhere('/')).toEqual({ ok: false, message: 'Sign in first.' })
    expect(page.went).toEqual([])
    expect(page.calls).toEqual([])
  })
})
