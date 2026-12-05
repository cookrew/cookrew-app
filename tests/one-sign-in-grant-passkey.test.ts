import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { randomBytes } from 'node:crypto'
import { jwkThumbprint } from '../src/shared/jwk-thumbprint'
import { GRANT_TTL_MS } from '../registry/src/v2-tokens'
import { forgetGrantRests } from '../registry/src/v2-device-grant'
import { PASSWORD, Client, bearer, bootAuthSite, browserDevice, codeOf, desktopDevice, pkce, signTranscript, type AuthSite, type Device } from './support/auth-site-harness'
import { b64u, getAssertion, GET_FLAGS, GET_FLAGS_VERIFIED, p256 } from './support/webauthn'

/**
 * ONE SIGN-IN (owner 2026-12-04): "再次需要登录也是跳转到auth页面登录的".
 *
 * When the console's twelve-hour pass has run out, the page no longer asks for a
 * proof in place: it sends the person to auth.cookrew.dev, and comes back with
 * the pass. So the auth host takes what the console used to take in place, a
 * passkey touched by a verified person, besides the password it always took
 * there. The proof is the same one the pass always needed (v2-device-grant.ts ·
 * provenNow): a passkey answered NOW for this request, or the password typed.
 */

let clock = Date.UTC(2026, 11, 4, 12, 0, 0)
let site: AuthSite
const username = 'onesignin'
const passkey = { pair: p256(), id: randomBytes(16) }
let desktop: { token: string; device: Device }

interface Console {
  readonly page: Client
  readonly device: Device
  readonly token: string
}

/** A console already signed in (by the password and a machine's yes): what holds the session the pass is asked under. */
async function consoleSignIn(name: string, approver: string, password = PASSWORD): Promise<Console> {
  const page = new Client(site, 'console-page')
  const device = browserDevice('Console in Chrome')
  const { verifier, challenge, state } = pkce()
  const opened = await page.console('POST', '/v2/auth/requests', { client: 'console', device: device.payload, challenge, state })
  expect(opened.status, opened.text).toBe(201)
  await page.console('POST', `/v2/auth/requests/${opened.body.request}/proof`, { signature: signTranscript(device, String(opened.body.transcript)) })
  const request = String(opened.body.request)
  const browser = new Client(site, 'auth-page')
  await browser.page('POST', '/auth/api/claim', null, { request })
  const asked = await browser.page('POST', '/v2/sessions', request, { username: name, password })
  expect(asked.status, asked.text).toBe(401)
  const rung = await browser.page('POST', `/v2/sessions/${asked.body.pending}/approve`, request, {})
  await new Client(site).api('POST', `/v2/me/approvals/${rung.body.approval}`, { decision: 'approve', match: asked.body.match }, bearer(approver))
  const done = await browser.page('GET', `/v2/sessions/${asked.body.pending}`, request)
  const spent = await page.console('POST', '/v2/auth/token', { code: codeOf(done.body.handoff).code, verifier })
  expect(spent.status, spent.text).toBe(201)
  return { page, device, token: String(spent.body.token) }
}

async function openGrant(own: Console): Promise<{ request: string; verifier: string; browser: Client }> {
  const { verifier, challenge, state } = pkce()
  const opened = await own.page.console('POST', '/v2/auth/requests', { client: 'console', intent: 'grant', device: own.device.payload, challenge, state }, bearer(own.token))
  expect(opened.status, opened.text).toBe(201)
  await own.page.console('POST', `/v2/auth/requests/${opened.body.request}/proof`, { signature: signTranscript(own.device, String(opened.body.transcript)) }, bearer(own.token))
  const request = String(opened.body.request)
  const browser = new Client(site, 'auth-page')
  expect((await browser.page('POST', '/auth/api/claim', null, { request })).status).toBe(200)
  return { request, verifier, browser }
}

/** The person touches the passkey on the auth host, for this request's own challenge. */
async function touch(opened: { request: string; browser: Client }, flags = GET_FLAGS_VERIFIED, credentialId = passkey.id): Promise<{ status: number; body: Record<string, unknown>; text: string }> {
  const asked = await opened.browser.page('POST', '/auth/api/grant/options', opened.request, {})
  expect(asked.status, asked.text).toBe(200)
  const options = asked.body.passkey as { challenge: string; rpId: string; allowCredentials: { id: string }[] }
  clock += 1000
  const credential = getAssertion({ pair: passkey.pair, credentialId, challenge: options.challenge, origin: site.A, rpId: options.rpId, signCount: Math.floor(clock / 1000), flags })
  return opened.browser.page('POST', '/auth/api/grant', opened.request, { credential })
}

