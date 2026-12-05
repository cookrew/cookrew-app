import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { randomBytes } from 'node:crypto'
import { GRANT_TTL_MS } from '../registry/src/v2-tokens'
import { jwkThumbprint } from '../src/shared/jwk-thumbprint'
import { storageGrants, type Http } from '../src/renderer/src/account-pair-client'
import { createConsoleGate, type ConsoleGate } from '../src/renderer/src/console/console-gate'
import { createConsoleRuntime, type DoorAnswer, type ConsoleRuntime } from '../src/renderer/src/console/console-runtime'
import type { ConsoleDevicesState } from '../src/renderer/src/console/console-devices'
import { consoleRoutePath, parseConsoleRoute, type ConsoleRoute } from '../src/renderer/src/console/console-route'
import { bearer, bootAuthSite, Client, PASSWORD, pkce, signTranscript, desktopDevice, type AuthSite } from './support/auth-site-harness'
import { browser as newBrowser, memory, openConsolePage, typePasswordOnAuthHost, type Browser, type ConsolePage } from './support/console-client'
import { codeNow } from './support/second-step'
import { b64u, getAssertion, GET_FLAGS_VERIFIED, p256 } from './support/webauthn'

/**
 * SIGNING IN IS THE PROOF, ON THE CONSOLE'S PAGE (owner 2026-12-04: the second proof made the console's UX stutter, so it goes).
 *
 * A person who signs in to console.cookrew.dev with a passkey, or with the
 * password and its second step, lands on Devices with the machines open: no
 * "Prove it's you once" banner, no second ceremony. The page, its session, its
 * gate and its runtime are the real modules (console-wiring.ts builds the
 * same), against the real registry on its split hosts. The banner still comes
 * for the case it was for: a browser whose proof is older than the twelve
 * hours, and then never as a banner: the page goes to auth.cookrew.dev for it.
 */

const MACHINE = '11111111-1111-4111-8111-111111111111'
let clock = Date.UTC(2026, 11, 4, 9, 0, 0)
const now = (): number => clock
let site: AuthSite
const username = 'devicesowner'
let secret = ''
const passkey = { pair: p256(), id: randomBytes(16) }

/** One browser: its key, what it keeps, and the pass it holds (cr_grant). */
interface ConsoleBrowser extends Browser {
  readonly grants: ReturnType<typeof memory>
  readonly tab: ReturnType<typeof memory>
}
const consoleBrowser = (): ConsoleBrowser => ({ ...newBrowser(), grants: memory(), tab: memory() })

interface Opened {
  readonly page: ConsolePage
  readonly gate: ConsoleGate
  readonly runtime: ConsoleRuntime
  /** What the page asked of the registry for the gate: no ways asked is no banner. */
  readonly gateAsks: string[]
  /** The machine doors the page asked, with the pass in hand. */
  readonly doors: string[]
}

