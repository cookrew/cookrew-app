import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { randomBytes } from 'node:crypto'
import { GRANT_TTL_MS } from '../registry/src/v2-tokens'
import { SESSION_ABSOLUTE_MS } from '../registry/src/v2-session-age'
import { forgetGrantRests } from '../registry/src/v2-device-grant'
import { storageGrants, type Http } from '../src/renderer/src/account-pair-client'
import { createConsoleGate, type ConsoleGate, type GateState } from '../src/renderer/src/console/console-gate'
import { createConsoleRuntime, type DoorAnswer, type ConsoleRuntime } from '../src/renderer/src/console/console-runtime'
import type { ConsoleDevicesState } from '../src/renderer/src/console/console-devices'
import { consoleRoutePath, parseConsoleRoute, type ConsoleRoute } from '../src/renderer/src/console/console-route'
import { bearer, bootAuthSite, Client, PASSWORD, pkce, signTranscript, desktopDevice, type AuthSite } from './support/auth-site-harness'
import { browser as newBrowser, memory, openConsolePage, type Browser, type ConsolePage } from './support/console-client'
import { codeNow } from './support/second-step'
import { b64u, getAssertion, GET_FLAGS_VERIFIED, p256 } from './support/webauthn'

/**
 * ONE SIGN-IN (owner 2026-12-04, verbatim): "passkey这里还没修好，需要console和desktop都考虑，
 * 在auth.cookrew.dev登录后，console.cookrew.dev就不必再登了，再次需要登录也是跳转到auth页面登录的。"
 *
 * Signing in at auth.cookrew.dev is the only sign-in. The console never shows a
 * "Prove it's you" banner: when the twelve-hour pass is gone it sends the person
 * to auth.cookrew.dev on its own, and they come back with it; when the sign-in
 * itself is over it sends them there to sign in, and back to the page they were
 * on. The page, its session, its gate and its runtime are the real modules,
 * against the real registry on its split hosts.
 */

const MACHINE = '22222222-2222-4222-8222-222222222222'
let clock = Date.UTC(2026, 11, 4, 9, 0, 0)
const now = (): number => clock
let site: AuthSite
const username = 'onesign'
let secret = ''
const passkey = { pair: p256(), id: randomBytes(16) }

interface ConsoleBrowser extends Browser {
  readonly grants: ReturnType<typeof memory>
  /** What lives for the tab: the gate's note of a trip it made. */
  readonly tab: ReturnType<typeof memory>
}
const consoleBrowser = (): ConsoleBrowser => ({ ...newBrowser(), grants: memory(), tab: memory() })

interface Opened {
  readonly page: ConsolePage
  readonly gate: ConsoleGate
  readonly runtime: ConsoleRuntime
  /** Every state the gate was in, in order: a banner would be a `closed` with nothing wrong. */
  readonly states: GateState[]
  readonly doors: string[]
}

