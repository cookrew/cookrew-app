// SIGN-IN UX, AS DEPLOYED (signin-ux 12-08): the ladder on auth.cookrew.dev with the
// second step REQUIRED, the mode main.ts runs. Every case here was a dead end a
// person met: an approval read as "timed out", a wall for an account without a
// second step, and an approve rung offered for a device nobody is signed in on.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { base32Decode, totpAt } from '../registry/src/v2-totp'
import { codeNow } from './support/second-step'
import { bearer, bootAuthSite, browserDevice, Client, codeOf, desktopDevice, openDesktop, PASSWORD, pkce, signTranscript, type AuthSite, type Device } from './support/auth-site-harness'

let site: AuthSite
beforeAll(async () => {
  site = await bootAuthSite({ secondStep: 'required' })
})
afterAll(async () => {
  await site.close()
})

let minted = 0
/** An account made straight in the store: a Mac signed in, and (optionally) an authenticator. */
async function account(opts: { totp?: boolean; signedIn?: boolean } = {}): Promise<{ username: string; mac: Device; token: string; secret: string }> {
  const username = `ux${++minted}`
  const mac = desktopDevice('Studio Mac')
  const made = await site.v2.accounts.create({ username, password: PASSWORD, device: mac.payload })
  expect(made.ok).toBe(true)
  let secret = ''
  if (opts.totp === true) {
    secret = site.v2.factors.store.beginTotp(username).secret
    expect(site.v2.factors.store.confirmTotp(username, totpAt(base32Decode(secret) as Buffer, Date.now()))).toBe(true)
  }
  let token = ''
  if (opts.signedIn !== false) {
    const session = site.v2.accounts.startSession(username, mac.payload.id, { verifiedBy: 'password' })
    expect(session).not.toBeNull()
    token = site.v2.tokens.mintSession(username, mac.payload.id, String(session?.jti)).token
  }
  return { username, mac, token, secret }
}

/** A new phone opens a sign-in, and its browser types the password. */
async function newDevice(username: string): Promise<{ app: Client; browser: Client; request: string; verifier: string; first: Awaited<ReturnType<Client['page']>> }> {
  const app = new Client(site, 'phone-app')
  const opened = await openDesktop(site, app, desktopDevice('iPhone'))
  const browser = new Client(site, 'phone-browser')
  await browser.page('POST', '/auth/api/claim', null, { request: opened.request })
  const first = await browser.page('POST', '/v2/sessions', opened.request, { username, password: PASSWORD })
  return { app, browser, request: opened.request, verifier: opened.verifier, first }
}

async function approveOnMac(token: string, match: unknown, decision: 'approve' | 'deny' = 'approve'): Promise<number> {
  const mac = new Client(site, 'mac')
  const listed = await mac.call(site.P, 'GET', '/v2/me/approvals', undefined, bearer(token))
  const approval = (listed.body as unknown as { id: string }[])[0]
  const decided = await mac.call(site.P, 'POST', `/v2/me/approvals/${approval.id}`, { decision, match: String(match) }, bearer(token))
  return decided.status
}

describe('approve on another device, with the second step required', () => {
  it('an approval lets the browser in (it used to read as "timed out")', async () => {
    const owner = await account({ totp: true })
    const { browser, app, request, verifier, first } = await newDevice(owner.username)
    expect(first.status).toBe(401)
    expect(first.body.next).toEqual(['totp', 'approve'])
    // Named, so the page can say where to look.
    expect(first.body.approveOn).toEqual(['Studio Mac'])
    const pending = String(first.body.pending)
    expect((await browser.page('POST', `/v2/sessions/${pending}/approve`, request, {})).status).toBe(202)
    expect(await approveOnMac(owner.token, first.body.match)).toBe(204)
    const polled = await browser.page('GET', `/v2/sessions/${pending}`, request)
    expect(polled.status).toBe(200)
    expect(polled.body.status).toBe('authorized')
    const spent = await app.call(site.P, 'POST', '/v2/auth/token', { code: codeOf(polled.body.handoff).code, verifier })
    expect(spent.status).toBe(201)
  })

  it('a denial is said as a denial', async () => {
    const owner = await account({ totp: true })
    const { browser, request, first } = await newDevice(owner.username)
    const pending = String(first.body.pending)
    await browser.page('POST', `/v2/sessions/${pending}/approve`, request, {})
    expect(await approveOnMac(owner.token, first.body.match, 'deny')).toBe(204)
    const polled = await browser.page('GET', `/v2/sessions/${pending}`, request)
    expect(polled.status).toBe(410)
    expect(polled.body.error).toBe('denied')
  })

  it('is not offered when no other device of the account is signed in', async () => {
    const owner = await account({ totp: true, signedIn: false })
    const { first } = await newDevice(owner.username)
    expect(first.status).toBe(401)
    expect(first.body.next).toEqual(['totp'])
    expect(first.body.approveOn).toBeUndefined()
  })
})

