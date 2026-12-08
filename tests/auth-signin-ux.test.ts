// SIGN-IN UX, AS DEPLOYED (signin-ux 12-08): the ladder on auth.cookrew.dev with the
// second step REQUIRED, the mode main.ts runs. Every case here was a dead end a
// person met: an approval read as "timed out", a wall for an account without a
// second step, and an approve rung offered for a device nobody is signed in on.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { base32Decode, totpAt } from '../registry/src/v2-totp'
import { codeNow } from './support/second-step'
import { bearer, bootAuthSite, Client, codeOf, desktopDevice, openDesktop, PASSWORD, type AuthSite, type Device } from './support/auth-site-harness'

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