function openPage(from: ConsoleBrowser, address: string): Opened {
  const page = openConsolePage(site, now, from)
  const doors: string[] = []
  const registry: Http = {
    get: async (path) => page.registry('GET', path, undefined, bearer((await page.session.fresh()) ?? '')),
    post: async (path, body) => page.registry('POST', path, body, bearer((await page.session.fresh()) ?? ''))
  }
  const at = new URL(address, 'https://console.invalid')
  let route: ConsoleRoute = parseConsoleRoute(at.pathname, at.search)
  const routeListeners = new Set<() => void>()
  const gate = createConsoleGate({
    registry,
    deviceId: async () => (await page.device()).id,
    grants: storageGrants(from.grants),
    elsewhere: (returnTo) => page.session.passElsewhere(returnTo),
    returnTo: () => consoleRoutePath(route),
    mayLeave: () => route.kind === 'devices' || route.kind === 'machine',
    trips: from.tab,
    now
  })
  const states: GateState[] = []
  gate.subscribe(() => states.push(gate.get()))
  const listed = (standing: 'locked' | 'reading'): ConsoleDevicesState => ({
    status: 'ready',
    machines: [{ id: MACHINE, name: 'Studio Mac', os: 'darwin', online: true, lastSeenAt: 1, standing, say: null, workspaces: [], counts: null, view: null }],
    error: null
  })
  const runtime = createConsoleRuntime({
    session: page.session,
    gate,
    devices: { get: () => listed(gate.get().status === 'open' ? 'reading' : 'locked'), subscribe: () => () => undefined, start: () => () => undefined, gateChanged: () => undefined },
    router: {
      get: () => route,
      subscribe: (listener) => {
        routeListeners.add(listener)
        return () => void routeListeners.delete(listener)
      },
      go: (next) => {
        route = next
        for (const listener of routeListeners) listener()
      }
    },
    openDoor: (machineId) => {
      doors.push(machineId)
      return new Promise<DoorAnswer>(() => undefined)
    },
    forgetDoor: () => undefined,
    enterScope: () => undefined,
    takeSeat: () => undefined,
    forgetMachines: () => undefined,
    forgetSitting: () => undefined,
    pairingsOwner: { read: () => null, write: () => undefined },
    now
  })
  return { page, gate, runtime, states, doors }
}

const settle = async (): Promise<void> => {
  for (let i = 0; i < 30; i += 1) await new Promise((resolve) => setTimeout(resolve, 0))
}

/** A banner: the gate closed with nothing gone wrong, waiting for the person to prove something on this page. */
const banner = (opened: Opened): boolean => opened.states.some((state) => state.status === 'closed' && state.line === null)

/** The request the page sent the browser to, and what it asks for. */
async function requestOf(url: string): Promise<{ request: string; intent: string; browser: Client }> {
  const at = new URL(url)
  expect(at.origin).toBe(site.A)
  const request = at.searchParams.get('request') ?? ''
  const browser = new Client(site, 'auth-page')
  const claimed = await browser.page('POST', '/auth/api/claim', null, { request })
  expect(claimed.status, claimed.text).toBe(200)
  return { request, intent: String(claimed.body.intent), browser }
}

/** On the auth host, a sign-in with a passkey (the whole of it). */
async function passkeySignIn(url: string): Promise<string> {
  const { request, intent, browser } = await requestOf(url)
  expect(intent).toBe('sign-in')
  const asked = await browser.page('GET', '/v2/sessions/passkey/options', request)
  clock += 1000
  const done = await browser.page('POST', '/v2/sessions/passkey', request, {
    credential: getAssertion({ pair: passkey.pair, credentialId: passkey.id, challenge: String(asked.body.challenge), origin: site.A, rpId: 'localhost', signCount: Math.floor(clock / 1000), flags: GET_FLAGS_VERIFIED })
  })
  expect(done.body.status, done.text).toBe('authorized')
  return String((done.body.handoff as { url: string }).url)
}

/** On the auth host, the pass asked for again: the passkey touched there. */
async function passkeyForPass(url: string): Promise<string> {
  const { request, intent, browser } = await requestOf(url)
  expect(intent).toBe('grant')
  const asked = await browser.page('POST', '/auth/api/grant/options', request, {})
  expect(asked.status, asked.text).toBe(200)
  const options = asked.body.passkey as { challenge: string; rpId: string }
  clock += 1000
  const done = await browser.page('POST', '/auth/api/grant', request, {
    credential: getAssertion({ pair: passkey.pair, credentialId: passkey.id, challenge: options.challenge, origin: site.A, rpId: options.rpId, signCount: Math.floor(clock / 1000), flags: GET_FLAGS_VERIFIED })
  })
  expect(done.body.status, done.text).toBe('authorized')
  return String((done.body.handoff as { url: string }).url)
}

/** The browser lands back on the console at the address it was sent to. */
async function back(from: ConsoleBrowser, url: string): Promise<Opened> {
  const at = new URL(url)
  const landed = openPage(from, `${at.pathname}${at.search}`)
  await landed.runtime.boot()
  await settle()
  return landed
}

