import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { randomBytes } from 'node:crypto'
import { SESSION_ABSOLUTE_MS } from '../registry/src/v2-session-age'
import { bearer, bootAuthSite, Client, PASSWORD, desktopDevice, type AuthSite } from './support/auth-site-harness'
import { browser as newBrowser, openConsolePage, type Browser, type ConsolePage } from './support/console-client'
import { b64u, getAssertion, GET_FLAGS_VERIFIED, p256 } from './support/webauthn'

/**
 * A SIGN-IN THAT ENDED SAYS WHY, AND A REMOVED BROWSER COMES BACK (QA 2026-12-04, F3 and F7).
 *
 * The console's sign-in ends when the registry refuses its device key's renewal. It now hears
 * why, when that can be told to the key's own holder: the thirty days (or a week unused) ran
 * out, the sign-in was ended elsewhere (signed out, "Not me"), or this browser was removed from
 * the account. A removed browser's old key can never come back (the registry keeps its id
 * revoked), so the console mints a fresh key and signs in with that, instead of meeting "This
 * device did not say what it is" on the auth host with no way on.
 */

let clock = Date.UTC(2026, 11, 5, 9, 0, 0)
const now = (): number => clock
let site: AuthSite
const username = 'endedowner'
const passkey = { pair: p256(), id: randomBytes(16) }
let touches = 0
const desk = desktopDevice('Studio Mac')

/** The owner, at the Mac, signed in just now (removing a device takes a fresh sign-in): removes a device. */
async function removeDevice(id: string): Promise<void> {
  const owner = new Client(site, 'owner')
  const asked = await owner.call(site.API, 'POST', '/v2/sessions', { username, password: PASSWORD, device: desk.payload })
  let signed = asked
  if (asked.status === 401 && asked.body.error === 'second_factor') {
    const pending = String(asked.body.pending)
    const options = await owner.call(site.API, 'GET', `/v2/sessions/${pending}/passkey/options`)
    signed = await owner.call(site.API, 'POST', `/v2/sessions/${pending}/passkey`, {
      credential: getAssertion({ pair: passkey.pair, credentialId: passkey.id, challenge: String(options.body.challenge), origin: site.C, rpId: 'localhost', signCount: (touches += 1), flags: GET_FLAGS_VERIFIED })
    })
  }
  expect(signed.status, signed.text).toBeLessThan(300)
  const token = String((signed.body.session as { token?: string } | undefined)?.token ?? signed.body.token)
  const removed = await owner.call(site.API, 'DELETE', `/v2/me/devices/${id}`, { current: PASSWORD }, bearer(token))
  expect(removed.status, removed.text).toBeLessThan(300)
}

async function passkeyOnAuthHost(url: string): Promise<{ status: number; back: string | null; text: string }> {
  const request = new URL(url).searchParams.get('request') ?? ''
  const auth = new Client(site, 'auth-page')
  await auth.page('POST', '/auth/api/claim', null, { request })
  const asked = await auth.page('GET', '/v2/sessions/passkey/options', request)
  const done = await auth.page('POST', '/v2/sessions/passkey', request, {
    credential: getAssertion({ pair: passkey.pair, credentialId: passkey.id, challenge: String(asked.body.challenge), origin: site.A, rpId: 'localhost', signCount: (touches += 1), flags: GET_FLAGS_VERIFIED })
  })
  const handoff = done.body.handoff as { url?: string } | undefined
  return { status: done.status, back: handoff?.url ?? null, text: done.text }
}

/** A console page signed in with a passkey, in this browser. */
async function signedIn(from: Browser = newBrowser()): Promise<{ from: Browser; page: ConsolePage }> {
  const page = openConsolePage(site, now, from)
  await page.session.boot()
  expect((await page.session.signIn('/')).ok).toBe(true)
  const done = await passkeyOnAuthHost(page.went.at(-1) ?? '')
  expect(done.back, done.text).not.toBeNull()
  const back = new URL(done.back ?? '')
  const completed = await page.session.complete({ code: back.searchParams.get('code'), state: back.searchParams.get('state'), error: null })
  expect(completed.ok).toBe(true)
  return { from, page }
}

/** The same browser opens the console again with the kept session past its fifteen minutes: the key renews it, or hears why not. */
async function reopen(from: Browser): Promise<ConsolePage> {
  clock += 20 * 60_000
  const page = openConsolePage(site, now, from)
  await page.session.boot()
  return page
}

beforeAll(async () => {
  site = await bootAuthSite({ split: true, now })
  const made = await new Client(site, 'owner').call(site.API, 'POST', '/v2/accounts', { username, password: PASSWORD, device: desk.payload })
  expect(made.status, made.text).toBe(201)
  expect(site.v2.factors.store.addPasskey(username, { credentialId: b64u(passkey.id), jwk: passkey.pair.publicJwk, name: 'Pixel', signCount: 0 }).ok).toBe(true)
})