/** An account with NO password, made with GitHub from a desktop on the split hosts, the way the owner's was. */
async function passwordlessAccount(name: string): Promise<{ token: string }> {
  const app = new Client(site, 'app')
  const device = desktopDevice('Owner Mac')
  const { verifier, challenge, state } = pkce()
  const opened = await app.api('POST', '/v2/auth/requests', { client: 'desktop', intent: 'github', device: device.payload, challenge, state, back: { scheme: true, port: 53111 } })
  expect(opened.status, opened.text).toBe(201)
  await app.api('POST', `/v2/auth/requests/${opened.body.request}/proof`, { signature: signTranscript(device, String(opened.body.transcript)) })
  const request = String(opened.body.request)
  const browser = new Client(site, 'signup-browser')
  await browser.page('POST', '/auth/api/claim', null, { request })
  const started = await browser.page('POST', '/v2/oauth/github/start', request, {})
  const consent = await fetch(String(started.body.authorizeUrl), { redirect: 'manual' })
  const callback = new URL(consent.headers.get('location') ?? '')
  await new Client(site, 'callback').call(callback.origin, 'GET', `${callback.pathname}${callback.search}`)
  const asked = await browser.page('POST', '/auth/api/continue', request, {})
  expect(asked.body.status, asked.text).toBe('new')
  const made = await browser.page('POST', '/v2/oauth/claim', request, { ticket: asked.body.ticket, username: name })
  expect(made.body.status, made.text).toBe('authorized')
  const spent = await app.api('POST', '/v2/auth/token', { code: codeOf(made.body.handoff).code, verifier })
  expect(spent.status, spent.text).toBe(201)
  expect(spent.body.hasPassword).toBe(false)
  return { token: String(spent.body.token) }
}

beforeAll(async () => {
  site = await bootAuthSite({ split: true, now: () => clock })
  const device = desktopDevice('Studio Mac')
  const made = await new Client(site).api('POST', '/v2/accounts', { username, password: PASSWORD, device: device.payload })
  expect(made.status, made.text).toBe(201)
  desktop = { token: String((made.body.session as { token: string }).token), device }
  expect(site.v2.factors.store.addPasskey(username, { credentialId: b64u(passkey.id), jwk: passkey.pair.publicJwk, name: 'Touch ID', signCount: 0 }).ok).toBe(true)
})

afterAll(async () => {
  await site.close()
})

describe('the pass, asked for on auth.cookrew.dev', () => {
  it('tells the page both ways this account has', async () => {
    const own = await consoleSignIn(username, desktop.token)
    const opened = await openGrant(own)
    const summary = await opened.browser.page('GET', '/auth/api/request', opened.request)
    expect(summary.body.grant).toEqual({ passkey: true, password: true })
    const asked = await opened.browser.page('POST', '/auth/api/grant/options', opened.request, {})
    expect(asked.status, asked.text).toBe(200)
    const options = asked.body.passkey as { rpId: string; allowCredentials: { id: string }[] }
    expect(options.rpId).toBe('localhost')
    expect(options.allowCredentials.map((c) => c.id)).toEqual([b64u(passkey.id)])
  })

  it('is finished by a passkey touched there, and the console that asked spends the code for its own pass', async () => {
    forgetGrantRests()
    clock += 60_000
    const own = await consoleSignIn(username, desktop.token)
    const opened = await openGrant(own)
    const finished = await touch(opened)
    expect(finished.body.status, finished.text).toBe('authorized')
    // The auth page never sees the pass.
    expect(JSON.stringify(finished.body)).not.toContain('grant"')
    const spent = await own.page.console('POST', '/v2/auth/token', { code: codeOf(finished.body.handoff).code, verifier: opened.verifier }, bearer(own.token))
    expect(spent.status, spent.text).toBe(201)
    expect(spent.body.deviceId).toBe(own.device.payload.id)
    expect(spent.body.exp).toBe(clock + GRANT_TTL_MS)
    const claims = site.v2.tokens.verify(String(spent.body.grant), 'grant')
    expect(claims?.jkt).toBe(jwkThumbprint(own.device.payload.jwk as unknown as Record<string, unknown>))
  })

  it('takes only a passkey whose person was verified: a touch with no verification opens nothing', async () => {
    forgetGrantRests()
    const own = await consoleSignIn(username, desktop.token)
    const opened = await openGrant(own)
    const finished = await touch(opened, GET_FLAGS)
    expect(finished.status, finished.text).toBe(401)
    expect(finished.body.error).toBe('wrong')
    expect(finished.body.handoff).toBeUndefined()
  })

  it('a passkey this account does not hold costs a try, and three rest it for a minute, as a wrong password does', async () => {
    forgetGrantRests()
    const own = await consoleSignIn(username, desktop.token)
    const opened = await openGrant(own)
    expect((await touch(opened, GET_FLAGS_VERIFIED, randomBytes(16))).body.triesLeft).toBe(2)
    expect((await touch(opened, GET_FLAGS_VERIFIED, randomBytes(16))).body.triesLeft).toBe(1)
    const third = await touch(opened, GET_FLAGS_VERIFIED, randomBytes(16))
    expect(third.status).toBe(429)
    // Resting: even the right passkey waits.
    expect((await touch(opened)).status).toBe(429)
    forgetGrantRests()
  })

  it('a challenge is good for one touch: the same answer twice opens nothing the second time', async () => {
    forgetGrantRests()
    const own = await consoleSignIn(username, desktop.token)
    const opened = await openGrant(own)
    const asked = await opened.browser.page('POST', '/auth/api/grant/options', opened.request, {})
    const options = asked.body.passkey as { challenge: string; rpId: string }
    const credential = getAssertion({ pair: passkey.pair, credentialId: passkey.id, challenge: options.challenge, origin: site.A, rpId: options.rpId, signCount: Math.floor(clock / 1000) + 50, flags: GET_FLAGS_VERIFIED })
    // Another request's page cannot spend this request's challenge.
    const other = await openGrant(own)
    expect((await other.browser.page('POST', '/auth/api/grant', other.request, { credential })).status).toBe(401)
    forgetGrantRests()
    expect((await opened.browser.page('POST', '/auth/api/grant', opened.request, { credential })).body.status).toBe('authorized')
  })

  it('asks for a proof: an empty answer finishes nothing', async () => {
    const own = await consoleSignIn(username, desktop.token)
    const opened = await openGrant(own)
    const empty = await opened.browser.page('POST', '/auth/api/grant', opened.request, {})
    expect(empty.status).toBe(400)
    expect(empty.body.handoff).toBeUndefined()
  })
})