/** A fresh browser signs in with a passkey at an address: the pass comes with the sign-in. */
async function signedInAt(address: string): Promise<{ from: ConsoleBrowser; landed: Opened }> {
  const from = consoleBrowser()
  const first = openPage(from, address)
  await first.runtime.boot()
  expect((await first.runtime.signIn()).ok).toBe(true)
  const landed = await back(from, await passkeySignIn(first.page.went.at(-1) ?? ''))
  expect(landed.gate.get().status).toBe('open')
  return { from, landed }
}

beforeAll(async () => {
  site = await bootAuthSite({ split: true, secondStep: 'required', now })
  const app = new Client(site, 'first-app')
  const desk = desktopDevice('Studio Mac')
  const { challenge, state } = pkce()
  const opened = await app.api('POST', '/v2/auth/requests', { client: 'desktop', intent: 'create', device: desk.payload, challenge, state, back: { scheme: true, port: 53111 } })
  await app.api('POST', `/v2/auth/requests/${opened.body.request}/proof`, { signature: signTranscript(desk, String(opened.body.transcript)) })
  const request = String(opened.body.request)
  const auth = new Client(site, 'first-browser')
  await auth.page('POST', '/auth/api/claim', null, { request })
  const made = await auth.page('POST', '/v2/accounts', request, { username, password: PASSWORD })
  const pending = String(made.body.pending)
  secret = String((await auth.page('POST', `/v2/sessions/${pending}/setup/totp`, request, {})).body.secret)
  await auth.page('POST', `/v2/sessions/${pending}/setup/totp/confirm`, request, { code: codeNow(secret, clock) })
  expect((await auth.page('POST', `/v2/sessions/${pending}/setup/finish`, request, { saved: true })).body.status).toBe('authorized')
  expect(site.v2.factors.store.addPasskey(username, { credentialId: b64u(passkey.id), jwk: passkey.pair.publicJwk, name: 'Touch ID', signCount: 0 }).ok).toBe(true)
})

afterAll(async () => {
  await site.close()
})