/** The console's page opened in this browser at an address, wired as console-wiring.ts wires it. */
function openPage(from: ConsoleBrowser, address: string): Opened {
  const page = openConsolePage(site, now, from)
  const gateAsks: string[] = []
  const doors: string[] = []
  const registry: Http = {
    get: async (path) => {
      const answer = await page.registry('GET', path, undefined, bearer((await page.session.fresh()) ?? ''))
      return answer
    },
    post: async (path, body) => {
      gateAsks.push(path)
      return page.registry('POST', path, body, bearer((await page.session.fresh()) ?? ''))
    }
  }
  const at = new URL(address, 'https://console.invalid')
  let route: ConsoleRoute = parseConsoleRoute(at.pathname, at.search)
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
  const routeListeners = new Set<() => void>()
  // As console-devices.ts stands them: locked behind a closed gate, read once it opens.
  const listed = (standing: 'locked' | 'reading'): ConsoleDevicesState => ({
    status: 'ready',
    machines: [{ id: MACHINE, name: 'Studio Mac', os: 'darwin', online: true, lastSeenAt: 1, standing, say: null, workspaces: [], counts: null, view: null }],
    error: null
  })
  const locked = listed('locked')
  const reading = listed('reading')
  const runtime = createConsoleRuntime({
    session: page.session,
    gate,
    devices: { get: () => (gate.get().status === 'open' ? reading : locked), subscribe: () => () => undefined, start: () => () => undefined, gateChanged: () => undefined },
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
  return { page, gate, runtime, gateAsks, doors }
}

const settle = async (): Promise<void> => {
  for (let i = 0; i < 20; i += 1) await new Promise((resolve) => setTimeout(resolve, 0))
}

/** The person, on the auth host, with a passkey: the whole sign-in. */
async function passkeyOnAuthHost(authorizeUrl: string): Promise<string> {
  const request = new URL(authorizeUrl).searchParams.get('request') ?? ''
  const auth = new Client(site, 'auth-page')
  expect((await auth.page('POST', '/auth/api/claim', null, { request })).status).toBe(200)
  const asked = await auth.page('GET', '/v2/sessions/passkey/options', request)
  const assertion = getAssertion({ pair: passkey.pair, credentialId: passkey.id, challenge: String(asked.body.challenge), origin: site.A, rpId: 'localhost', signCount: Math.floor(clock / 1000), flags: GET_FLAGS_VERIFIED })
  const done = await auth.page('POST', '/v2/sessions/passkey', request, { credential: assertion })
  expect(done.body.status, done.text).toBe('authorized')
  return String((done.body.handoff as { url: string }).url)
}

/** The person, on the auth host, with the password and the authenticator. */
async function passwordOnAuthHost(authorizeUrl: string): Promise<string> {
  const request = new URL(authorizeUrl).searchParams.get('request') ?? ''
  const auth = new Client(site, 'auth-page')
  expect((await auth.page('POST', '/auth/api/claim', null, { request })).status).toBe(200)
  const asked = await auth.page('POST', '/v2/sessions', request, { username, password: PASSWORD })
  expect(asked.body.error, asked.text).toBe('second_factor')
  const done = await auth.page('POST', `/v2/sessions/${String(asked.body.pending)}/totp`, request, { code: codeNow(secret, clock) })
  expect(done.body.status, done.text).toBe('authorized')
  return String((done.body.handoff as { url: string }).url)
}

/** Signed out, the person presses Sign in at an address, signs in on the auth host, and the browser comes back. */
async function signInAt(from: ConsoleBrowser, address: string, onAuthHost: (authorizeUrl: string) => Promise<string>): Promise<Opened> {
  const first = openPage(from, address)
  await first.runtime.boot()
  expect(first.page.session.get().status).toBe('signed-out')
  expect((await first.runtime.signIn()).ok).toBe(true)
  const back = await onAuthHost(first.page.went.at(-1) ?? '')
  const landed = openPage(from, new URL(back).pathname + new URL(back).search)
  await landed.runtime.boot()
  await settle()
  return landed
}

/** What the person sees: Devices with no banner and the machine asked for opening, or the banner. */
const bannerShown = (opened: Opened): boolean => { const state = opened.gate.get(); return state.status === 'closed' && state.line === null }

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

describe('a fresh sign-in on this browser', () => {
  it('with a passkey: Devices opens with no banner, and the machine it was going to is opened with the pass', async () => {
    clock += 60_000
    const from = consoleBrowser()
    const landed = await signInAt(from, `/d/${MACHINE}`, passkeyOnAuthHost)
    expect(landed.page.session.get()).toEqual({ status: 'signed-in', username })
    expect(bannerShown(landed)).toBe(false)
    expect(landed.gate.get()).toEqual({ status: 'open', until: clock + GRANT_TTL_MS })
    // No second ceremony was asked for: the gate never asked how this account proves itself.
    expect(landed.gateAsks.filter((path) => path.startsWith('/v2/me/device-grant'))).toEqual([])
    // The machine the address named is gone into with the pass, not held behind the gate.
    expect(landed.doors).toEqual([MACHINE])
    expect(landed.runtime.get().view).toEqual({ kind: 'entering', machine: MACHINE })
    // The pass this browser holds is a device pass for its own key.
    const held = JSON.parse(from.grants.getItem('cr_grant') ?? '{}') as { grant: string; deviceId: string }
    const device = await landed.page.device()
    expect(held.deviceId).toBe(device.id)
    expect(site.v2.tokens.verify(held.grant, 'grant')?.jkt).toBe(jwkThumbprint(device.jwk as unknown as Record<string, unknown>))
  })

  it('with the password and its second step: the same', async () => {
    clock += 60_000
    const from = consoleBrowser()
    const landed = await signInAt(from, '/', passwordOnAuthHost)
    expect(landed.page.session.get()).toEqual({ status: 'signed-in', username })
    expect(bannerShown(landed)).toBe(false)
    expect(landed.gate.get().status).toBe('open')
    expect(landed.gateAsks.filter((path) => path.startsWith('/v2/me/device-grant'))).toEqual([])
    expect(landed.runtime.get().view).toEqual({ kind: 'devices', wants: null })
  })
})

describe('a sign-in older than the twelve hours', () => {
  it('no banner: the page goes to auth.cookrew.dev for the pass by itself, and a reload after it does not go again', async () => {
    clock += 60_000
    const from = consoleBrowser()
    const landed = await signInAt(from, '/', passkeyOnAuthHost)
    expect(bannerShown(landed)).toBe(false)

    // Half a day and a little later, the same browser opens the page again: still signed in (the key renews it), the pass is over.
    clock += GRANT_TTL_MS + 60_000
    const later = openPage(from, `/d/${MACHINE}`)
    await later.runtime.boot()
    await settle()
    expect(later.page.session.get()).toEqual({ status: 'signed-in', username })
    expect(bannerShown(later)).toBe(false)
    expect(later.gate.get().status).toBe('away')
    expect(later.doors).toEqual([])

    // The one proof, on the auth host: the password typed there.
    const back = await typePasswordOnAuthHost(site, later.page.went.at(-1) ?? '')
    const proved = openPage(from, new URL(back).pathname + new URL(back).search)
    await proved.runtime.boot()
    await settle()
    expect(proved.gate.get().status).toBe('open')
    expect(proved.doors).toEqual([MACHINE])

    // And a reload in the same browser: the pass is held, nothing is asked.
    const reload = openPage(from, '/')
    await reload.runtime.boot()
    await settle()
    expect(reload.gate.get().status).toBe('open')
    expect(reload.gateAsks.filter((path) => path.startsWith('/v2/me/device-grant'))).toEqual([])
  })
})
