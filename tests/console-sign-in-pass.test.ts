import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { randomBytes } from 'node:crypto'
import { jwkThumbprint } from '../src/shared/jwk-thumbprint'
import { GRANT_TTL_MS } from '../registry/src/v2-tokens'
import { signInProvesPass } from '../registry/src/auth-finish'
import { bootAuthSite, browserDevice, Client, codeOf, desktopDevice, pkce, signTranscript, PASSWORD, type AuthSite, type Device } from './support/auth-site-harness'
import { codeNow } from './support/second-step'
import { b64u, getAssertion, GET_FLAGS_VERIFIED, p256, type Pair } from './support/webauthn'

/**
 * SIGNING IN IS THE PROOF (owner 2026-12-04: the second "prove it's you" made
 * the console's first minute stutter).
 *
 * A console sign-in on auth.cookrew.dev that typed the account password (with
 * its second step) or touched a passkey has made, at that moment, the very
 * proof a device pass takes (v2-device-grant.ts · provenNow), for the very key
 * the console proved it holds when it opened the request. So the code it
 * spends answers the twelve-hour pass beside the session, and the Devices page
 * opens with no second ceremony. A sign-in that typed neither (a provider
 * alone, a recovery code) answers no pass: the gate asks, as before.
 */

let clock = Date.UTC(2026, 11, 4, 9, 0, 0)
let site: AuthSite
const username = 'oneproof'
let secret = ''
let codes: string[] = []
const passkey: { pair: Pair; id: Buffer } = { pair: p256(), id: randomBytes(16) }

interface Opened {
  page: Client
  device: Device
  request: string
  verifier: string
  browser: Client
}

/** The console opens a sign-in with its key, and the auth page claims it. */
async function openConsole(): Promise<Opened> {
  const page = new Client(site, 'console-page')
  const device = browserDevice('Console in Chrome')
  const { verifier, challenge, state } = pkce()
  const opened = await page.console('POST', '/v2/auth/requests', { client: 'console', device: device.payload, challenge, state })
  expect(opened.status, opened.text).toBe(201)
  const proved = await page.console('POST', `/v2/auth/requests/${opened.body.request}/proof`, { signature: signTranscript(device, String(opened.body.transcript)) })
  expect(proved.status).toBe(204)
  const request = String(opened.body.request)
  const browser = new Client(site, 'auth-page')
  expect((await browser.page('POST', '/auth/api/claim', null, { request })).status).toBe(200)
  return { page, device, request, verifier, browser }
}

/** A desktop app opens a request on the API host and proves its key (support's openDesktop speaks to one host). */
async function openApp(app: Client, device: Device, extra: Record<string, unknown> = {}): Promise<{ request: string; verifier: string }> {
  const { verifier, challenge, state } = pkce()
  const opened = await app.api('POST', '/v2/auth/requests', { client: 'desktop', device: device.payload, challenge, state, back: { scheme: true, port: 53111 }, ...extra })
  expect(opened.status, opened.text).toBe(201)
  const proved = await app.api('POST', `/v2/auth/requests/${opened.body.request}/proof`, { signature: signTranscript(device, String(opened.body.transcript)) })
  expect(proved.status).toBe(204)
  return { request: String(opened.body.request), verifier }
}

/** The password typed on the auth page: the second step it asks for next. */
async function password(opened: Opened): Promise<string> {
  const asked = await opened.browser.page('POST', '/v2/sessions', opened.request, { username, password: PASSWORD })
  expect(asked.status, asked.text).toBe(401)
  expect(asked.body.error).toBe('second_factor')
  return String(asked.body.pending)
}

/** The console spends its code with its verifier. */
async function spend(opened: Opened, finished: { status: number; body: Record<string, unknown>; text: string }): Promise<Record<string, unknown>> {
  expect(finished.body.status, finished.text).toBe('authorized')
  const spent = await opened.page.console('POST', '/v2/auth/token', { code: codeOf(finished.body.handoff).code, verifier: opened.verifier })
  expect(spent.status, spent.text).toBe(201)
  expect(spent.body.username).toBe(username)
  return spent.body
}

/** The pass a sign-in answered: a device pass for this console's own key, under this sign-in. */
function expectPassFor(body: Record<string, unknown>, device: Device): void {
  const pass = body.pass as { grant: string; exp: number; deviceId: string } | undefined
  expect(pass, 'a pass beside the session').toBeDefined()
  expect(pass?.deviceId).toBe(device.payload.id)
  expect(pass?.exp).toBe(clock + GRANT_TTL_MS)
  const claims = site.v2.tokens.verify(String(pass?.grant), 'grant')
  expect(claims).not.toBeNull()
  expect(claims?.sub).toBe(username)
  expect(claims?.dev).toBe(device.payload.id)
  // Bound to the console's own key: a machine's door asks that key to sign before it lets the pass in.
  expect(claims?.jkt).toBe(jwkThumbprint(device.payload.jwk as unknown as Record<string, unknown>))
  // Named for the sign-in the session continues, as a pass asked for later is (auth-grant.ts · spendGrant).
  const session = site.v2.tokens.verify(String(body.token), 'session')
  expect(claims?.sid).toBe(site.v2.accounts.session(username, String(session?.jti))?.sitting)
}

