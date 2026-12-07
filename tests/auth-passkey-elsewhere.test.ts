// THE PASSKEY STEP, CLIMBED IN ANOTHER BROWSER (owner 2026-12-08). A browser that cannot use
// passkeys (Comet on Android) hands the passkey rung to one that can by a link; the passkey
// answers there, and the sign-in finishes in the browser that began it, on its own poll.
import { randomBytes } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { bootAuthSite, Client, desktopDevice, openDesktop, PASSWORD, type AuthSite } from './support/auth-site-harness'
import { ed25519, getAssertion, GET_FLAGS_VERIFIED, makeCredential, type Pair } from './support/webauthn'

let site: AuthSite
beforeAll(async () => {
  site = await bootAuthSite({ secondStep: 'required' })
})
afterAll(async () => {
  await site.close()
})

const rpId = (): string => new URL(site.P).hostname

/** A new account with a passkey, set up on the auth page the way a person does it. */
async function owner(username: string): Promise<{ pair: Pair; credentialId: Buffer }> {
  const app = new Client(site)
  const opened = await openDesktop(site, app, desktopDevice('First Mac'), { intent: 'create' })
  const browser = new Client(site, 'browser')
  await browser.page('POST', '/auth/api/claim', null, { request: opened.request })
  const made = await browser.page('POST', '/v2/accounts', opened.request, { username, password: PASSWORD })
  const pending = String(made.body.pending)
  const options = await browser.page('POST', `/v2/sessions/${pending}/setup/passkey/options`, opened.request, {})
  const pair = ed25519()
  const credentialId = randomBytes(16)
  const credential = makeCredential({ pair, credentialId, challenge: String(options.body.challenge), origin: site.A, rpId: rpId() })
  expect((await browser.page('POST', `/v2/sessions/${pending}/setup/passkey`, opened.request, { name: 'Mac', credential })).status).toBe(201)
  const prove = await browser.page('POST', `/v2/sessions/${pending}/setup/prove/options`, opened.request, {})
  const asserted = getAssertion({ pair, credentialId, challenge: String(prove.body.challenge), origin: site.A, rpId: rpId(), flags: GET_FLAGS_VERIFIED })
  expect((await browser.page('POST', `/v2/sessions/${pending}/setup/prove`, opened.request, { credential: asserted })).status).toBe(200)
  expect((await browser.page('POST', `/v2/sessions/${pending}/setup/finish`, opened.request, { saved: true })).status).toBe(200)
  return { pair, credentialId }
}

/** A sign-in on a new phone, up to its passkey rung: the browser that began it, and its pending. */
async function signInOnPhone(username: string): Promise<{ comet: Client; request: string; pending: string }> {
  const app = new Client(site)
  const opened = await openDesktop(site, app, desktopDevice('Android phone'))
  const comet = new Client(site, 'browser')
  await comet.page('POST', '/auth/api/claim', null, { request: opened.request })
  const first = await comet.page('POST', '/v2/sessions', opened.request, { username, password: PASSWORD })
  expect(first.status).toBe(401)
  expect(first.body.next).toContain('passkey')
  return { comet, request: opened.request, pending: String(first.body.pending) }
}

describe('the passkey step in another browser', () => {
  it('is handed over by a link, answered there, and finishes where the sign-in began', async () => {
    const { pair, credentialId } = await owner('handed')
    const { comet, request, pending } = await signInOnPhone('handed')
    const link = await comet.page('POST', `/v2/sessions/${pending}/elsewhere`, request, {})
    expect(link.status).toBe(201)
    const url = new URL(String(link.body.url))
    expect(url.origin).toBe(site.A)
    expect(url.pathname).toBe('/continue')
    const token = String(url.searchParams.get('t'))
    // The page the link opens is the sign-in page.
    expect((await new Client(site, 'browser').call(site.A, 'GET', `/continue?t=${token}`)).status).toBe(200)
    // Nothing yet: the browser that began waits.
    expect((await comet.page('GET', `/v2/sessions/${pending}`, request)).status).toBe(202)
    // Chrome: a browser that claimed nothing, holding only the link.
    const chrome = new Client(site, 'browser')
    const options = await chrome.page('POST', '/auth/api/elsewhere/options', null, { token })
    expect(options.status).toBe(200)
    expect(options.body.username).toBe('handed')
    const credential = getAssertion({ pair, credentialId, challenge: String(options.body.challenge), origin: site.A, rpId: rpId(), flags: GET_FLAGS_VERIFIED })
    const proved = await chrome.page('POST', '/auth/api/elsewhere', null, { token, credential })
    expect(proved.status).toBe(200)
    expect(proved.body).toEqual({ proved: true })
    // The link is spent.
    expect((await chrome.page('POST', '/auth/api/elsewhere/options', null, { token })).status).toBe(410)
    // The browser that began finishes on its next poll: the session is its own.
    const done = await comet.page('GET', `/v2/sessions/${pending}`, request)
    expect(done.status).toBe(200)
    expect(done.body.status).toBe('authorized')
  })

  it('opens nothing without the account’s own passkey', async () => {
    await owner('guarded')
    const { comet, request, pending } = await signInOnPhone('guarded')
    const token = new URL(String((await comet.page('POST', `/v2/sessions/${pending}/elsewhere`, request, {})).body.url)).searchParams.get('t')
    const chrome = new Client(site, 'browser')
    const options = await chrome.page('POST', '/auth/api/elsewhere/options', null, { token })
    // Somebody else's key, signing a perfectly good assertion.
    const stranger = getAssertion({ pair: ed25519(), credentialId: randomBytes(16), challenge: String(options.body.challenge), origin: site.A, rpId: rpId(), flags: GET_FLAGS_VERIFIED })
    expect((await chrome.page('POST', '/auth/api/elsewhere', null, { token, credential: stranger })).status).toBe(401)
    expect((await comet.page('GET', `/v2/sessions/${pending}`, request)).status).toBe(202)
  })

  it('takes no made-up link, and no link from a page of another origin', async () => {
    const chrome = new Client(site, 'browser')
    expect((await chrome.page('POST', '/auth/api/elsewhere/options', null, { token: 'x'.repeat(43) })).status).toBe(410)
    expect((await chrome.call(site.A, 'POST', '/auth/api/elsewhere/options', { token: 'x'.repeat(43) }, { origin: 'https://evil.example' })).status).toBe(403)
  })

  it('is offered only to a sign-in whose account has a passkey', async () => {
    const app = new Client(site)
    const opened = await openDesktop(site, app, desktopDevice('Mac'), { intent: 'create' })
    const browser = new Client(site, 'browser')
    await browser.page('POST', '/auth/api/claim', null, { request: opened.request })
    const made = await browser.page('POST', '/v2/accounts', opened.request, { username: 'nokey', password: PASSWORD })
    // A set-up pending has no passkey rung to hand over.
    expect((await browser.page('POST', `/v2/sessions/${String(made.body.pending)}/elsewhere`, opened.request, {})).status).toBe(400)
  })
})