describe('an account with a passkey and no password', () => {
  it('may ask on the auth host too, and finishes with the passkey', async () => {
    forgetGrantRests()
    const owner = await passwordlessAccount('keyonly')
    const key = { pair: p256(), id: randomBytes(16) }
    expect(site.v2.factors.store.addPasskey('keyonly', { credentialId: b64u(key.id), jwk: key.pair.publicJwk, name: 'Phone', signCount: 0 }).ok).toBe(true)
    // Its console signs in with that passkey: the whole sign-in.
    const page = new Client(site, 'console-page')
    const device = browserDevice('Console on a phone')
    const pk = pkce()
    const opened = await page.console('POST', '/v2/auth/requests', { client: 'console', device: device.payload, challenge: pk.challenge, state: pk.state })
    await page.console('POST', `/v2/auth/requests/${opened.body.request}/proof`, { signature: signTranscript(device, String(opened.body.transcript)) })
    const request = String(opened.body.request)
    const browser = new Client(site, 'auth-page')
    await browser.page('POST', '/auth/api/claim', null, { request })
    const asked = await browser.page('GET', '/v2/sessions/passkey/options', request)
    const signedIn = await browser.page('POST', '/v2/sessions/passkey', request, {
      credential: getAssertion({ pair: key.pair, credentialId: key.id, challenge: String(asked.body.challenge), origin: site.A, rpId: 'localhost', signCount: 1, flags: GET_FLAGS_VERIFIED })
    })
    expect(signedIn.body.status, signedIn.text).toBe('authorized')
    const spent = await page.console('POST', '/v2/auth/token', { code: codeOf(signedIn.body.handoff).code, verifier: pk.verifier })
    expect(spent.status).toBe(201)
    const own: Console = { page, device, token: String(spent.body.token) }
    expect(owner.token).not.toBe(own.token)

    // Twelve hours on, the pass is asked for again on the auth host: no password, so the passkey.
    const grant = await openGrant(own)
    const summary = await grant.browser.page('GET', '/auth/api/request', grant.request)
    expect(summary.body.grant).toEqual({ passkey: true, password: false })
    const options = (await grant.browser.page('POST', '/auth/api/grant/options', grant.request, {})).body.passkey as { challenge: string; rpId: string }
    const finished = await grant.browser.page('POST', '/auth/api/grant', grant.request, {
      credential: getAssertion({ pair: key.pair, credentialId: key.id, challenge: options.challenge, origin: site.A, rpId: options.rpId, signCount: 2, flags: GET_FLAGS_VERIFIED })
    })
    expect(finished.body.status, finished.text).toBe('authorized')
    const pass = await page.console('POST', '/v2/auth/token', { code: codeOf(finished.body.handoff).code, verifier: grant.verifier }, bearer(own.token))
    expect(pass.status, pass.text).toBe(201)
    expect(pass.body.deviceId).toBe(device.payload.id)
    // And a password typed for it is refused unread: there is none.
    const again = await openGrant(own)
    expect((await again.browser.page('POST', '/auth/api/grant', again.request, { password: PASSWORD })).status).toBe(409)
  })
})