beforeAll(async () => {
  site = await bootAuthSite({ split: true, secondStep: 'required', now: () => clock })
  const desk = desktopDevice('Studio Mac')
  const app = new Client(site, 'first-app')
  // The set-up runs only where the device's key is proven: the auth page, for the app that opened it.
  const opened = await openApp(app, desk, { intent: 'create' })
  const browser = new Client(site, 'first-browser')
  await browser.page('POST', '/auth/api/claim', null, { request: opened.request })
  const made = await browser.page('POST', '/v2/accounts', opened.request, { username, password: PASSWORD })
  expect(made.body.error, made.text).toBe('second_step_setup')
  const pending = String(made.body.pending)
  const started = await browser.page('POST', `/v2/sessions/${pending}/setup/totp`, opened.request, {})
  secret = String(started.body.secret)
  const confirmed = await browser.page('POST', `/v2/sessions/${pending}/setup/totp/confirm`, opened.request, { code: codeNow(secret, clock) })
  codes = confirmed.body.codes as string[]
  const finished = await browser.page('POST', `/v2/sessions/${pending}/setup/finish`, opened.request, { saved: true })
  expect(finished.body.status, finished.text).toBe('authorized')
  const added = site.v2.factors.store.addPasskey(username, { credentialId: b64u(passkey.id), jwk: passkey.pair.publicJwk, name: 'Touch ID', signCount: 0 })
  expect(added.ok).toBe(true)
})

afterAll(async () => {
  await site.close()
})

describe('a console sign-in that made the proof answers the pass with the session', () => {
  it('the password and the authenticator', async () => {
    clock += 60_000
    const opened = await openConsole()
    const pending = await password(opened)
    const finished = await opened.browser.page('POST', `/v2/sessions/${pending}/totp`, opened.request, { code: codeNow(secret, clock) })
    const body = await spend(opened, finished)
    expectPassFor(body, opened.device)
    // The pass is the console's to spend, never the auth page's to see.
    expect(JSON.stringify(finished.body)).not.toContain('"pass"')
  })

  it('a passkey, the whole sign-in', async () => {
    clock += 60_000
    const opened = await openConsole()
    const asked = await opened.browser.page('GET', '/v2/sessions/passkey/options', opened.request)
    expect(asked.status, asked.text).toBe(200)
    const assertion = getAssertion({ pair: passkey.pair, credentialId: passkey.id, challenge: String(asked.body.challenge), origin: site.A, rpId: 'localhost', signCount: 1, flags: GET_FLAGS_VERIFIED })
    const finished = await opened.browser.page('POST', '/v2/sessions/passkey', opened.request, { credential: assertion })
    expectPassFor(await spend(opened, finished), opened.device)
  })

  it('the password, with a recovery code for its second step: the password was typed', async () => {
    clock += 60_000
    const opened = await openConsole()
    const pending = await password(opened)
    const finished = await opened.browser.page('POST', `/v2/sessions/${pending}/recovery`, opened.request, { code: codes[0] })
    expectPassFor(await spend(opened, finished), opened.device)
  })

  it('the password and a passkey as its second step', async () => {
    clock += 60_000
    const opened = await openConsole()
    const pending = await password(opened)
    const asked = await opened.browser.page('GET', `/v2/sessions/${pending}/passkey/options`, opened.request)
    expect(asked.status, asked.text).toBe(200)
    const assertion = getAssertion({ pair: passkey.pair, credentialId: passkey.id, challenge: String(asked.body.challenge), origin: site.A, rpId: 'localhost', signCount: 2, flags: GET_FLAGS_VERIFIED })
    const finished = await opened.browser.page('POST', `/v2/sessions/${pending}/passkey`, opened.request, { credential: assertion })
    expectPassFor(await spend(opened, finished), opened.device)
  })
})