describe('the pass ran out, the sign-in stands', () => {
  it('the page goes to auth.cookrew.dev on its own, a passkey is touched there, and it comes back to the machine it was opening: no banner at any point', async () => {
    forgetGrantRests()
    clock += 60_000
    const { from } = await signedInAt('/')
    clock += GRANT_TTL_MS + 60_000

    const later = openPage(from, `/d/${MACHINE}`)
    await later.runtime.boot()
    await settle()
    expect(later.page.session.get()).toEqual({ status: 'signed-in', username })
    expect(banner(later)).toBe(false)
    expect(later.gate.get().status).toBe('away')
    expect(later.doors).toEqual([])
    const trip = later.page.went.at(-1) ?? ''
    expect(new URL(trip).origin).toBe(site.A)

    const proved = await back(from, await passkeyForPass(trip))
    expect(banner(proved)).toBe(false)
    expect(proved.gate.get().status).toBe('open')
    expect(proved.doors).toEqual([MACHINE])
    // The same sign-in: nobody signed in twice.
    expect(proved.page.session.get()).toEqual({ status: 'signed-in', username })
  })

  it('the password, typed there, does the same', async () => {
    forgetGrantRests()
    clock += 60_000
    const { from } = await signedInAt('/')
    clock += GRANT_TTL_MS + 60_000
    const later = openPage(from, '/')
    await later.runtime.boot()
    await settle()
    expect(later.gate.get().status).toBe('away')
    const { request, browser } = await requestOf(later.page.went.at(-1) ?? '')
    const typed = await browser.page('POST', '/auth/api/grant', request, { password: PASSWORD })
    expect(typed.body.status, typed.text).toBe('authorized')
    const proved = await back(from, String((typed.body.handoff as { url: string }).url))
    expect(proved.gate.get().status).toBe('open')
    expect(banner(proved)).toBe(false)
  })

  it('a trip that came back without the pass is not made again on its own: the page offers the way to auth.cookrew.dev, and no proof of its own', async () => {
    clock += 60_000
    const { from } = await signedInAt('/')
    clock += GRANT_TTL_MS + 60_000
    const later = openPage(from, '/')
    await later.runtime.boot()
    await settle()
    const { request, browser } = await requestOf(later.page.went.at(-1) ?? '')
    const cancelled = await browser.page('POST', '/auth/api/cancel', request, {})
    expect(cancelled.status, cancelled.text).toBe(200)
    const returned = await back(from, String((cancelled.body.handoff as { url: string }).url))
    expect(returned.page.went).toEqual([])
    const state = returned.gate.get()
    expect(state).toMatchObject({ status: 'closed', canSignIn: true })
    // Nothing on this page proves anything: the one way is auth.cookrew.dev.
    expect(Object.keys(returned.gate)).not.toContain('withPasskey')
    expect(Object.keys(returned.gate)).not.toContain('withPassword')
    await returned.gate.signIn()
    expect(new URL(returned.page.went.at(-1) ?? '').origin).toBe(site.A)
  })

  it('a reload straight after a trip does not bounce again: one trip a while', async () => {
    clock += 60_000
    const { from } = await signedInAt('/')
    clock += GRANT_TTL_MS + 60_000
    const later = openPage(from, '/')
    await later.runtime.boot()
    await settle()
    expect(later.page.went).toHaveLength(1)
    // The person came back by Back, not by the auth host: the same tab, a few seconds on.
    clock += 5_000
    const reload = openPage(from, '/')
    await reload.runtime.boot()
    await settle()
    expect(reload.page.went).toEqual([])
    expect(reload.gate.get()).toMatchObject({ status: 'closed', canSignIn: true })
  })

  it('a page that needs no machine (an invite) does not leave for the pass', async () => {
    clock += 60_000
    const { from } = await signedInAt('/')
    clock += GRANT_TTL_MS + 60_000
    const invite = openPage(from, '/invite')
    await invite.runtime.boot()
    await settle()
    expect(invite.page.went).toEqual([])
    expect(banner(invite)).toBe(false)
  })
})

describe('the sign-in itself is over', () => {
  it('thirty days on: the page goes to auth.cookrew.dev to sign in, and comes back to the page it was on, holding the pass', async () => {
    clock += 60_000
    const { from } = await signedInAt('/')
    clock += SESSION_ABSOLUTE_MS + 60_000
    const later = openPage(from, `/d/${MACHINE}`)
    await later.runtime.boot()
    await settle()
    expect(later.page.session.get().status).toBe('signed-out')
    const trip = later.page.went.at(-1) ?? ''
    expect(trip).not.toBe('')
    const home = await back(from, await passkeySignIn(trip))
    expect(home.page.session.get()).toEqual({ status: 'signed-in', username })
    expect(home.gate.get().status).toBe('open')
    expect(home.doors).toEqual([MACHINE])
    expect(banner(home)).toBe(false)
  })

  it('signing out on purpose stays signed out: no trip', async () => {
    clock += 60_000
    const { from, landed } = await signedInAt('/')
    await landed.runtime.signOut()
    await settle()
    expect(landed.page.went).toEqual([])
    const reopened = openPage(from, '/')
    await reopened.runtime.boot()
    await settle()
    expect(reopened.page.went).toEqual([])
    expect(reopened.runtime.get().view).toEqual({ kind: 'sign-in' })
  })

  it('a browser that never signed in is shown the sign-in page, not sent away', async () => {
    const fresh = openPage(consoleBrowser(), '/')
    await fresh.runtime.boot()
    await settle()
    expect(fresh.page.went).toEqual([])
    expect(fresh.runtime.get().view).toEqual({ kind: 'sign-in' })
  })
})