describe('an account with no second step, on a device it has never seen', () => {
  it('is asked on its signed-in Mac instead of being walled off, then sets up its own second step', async () => {
    const owner = await account()
    const { browser, app, request, verifier, first } = await newDevice(owner.username)
    expect(first.status).toBe(401)
    expect(first.body.error).toBe('second_factor')
    expect(first.body.next).toEqual(['approve'])
    const pending = String(first.body.pending)
    await browser.page('POST', `/v2/sessions/${pending}/approve`, request, {})
    expect(await approveOnMac(owner.token, first.body.match)).toBe(204)
    const polled = await browser.page('GET', `/v2/sessions/${pending}`, request)
    expect(polled.status).toBe(403)
    expect(polled.body.error).toBe('second_step_setup')
    // "Remind me next time" still works from here: the approval proved the device.
    const later = await browser.page('POST', `/v2/sessions/${String(polled.body.pending)}/setup/later`, request, {})
    expect(later.status).toBe(200)
    expect(later.body.status).toBe('authorized')
    const spent = await app.call(site.P, 'POST', '/v2/auth/token', { code: codeOf(later.body.handoff).code, verifier })
    expect(spent.status).toBe(201)
  })

  it('setting up an authenticator on the new phone keeps the Mac signed in', async () => {
    const owner = await account()
    const { browser, request, first } = await newDevice(owner.username)
    const pending = String(first.body.pending)
    await browser.page('POST', `/v2/sessions/${pending}/approve`, request, {})
    expect(await approveOnMac(owner.token, first.body.match)).toBe(204)
    const setup = String((await browser.page('GET', `/v2/sessions/${pending}`, request)).body.pending)
    const started = await browser.page('POST', `/v2/sessions/${setup}/setup/totp`, request, {})
    const confirmed = await browser.page('POST', `/v2/sessions/${setup}/setup/totp/confirm`, request, { code: codeNow(String(started.body.secret)) })
    expect(confirmed.status).toBe(201)
    // A reload: a new set of codes, the old set gone.
    const resumed = await browser.page('POST', `/v2/sessions/${setup}/setup/resume`, request, {})
    expect(resumed.status).toBe(201)
    expect(resumed.body.codes).not.toEqual(confirmed.body.codes)
    const finished = await browser.page('POST', `/v2/sessions/${setup}/setup/finish`, request, { saved: true })
    expect(finished.body.status).toBe('authorized')
    // The Mac that approved is still signed in.
    const me = await new Client(site, 'mac').call(site.P, 'GET', '/v2/me', undefined, bearer(owner.token))
    expect(me.status).toBe(200)
  })

  it('still meets the sentence when there is nobody to ask', async () => {
    const owner = await account({ signedIn: false })
    const { first } = await newDevice(owner.username)
    expect(first.status).toBe(403)
    expect(first.body.error).toBe('second_step_elsewhere')
  })
})

describe('one device, two accounts', () => {
  it('a device already on another account is refused as that, not as a malformed device', async () => {
    const first = await account({ totp: true })
    const second = await account({ totp: true })
    // The first account's Mac opens a sign-in for the second.
    const app = new Client(site, 'mac-app')
    const opened = await openDesktop(site, app, first.mac)
    const browser = new Client(site, 'mac-browser')
    await browser.page('POST', '/auth/api/claim', null, { request: opened.request })
    const tried = await browser.page('POST', '/v2/sessions', opened.request, { username: second.username, password: PASSWORD })
    expect(tried.status).toBe(409)
    expect(tried.body.error).toBe('device_elsewhere')
  })
})

