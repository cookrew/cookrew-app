import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { randomBytes } from 'node:crypto'
import { SESSION_ABSOLUTE_MS } from '../registry/src/v2-session-age'
import { storageGrants, type Http } from '../src/renderer/src/account-pair-client'
import { createConsoleGate } from '../src/renderer/src/console/console-gate'
import { createConsoleRuntime, ENDED_COPY, type DoorAnswer, type ConsoleRuntime } from '../src/renderer/src/console/console-runtime'
import type { ConsoleDevicesState } from '../src/renderer/src/console/console-devices'
import { consoleRoutePath, parseConsoleRoute, type ConsoleRoute } from '../src/renderer/src/console/console-route'
import { HANDED_CODE_KEY, landHandedCode, takeHandedCode } from '../src/renderer/src/console/handed-code'
import { bearer, bootAuthSite, Client, PASSWORD, desktopDevice, type AuthSite } from './support/auth-site-harness'
import { browser as newBrowser, memory, openConsolePage, type Browser, type ConsolePage } from './support/console-client'
import { b64u, getAssertion, GET_FLAGS_VERIFIED, p256 } from './support/webauthn'

/**
 * THE BROWSER'S PAIRINGS OUTLIVE ITS SIGN-IN (QA 2026-12-04, F2 and F6).
 *
 * A machine's connect code (cr_code:<machine>), and a code a machine's own screen handed over in
 * its link (#code=), are this browser's pairings with that machine. A sign-in that ends (its time
 * ran out, it was signed out here or elsewhere) and is made again as the SAME account must find
 * them where they were: erasing them is what made a paired browser "have none with it yet". Only
 * a DIFFERENT account signing in on this browser lets them go. What was this sign-in's alone (the
 * door keys it was let in with, cr_token:*) goes with it.
 */

const MACHINE = '33333333-3333-4333-8333-333333333333'
const CODE = 'c'.repeat(43)
let clock = Date.UTC(2026, 11, 5, 12, 0, 0)
const now = (): number => clock
let site: AuthSite
let touches = 0
const keys = { owner: { pair: p256(), id: randomBytes(16) }, other: { pair: p256(), id: randomBytes(16) } }

interface Tab extends Browser {
  readonly grants: ReturnType<typeof memory>
  readonly tab: ReturnType<typeof memory>
}
const newTab = (): Tab => ({ ...newBrowser(), grants: memory(), tab: memory() })

interface Opened {
  readonly page: ConsolePage
  readonly runtime: ConsoleRuntime
}

/** The console's page in this browser, wired as console-wiring.ts wires it: pairings in `kept`, a handed code in the tab. */
function openPage(from: Tab, address: string): Opened {
  const page = openConsolePage(site, now, from)
  const registry: Http = {
    get: async (path) => page.registry('GET', path, undefined, bearer((await page.session.fresh()) ?? '')),
    post: async (path, body) => page.registry('POST', path, body, bearer((await page.session.fresh()) ?? ''))
  }
  const at = new URL(address, 'https://console.invalid')
  let route: ConsoleRoute = parseConsoleRoute(at.pathname, at.search)
  // The fragment is read off the address at boot (console-wiring.ts · takeHandedCode).
  takeHandedCode({ hash: at.hash, route, pending: from.tab })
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
  const listeners = new Set<() => void>()
  const listed: ConsoleDevicesState = { status: 'ready', machines: [{ id: MACHINE, name: 'Studio Mac', os: 'darwin', online: true, lastSeenAt: 1, standing: 'reading', say: null, workspaces: [], counts: null, view: null }], error: null }
  const machineKeys = (): string[] => [...from.kept.all.keys()].filter((key) => key.startsWith('cr_code:') || key.startsWith('cr_token:'))
  const runtime = createConsoleRuntime({
    session: page.session,
    gate,
    devices: { get: () => listed, subscribe: () => () => undefined, start: () => () => undefined, gateChanged: () => undefined },
    router: {
      get: () => route,
      subscribe: (listener) => {
        listeners.add(listener)
        return () => void listeners.delete(listener)
      },
      go: (next) => {
        route = next
        for (const listener of listeners) listener()
      }
    },
    // The door files a handed code for the machine it is opening (console-wiring.ts · createMachineDoor).
    openDoor: async (machineId) => {
      landHandedCode({ machineId, pending: from.tab, kept: from.kept, keyFor: (id) => `cr_code:${id}` })
      return new Promise<DoorAnswer>(() => undefined)
    },
    forgetDoor: () => undefined,
    enterScope: () => undefined,
    takeSeat: () => undefined,
    // A different account: everything of this browser's machines, the tab's handed code too.
    forgetMachines: () => {
      for (const key of machineKeys()) from.kept.removeItem(key)
      from.tab.removeItem(HANDED_CODE_KEY)
    },
    // A sign-in ended: only what was that sign-in's own, its door keys.
    forgetSitting: () => {
      for (const key of machineKeys()) if (key.startsWith('cr_token:')) from.kept.removeItem(key)
    },
    pairingsOwner: {
      read: () => from.kept.getItem('cr_console_account'),
      write: (username) => from.kept.setItem('cr_console_account', username)
    },
    now
  })
  return { page, runtime }
}