describe('a sign-in that did not make it answers the session alone', () => {
  it('a recovery code alone is the rescue, not the proof', async () => {
    clock += 60_000
    const opened = await openConsole()
    const finished = await opened.browser.page('POST', '/v2/recovery', opened.request, { username, code: codes[1] })
    const body = await spend(opened, finished)
    expect(typeof body.token).toBe('string')
    expect(body.pass).toBeUndefined()
  })

  it('only the console is handed one: an app signing in gets its session, as before', async () => {
    clock += 60_000
    const app = new Client(site, 'app')
    const desk = desktopDevice('Second Mac')
    const opened = await openApp(app, desk)
    const browser = new Client(site, 'app-browser')
    await browser.page('POST', '/auth/api/claim', null, { request: opened.request })
    const asked = await browser.page('POST', '/v2/sessions', opened.request, { username, password: PASSWORD })
    const finished = await browser.page('POST', `/v2/sessions/${String(asked.body.pending)}/totp`, opened.request, { code: codeNow(secret, clock) })
    expect(finished.body.status, finished.text).toBe('authorized')
    const spent = await app.api('POST', '/v2/auth/token', { code: codeOf(finished.body.handoff).code, verifier: opened.verifier })
    expect(spent.status, spent.text).toBe(201)
    expect(spent.body.pass).toBeUndefined()
  })

  it('an account locked down after “Not me”: a passkey still signs in, and no pass comes with it, as the gate gives none', async () => {
    clock += 60_000
    site.v2.factors.store.setMustChangePassword(username, true)
    try {
      const opened = await openConsole()
      const asked = await opened.browser.page('GET', '/v2/sessions/passkey/options', opened.request)
      const assertion = getAssertion({ pair: passkey.pair, credentialId: passkey.id, challenge: String(asked.body.challenge), origin: site.A, rpId: 'localhost', signCount: 3, flags: GET_FLAGS_VERIFIED })
      const finished = await opened.browser.page('POST', '/v2/sessions/passkey', opened.request, { credential: assertion })
      const body = await spend(opened, finished)
      expect(typeof body.token).toBe('string')
      expect(body.pass).toBeUndefined()
    } finally {
      site.v2.factors.store.setMustChangePassword(username, false)
    }
  })
})

describe('a computer is paired with the others by its sign-in', () => {
  /** A new account made on a desktop, its password typed, the second step ended by `finish`: is the desktop trusted? */
  async function madeOn(name: string, finish: (page: Client, pending: string, request: string) => Promise<{ body: Record<string, unknown>; text: string }>, payload = { username: name, password: PASSWORD }): Promise<{ trusted: boolean; grant: number }> {
    clock += 60_000
    const app = new Client(site, `${name}-app`)
    const desk = desktopDevice(`${name} PC`)
    const opened = await openApp(app, desk, { intent: 'create' })
    const browser = new Client(site, `${name}-browser`)
    await browser.page('POST', '/auth/api/claim', null, { request: opened.request })
    const made = await browser.page('POST', '/v2/accounts', opened.request, payload)
    expect(made.body.error, made.text).toBe('second_step_setup')
    const done = await finish(browser, String(made.body.pending), opened.request)
    expect(done.body.status, done.text).toBe('authorized')
    const spent = await app.api('POST', '/v2/auth/token', { code: codeOf(done.body.handoff).code, verifier: opened.verifier })
    expect(spent.status, spent.text).toBe(201)
    const grant = await app.api('POST', '/v2/me/device-grant/machine', {}, { authorization: `Bearer ${String(spent.body.token)}` })
    return { trusted: site.v2.accounts.get(name)?.devices.find((d) => d.id === desk.payload.id)?.machine === true, grant: grant.status }
  }

  it('the password, its second step put off: trusted at once, and its pass takes no second proof', async () => {
    expect(await madeOn('pairlater', (page, pending, request) => page.page('POST', `/v2/sessions/${pending}/setup/later`, request, {}))).toEqual({ trusted: true, grant: 201 })
  })

  it('the password, its second step set up in the same sign-in', async () => {
    const done = await madeOn('pairsetup', async (page, pending, request) => {
      const started = await page.page('POST', `/v2/sessions/${pending}/setup/totp`, request, {})
      await page.page('POST', `/v2/sessions/${pending}/setup/totp/confirm`, request, { code: codeNow(String(started.body.secret), clock) })
      return page.page('POST', `/v2/sessions/${pending}/setup/finish`, request, { saved: true })
    })
    expect(done).toEqual({ trusted: true, grant: 201 })
  })
})

describe('what a sign-in proved, as the pass reads it', () => {
  it('the gate’s own two: a passkey that answered, or the password typed', () => {
    expect(signInProvesPass({ by: 'passkey', firstFactor: null, trust: true })).toBe(true)
    expect(signInProvesPass({ by: 'passkey', firstFactor: 'provider', trust: true })).toBe(true)
    for (const by of ['passkey', 'totp', 'recovery', 'password', undefined] as const) {
      expect(signInProvesPass({ by, firstFactor: 'password', trust: true }), String(by)).toBe(true)
      // A factor set up after the password proves no more than the password, which the gate takes.
      expect(signInProvesPass({ by, firstFactor: 'password', trust: false }), String(by)).toBe(true)
    }
  })

  it('a provider’s trip, a recovery code alone, or a passkey only just made: no', () => {
    // A provider's trip is not the password (security review 2026-11-10): an authenticator code after it does not make it one.
    expect(signInProvesPass({ by: 'totp', firstFactor: 'provider', trust: true })).toBe(false)
    expect(signInProvesPass({ by: 'provider', firstFactor: 'provider', trust: true })).toBe(false)
    expect(signInProvesPass({ by: 'recovery', firstFactor: null, trust: true })).toBe(false)
    // Set up in this sign-in after a provider: a new passkey answered no challenge of the account's.
    expect(signInProvesPass({ by: 'passkey', firstFactor: 'provider', trust: false })).toBe(false)
    expect(signInProvesPass({ by: 'totp', firstFactor: 'provider', trust: false })).toBe(false)
  })
})