describe('the native phone app collects its own sign-in (signin-ux 12-08)', () => {
  let split: AuthSite
  beforeAll(async () => {
    split = await bootAuthSite({ secondStep: 'required', split: true })
  })
  afterAll(async () => {
    await split.close()
  })

  /** The app: a phone key, a console request asking to collect, proved. */
  async function openFromApp(collect: boolean): Promise<{ app: Client; request: string; verifier: string }> {
    const app = new Client(split, 'native-app')
    const key = browserDevice('Console on Android phone')
    const phone = { ...key, payload: { ...key.payload, kind: 'phone' as const } }
    const { verifier, challenge, state } = pkce()
    const opened = await app.call(split.API, 'POST', '/v2/auth/requests', { client: 'console', device: phone.payload, challenge, state, ...(collect ? { collect: true } : {}) })
    expect(opened.status, opened.text).toBe(201)
    const proved = await app.call(split.API, 'POST', `/v2/auth/requests/${opened.body.request}/proof`, { signature: signTranscript(phone, String(opened.body.transcript)) })
    expect(proved.status).toBe(204)
    return { app, request: String(opened.body.request), verifier }
  }

  it('signs in in the phone browser, and the app collects the session with its verifier', async () => {
    const username = 'phoneapp'
    const mac = desktopDevice('Studio Mac')
    expect((await split.v2.accounts.create({ username, password: PASSWORD, device: mac.payload })).ok).toBe(true)
    const secret = split.v2.factors.store.beginTotp(username).secret
    expect(split.v2.factors.store.confirmTotp(username, totpAt(base32Decode(secret) as Buffer, Date.now() - 30_000))).toBe(true)
    const { app, request, verifier } = await openFromApp(true)
    const chrome = new Client(split, 'phone-chrome')
    const claimed = await chrome.page('POST', '/auth/api/claim', null, { request })
    expect(claimed.body.collect).toBe(true)
    // Not yet: the app is told to wait.
    expect((await app.call(split.API, 'POST', '/v2/auth/token', { request, verifier })).status).toBe(202)
    const first = await chrome.page('POST', '/v2/sessions', request, { username, password: PASSWORD })
    expect(first.body.error).toBe('second_factor')
    const done = await chrome.page('POST', `/v2/sessions/${String(first.body.pending)}/totp`, request, { code: codeNow(secret) })
    expect(done.status).toBe(200)
    // The browser is sent back to the app, carrying nothing.
    expect(done.body.handoff).toEqual({ kind: 'collect' })
    const collected = await app.call(split.API, 'POST', '/v2/auth/token', { request, verifier })
    expect(collected.status, collected.text).toBe(201)
    expect(collected.body.username).toBe(username)
    expect(typeof collected.body.token).toBe('string')
  })

  it('a provider sign-in runs in the phone browser that holds the request, never through cookrew-phone://, and the app collects it', async () => {
    // The native app hands the whole page to the phone's browser (no web view of its own in the
    // ceremony), so the provider answers that browser's page, and the end is the app's collect.
    const { app, request, verifier } = await openFromApp(true)
    const safari = new Client(split, 'phone-safari')
    expect((await safari.page('POST', '/auth/api/claim', null, { request })).body.collect).toBe(true)
    const started = await safari.page('POST', '/v2/oauth/github/start', request, {})
    expect(started.status, started.text).toBe(201)
    const consent = await fetch(String(started.body.authorizeUrl), { redirect: 'manual' })
    const callback = new URL(consent.headers.get('location') ?? '')
    const landed = await safari.call(callback.origin, 'GET', `${callback.pathname}${callback.search}`)
    expect(landed.status).toBe(303)
    expect(String(landed.headers.location)).toBe(`${split.A}/?request=${encodeURIComponent(request)}&continue=1`)
    const asked = await safari.page('POST', '/auth/api/continue', request, {})
    expect(asked.body.status).toBe('new')
    // A new account here sets up its second step first (this registry requires one), in the same browser.
    const made = await safari.page('POST', '/v2/oauth/claim', request, { ticket: asked.body.ticket, username: 'pocketocto' })
    expect(made.body.error, made.text).toBe('second_step_setup')
    const pending = String(made.body.pending)
    const totp = await safari.page('POST', `/v2/sessions/${pending}/setup/totp`, request, {})
    await safari.page('POST', `/v2/sessions/${pending}/setup/totp/confirm`, request, { code: codeNow(String(totp.body.secret)) })
    const done = await safari.page('POST', `/v2/sessions/${pending}/setup/finish`, request, { saved: true })
    expect(done.body.status, done.text).toBe('authorized')
    // The browser is sent back to the app, carrying nothing.
    expect(done.body.handoff).toEqual({ kind: 'collect' })
    const collected = await app.call(split.API, 'POST', '/v2/auth/token', { request, verifier })
    expect(collected.status, collected.text).toBe(201)
    expect(collected.body.username).toBe('pocketocto')
  })

  it('a page that finds the phone key belongs to another account tells the app to drop it (owner 12-09)', async () => {
    const { app, request, verifier } = await openFromApp(true)
    const chrome = new Client(split, 'phone-chrome-fresh')
    expect((await chrome.page('POST', '/auth/api/claim', null, { request })).status).toBe(200)
    const cancelled = await chrome.page('POST', '/auth/api/cancel', request, { why: 'fresh-key' })
    expect(cancelled.status, cancelled.text).toBe(200)
    const asked = await app.call(split.API, 'POST', '/v2/auth/token', { request, verifier })
    expect(asked.status).toBe(410)
    expect(asked.body.why).toBe('fresh-key')
  })

  it('a plain cancel is still only a cancel', async () => {
    const { app, request, verifier } = await openFromApp(true)
    const chrome = new Client(split, 'phone-chrome-plain')
    expect((await chrome.page('POST', '/auth/api/claim', null, { request })).status).toBe(200)
    expect((await chrome.page('POST', '/auth/api/cancel', request, {})).status).toBe(200)
    const asked = await app.call(split.API, 'POST', '/v2/auth/token', { request, verifier })
    expect(asked.status).toBe(410)
    expect(asked.body.why).toBe('denied')
  })

  it('a console request that did not ask to collect cannot be collected', async () => {
    const { app, request, verifier } = await openFromApp(false)
    expect((await app.call(split.API, 'POST', '/v2/auth/token', { request, verifier })).status).toBe(401)
  })
})