const settle = async (): Promise<void> => {
  for (let i = 0; i < 30; i += 1) await new Promise((resolve) => setTimeout(resolve, 0))
}

/** On the auth host, a passkey sign-in for this request: the address the browser comes back to. */
async function passkeyOnAuthHost(url: string, key = keys.owner): Promise<{ back: string; summary: Record<string, unknown> }> {
  const request = new URL(url).searchParams.get('request') ?? ''
  const auth = new Client(site, 'auth-page')
  const claimed = await auth.page('POST', '/auth/api/claim', null, { request })
  const asked = await auth.page('GET', '/v2/sessions/passkey/options', request)
  const done = await auth.page('POST', '/v2/sessions/passkey', request, {
    credential: getAssertion({ pair: key.pair, credentialId: key.id, challenge: String(asked.body.challenge), origin: site.A, rpId: 'localhost', signCount: (touches += 1), flags: GET_FLAGS_VERIFIED })
  })
  expect(done.body.status, done.text).toBe('authorized')
  return { back: String((done.body.handoff as { url: string }).url), summary: claimed.body }
}

async function back(from: Tab, url: string): Promise<Opened> {
  const at = new URL(url)
  const landed = openPage(from, `${at.pathname}${at.search}`)
  await landed.runtime.boot()
  await settle()
  return landed
}

/** A browser signs in at an address, with a passkey of `key`'s account. */
async function signIn(from: Tab, address: string, key = keys.owner): Promise<Opened> {
  const first = openPage(from, address)
  await first.runtime.boot()
  await settle()
  if (first.page.session.get().status !== 'signed-in') {
    if (first.page.went.length === 0) expect((await first.runtime.signIn()).ok).toBe(true)
    return back(from, (await passkeyOnAuthHost(first.page.went.at(-1) ?? '', key)).back)
  }
  return first
}

beforeAll(async () => {
  site = await bootAuthSite({ split: true, now })
  for (const [name, key] of [['pairowner', keys.owner], ['someoneelse', keys.other]] as const) {
    const made = await new Client(site, name).call(site.API, 'POST', '/v2/accounts', { username: name, password: PASSWORD, device: desktopDevice(`${name} Mac`).payload })
    expect(made.status, made.text).toBe(201)
    expect(site.v2.factors.store.addPasskey(name, { credentialId: b64u(key.id), jwk: key.pair.publicJwk, name: 'Pixel', signCount: 0 }).ok).toBe(true)
  }
})

afterAll(async () => {
  await site.close()
})

describe('the pairings outlive the sign-in', () => {
  it('signing out on purpose keeps them; only what was that sign-in’s goes', async () => {
    const from = newTab()
    const signed = await signIn(from, '/')
    from.kept.setItem(`cr_code:${MACHINE}`, CODE)
    from.kept.setItem(`cr_token:${MACHINE}`, 'door-key')
    await signed.runtime.signOut()
    await settle()
    expect(from.kept.getItem(`cr_code:${MACHINE}`)).toBe(CODE)
    expect(from.kept.getItem(`cr_token:${MACHINE}`)).toBeNull()
  })

  it('a sign-in that ended (thirty days) and is made again as the same account finds them where they were', async () => {
    const from = newTab()
    await signIn(from, '/')
    from.kept.setItem(`cr_code:${MACHINE}`, CODE)
    clock += SESSION_ABSOLUTE_MS + 60_000
    const later = openPage(from, `/d/${MACHINE}`)
    await later.runtime.boot()
    await settle()
    expect(from.kept.getItem(`cr_code:${MACHINE}`)).toBe(CODE)
    const home = await back(from, (await passkeyOnAuthHost(later.page.went.at(-1) ?? '')).back)
    expect(home.page.session.get()).toEqual({ status: 'signed-in', username: 'pairowner' })
    expect(from.kept.getItem(`cr_code:${MACHINE}`)).toBe(CODE)
  })

  it('a different account signing in on this browser lets them go', async () => {
    const from = newTab()
    const signed = await signIn(from, '/')
    from.kept.setItem(`cr_code:${MACHINE}`, CODE)
    await signed.runtime.signOut()
    await settle()
    // Its own key: a key is one account's (another account's sign-in on a key already taken is refused, F-new).
    await signIn({ ...from, keys: newBrowser().keys }, '/', keys.other)
    expect(from.kept.getItem(`cr_code:${MACHINE}`)).toBeNull()
  })
})

describe('a pairing link opened signed out', () => {
  it('keeps its code through the sign-in at auth.cookrew.dev, and files it for its machine after', async () => {
    const from = newTab()
    const first = openPage(from, `/d/${MACHINE}#code=${CODE}`)
    await first.runtime.boot()
    await settle()
    expect(first.page.session.get().status).toBe('signed-out')
    expect(from.tab.getItem(HANDED_CODE_KEY)).not.toBeNull()
    expect((await first.runtime.signIn()).ok).toBe(true)
    const home = await back(from, (await passkeyOnAuthHost(first.page.went.at(-1) ?? '')).back)
    expect(home.page.session.get().status).toBe('signed-in')
    // Back at the machine, its door was asked, and the code is filed where its sealed session looks.
    expect(from.kept.getItem(`cr_code:${MACHINE}`)).toBe(CODE)
    expect(from.tab.getItem(HANDED_CODE_KEY)).toBeNull()
  })
})