afterAll(async () => {
  await site.close()
})

describe('an ended sign-in says why', () => {
  it('the thirty days ran out: expired', async () => {
    const { from } = await signedIn()
    clock += SESSION_ABSOLUTE_MS + 60_000
    const page = await reopen(from)
    expect(page.session.get()).toEqual({ status: 'signed-out', ended: true, why: 'expired' })
  })

  it('signed out elsewhere (the sign-in ended at the registry): signed out', async () => {
    const { from, page } = await signedIn()
    const token = await page.session.fresh()
    expect((await new Client(site, 'elsewhere').call(site.API, 'DELETE', '/v2/sessions/current', undefined, bearer(token ?? ''))).status).toBeLessThan(300)
    const again = await reopen(from)
    expect(again.session.get()).toEqual({ status: 'signed-out', ended: true, why: 'signed-out' })
  })

  it('this browser removed from the account: removed, and its key is let go of', async () => {
    const { from, page } = await signedIn()
    const old = (await page.device()).id
    await removeDevice(old)
    const again = await reopen(from)
    expect(again.session.get()).toEqual({ status: 'signed-out', ended: true, why: 'removed' })
    // The old key is gone from this browser: the next sign-in is made with a fresh one.
    expect((await again.device()).id).not.toBe(old)
  })

  it('the registry tells the reason only to the key that proves it: a renewal with no signature of that key hears nothing more', async () => {
    const { page } = await signedIn()
    const device = await page.device()
    const asked = await new Client(site, 'stranger').call(site.API, 'GET', '/v2/sessions/renew-nonce')
    const forged = await new Client(site, 'stranger').call(site.API, 'POST', '/v2/sessions/renew', { device: device.id, nonce: asked.body.nonce, sig: 'AAAA', jwk: device.jwk })
    expect(forged.status).toBe(401)
    expect(forged.body.reason).toBeUndefined()
  })
})

describe('a browser removed from the account signs in again', () => {
  it('its first try is refused before it leaves the page, and it goes on a fresh key: never "This device did not say what it is"', async () => {
    const { from, page } = await signedIn()
    const old = (await page.device()).id
    await removeDevice(old)
    // The page never heard (no renewal yet): it starts a sign-in on the old key.
    const later = openConsolePage(site, now, { ...from, kept: newBrowser().kept })
    await later.session.boot()
    expect((await later.session.signIn('/')).ok).toBe(true)
    expect(later.went).toHaveLength(1)
    expect((await later.device()).id).not.toBe(old)
    const done = await passkeyOnAuthHost(later.went[0])
    expect(done.text).not.toContain('did not say what it is')
    const back = new URL(done.back ?? '')
    const completed = await later.session.complete({ code: back.searchParams.get('code'), state: back.searchParams.get('state'), error: null })
    expect(completed.ok).toBe(true)
    expect(later.session.get()).toEqual({ status: 'signed-in', username })
  })

  it('the registry says so only after the key proved itself: a request whose proof fails is refused as before', async () => {
    const { page } = await signedIn()
    const device = await page.device()
    await removeDevice(device.id)
    const client = new Client(site, 'console-page')
    const opened = await client.console('POST', '/v2/auth/requests', { client: 'console', device: device.payload, challenge: 'x'.repeat(43), state: 'y'.repeat(22) })
    expect(opened.status).toBe(201)
    const bad = await client.console('POST', `/v2/auth/requests/${opened.body.request}/proof`, { signature: 'AAAA' })
    expect(bad.status).toBe(403)
    expect(bad.body.error).toBe('bad_proof')
  })
})

describe('the auth host is told why a sign-in is asked for again', () => {
  it('a request names a reason the page can say; anything else is no reason', async () => {
    const { page } = await signedIn()
    const device = await page.device()
    const client = new Client(site, 'console-page')
    for (const [ended, said] of [['expired', 'expired'], ['removed', 'removed'], ['made-up', null]] as const) {
      const opened = await client.console('POST', '/v2/auth/requests', { client: 'console', device: device.payload, challenge: 'x'.repeat(43), state: 'y'.repeat(22), ended })
      expect(opened.status).toBe(201)
      const signature = b64u(Buffer.from(await device.sign(new TextEncoder().encode(String(opened.body.transcript)))))
      expect((await client.console('POST', `/v2/auth/requests/${opened.body.request}/proof`, { signature })).status).toBe(204)
      const browser = new Client(site, 'auth-page')
      const summary = await browser.page('POST', '/auth/api/claim', null, { request: opened.body.request })
      expect(summary.body.ended ?? null, summary.text).toBe(said)
    }
  })
})