describe('the native phone app collects its device pass (owner 12-09)', () => {
  let split: AuthSite
  beforeAll(async () => {
    split = await bootAuthSite({ secondStep: 'required', split: true })
  })
  afterAll(async () => {
    await split.close()
  })

  it('proves it in the phone browser, and the app collects the pass with its own session', async () => {
    const username = 'phonepass'
    const mac = desktopDevice('Studio Mac')
    expect((await split.v2.accounts.create({ username, password: PASSWORD, device: mac.payload })).ok).toBe(true)
    const secret = split.v2.factors.store.beginTotp(username).secret
    expect(split.v2.factors.store.confirmTotp(username, totpAt(base32Decode(secret) as Buffer, Date.now() - 30_000))).toBe(true)
    const app = new Client(split, 'native-app')
    const key = browserDevice('Console on iPhone')
    const phone = { ...key, payload: { ...key.payload, kind: 'phone' as const } }
    const open = async (extra: Record<string, unknown>, headers: Record<string, string> = {}): Promise<{ request: string; verifier: string }> => {
      const { verifier, challenge, state } = pkce()
      const opened = await app.call(split.API, 'POST', '/v2/auth/requests', { client: 'console', device: phone.payload, challenge, state, collect: true, ...extra }, headers)
      expect(opened.status, opened.text).toBe(201)
      const proved = await app.call(split.API, 'POST', `/v2/auth/requests/${opened.body.request}/proof`, { signature: signTranscript(phone, String(opened.body.transcript)) })
      expect(proved.status).toBe(204)
      return { request: String(opened.body.request), verifier }
    }
    // Signed in first (a provider-free sign-in with its second step, collected).
    const signIn = await open({})
    const chrome = new Client(split, 'phone-browser')
    expect((await chrome.page('POST', '/auth/api/claim', null, { request: signIn.request })).status).toBe(200)
    const first = await chrome.page('POST', '/v2/sessions', signIn.request, { username, password: PASSWORD })
    await chrome.page('POST', `/v2/sessions/${String(first.body.pending)}/totp`, signIn.request, { code: codeNow(secret) })
    const session = await app.call(split.API, 'POST', '/v2/auth/token', { request: signIn.request, verifier: signIn.verifier })
    expect(session.status, session.text).toBe(201)
    const token = String(session.body.token)
    // The pass: a grant request to collect, proved on the auth host.
    const grant = await open({ intent: 'grant' }, bearer(token))
    const page = new Client(split, 'phone-browser-2')
    expect((await page.page('POST', '/auth/api/claim', null, { request: grant.request })).status).toBe(200)
    expect((await app.call(split.API, 'POST', '/v2/auth/token', { request: grant.request, verifier: grant.verifier }, bearer(token))).status).toBe(202)
    split.v2.auth?.requests.allowPollNow(grant.request)
    const typed = await page.page('POST', '/auth/api/grant', grant.request, { password: PASSWORD })
    expect(typed.status, typed.text).toBe(200)
    expect(typed.body.handoff).toEqual({ kind: 'collect' })
    // Without the session that opened it, nothing is minted.
    const stranger = await app.call(split.API, 'POST', '/v2/auth/token', { request: grant.request, verifier: grant.verifier })
    expect(stranger.status).toBe(401)
  })

  it('mints the pass for the session that opened the request', async () => {
    const username = 'phonepass2'
    const mac = desktopDevice('Studio Mac')
    expect((await split.v2.accounts.create({ username, password: PASSWORD, device: mac.payload })).ok).toBe(true)
    const secret = split.v2.factors.store.beginTotp(username).secret
    expect(split.v2.factors.store.confirmTotp(username, totpAt(base32Decode(secret) as Buffer, Date.now() - 30_000))).toBe(true)
    const app = new Client(split, 'native-app-2')
    const key = browserDevice('Console on iPhone')
    const phone = { ...key, payload: { ...key.payload, kind: 'phone' as const } }
    const open = async (extra: Record<string, unknown>, headers: Record<string, string> = {}): Promise<{ request: string; verifier: string }> => {
      const { verifier, challenge, state } = pkce()
      const opened = await app.call(split.API, 'POST', '/v2/auth/requests', { client: 'console', device: phone.payload, challenge, state, collect: true, ...extra }, headers)
      expect(opened.status, opened.text).toBe(201)
      await app.call(split.API, 'POST', `/v2/auth/requests/${opened.body.request}/proof`, { signature: signTranscript(phone, String(opened.body.transcript)) })
      return { request: String(opened.body.request), verifier }
    }
    const signIn = await open({})
    const chrome = new Client(split, 'phone-browser-3')
    await chrome.page('POST', '/auth/api/claim', null, { request: signIn.request })
    const first = await chrome.page('POST', '/v2/sessions', signIn.request, { username, password: PASSWORD })
    await chrome.page('POST', `/v2/sessions/${String(first.body.pending)}/totp`, signIn.request, { code: codeNow(secret) })
    const token = String((await app.call(split.API, 'POST', '/v2/auth/token', { request: signIn.request, verifier: signIn.verifier })).body.token)
    const grant = await open({ intent: 'grant' }, bearer(token))
    const page = new Client(split, 'phone-browser-4')
    await page.page('POST', '/auth/api/claim', null, { request: grant.request })
    expect((await page.page('POST', '/auth/api/grant', grant.request, { password: PASSWORD })).status).toBe(200)
    const collected = await app.call(split.API, 'POST', '/v2/auth/token', { request: grant.request, verifier: grant.verifier }, bearer(token))
    expect(collected.status, collected.text).toBe(201)
    expect(typeof collected.body.grant).toBe('string')
    expect(collected.body.deviceId).toBe(phone.payload.id)
  })
})