describe('an ended sign-in says why', () => {
  it('the page sends it to auth.cookrew.dev with the reason, and the auth host is told it', async () => {
    const from = newTab()
    await signIn(from, '/')
    clock += SESSION_ABSOLUTE_MS + 60_000
    const later = openPage(from, '/')
    await later.runtime.boot()
    await settle()
    expect(later.runtime.get().notice).toBe(ENDED_COPY.expired)
    const { summary } = await passkeyOnAuthHost(later.page.went.at(-1) ?? '')
    expect(summary.ended).toBe('expired')
  })

  it('when the page does not go on its own (a trip just failed), the sign-in view says why, with the way to auth', async () => {
    const from = newTab()
    await signIn(from, '/')
    clock += SESSION_ABSOLUTE_MS + 60_000
    const later = openPage(from, '/')
    await later.runtime.boot()
    await settle()
    const state = new URL(later.page.went.at(-1) ?? '').searchParams.get('request')
    expect(state).not.toBeNull()
    // The person cancelled on the auth host and came back: the page stays, and says why.
    const pending = (JSON.parse(from.kept.getItem('cr_console_auth') ?? '[]') as { state: string }[]).at(-1) ?? { state: '' }
    const returned = openPage(from, `/auth/complete?error=cancelled&state=${pending.state}`)
    await returned.runtime.boot()
    await settle()
    expect(returned.runtime.get().view).toEqual({ kind: 'sign-in' })
    expect(returned.page.went).toEqual([])
    expect(ENDED_COPY.neutral).toMatch(/auth\.cookrew\.dev|Sign in/)
  })
})

describe('a browser removed from the account', () => {
  it('is sent to sign in again, says why, and comes back signed in on a fresh key', async () => {
    const from = newTab()
    const signed = await signIn(from, '/')
    const old = (await signed.page.device()).id
    expect(site.v2.accounts.revokeDevice('pairowner', old)).toEqual({ ok: true })
    clock += 20 * 60_000
    const later = openPage(from, '/')
    await later.runtime.boot()
    await settle()
    expect(later.runtime.get().notice).toBe(ENDED_COPY.removed)
    expect(later.page.went).toHaveLength(1)
    const { back: home, summary } = await passkeyOnAuthHost(later.page.went[0])
    expect(summary.ended).toBe('removed')
    const landed = await back(from, home)
    expect(landed.page.session.get()).toEqual({ status: 'signed-in', username: 'pairowner' })
    expect((await landed.page.device()).id).not.toBe(old)
    // And the sign-in works: the account answers it.
    const token = await landed.page.session.fresh()
    const me = await landed.page.registry('POST', '/v2/me/device-grant/options', {}, bearer(token ?? ''))
    expect(me.status, JSON.stringify(me.body)).toBe(200)
  })
})

describe('two sign-ins started in one tab', () => {
  it('(a page and its reload, as a removal can make them) both complete: coming back from either is this tab’s', async () => {
    const from = newTab()
    const one = openPage(from, '/')
    await one.runtime.boot()
    const two = openPage(from, '/')
    await two.runtime.boot()
    expect((await one.runtime.signIn()).ok).toBe(true)
    expect((await two.runtime.signIn()).ok).toBe(true)
    // The browser went where the FIRST sent it: that way back is still this tab's.
    const home = await back(from, (await passkeyOnAuthHost(one.page.went.at(-1) ?? '')).back)
    expect(home.page.session.get()).toEqual({ status: 'signed-in', username: 'pairowner' })
    expect(home.runtime.get().notice).toBeNull()
  })
})

describe('a tab whose session storage the way back did not keep', () => {
  it('(Chrome, coming back from a cross-origin-isolated auth host, can hand the page an older one) still completes its sign-in', async () => {
    const from = newTab()
    const first = openPage(from, `/d/${MACHINE}`)
    await first.runtime.boot()
    expect((await first.runtime.signIn()).ok).toBe(true)
    const { back: home } = await passkeyOnAuthHost(first.page.went.at(-1) ?? '')
    // Back in the same browser with an emptied tab storage: what lasts (localStorage, the key) is all there is.
    const landed = await back({ ...from, pending: memory(), tab: memory() }, home)
    expect(landed.page.session.get()).toEqual({ status: 'signed-in', username: 'pairowner' })
    expect(landed.runtime.get().notice).toBeNull()
  })

  it('a way back this browser never started is still spent by nobody', async () => {
    const from = newTab()
    const page = openPage(from, '/')
    await page.runtime.boot()
    const done = await page.page.session.complete({ code: 'a'.repeat(43), state: 'never-started', error: null })
    expect(done.ok).toBe(false)
    expect(page.page.session.get().status).toBe('signed-out')
  })
})

