/**
 * QA MATRIX FOR PAIRING A PHONE WITH ONE CODE (console /pair), END TO END, AGAINST REAL CODE.
 *
 * Real: the registry (router, join codes, accounts, tokens, limiter, keep/remove routes) over HTTP on
 * 127.0.0.1; the Mac's PhonePairing behind the Mac's real route handler (handlePhonePairRoutes) on its
 * own HTTP server; the phone's pairWithCode with the real console session (createConsoleSession), the
 * real console device key (consoleDevice: P-256 WebCrypto, id from the key's thumbprint) and the real
 * account-machines reader (relayAccountMachines).
 *
 * Faked, and only these:
 *   - the RELAY hop: it admits a caller with the registry's own relay gate (v2-canvas-relay.ts ·
 *     sessionGate().caller, the same signedIn questions the relay asks), refuses 401 without a live
 *     session, answers 404 for a machine that is not the caller's account's, and names the caller's
 *     device to the Mac in the relay's own header (relay canvas-policy.ts · callerDeviceHeaders);
 *   - PRESENCE: which Macs hold a relay line (online) is this test's map, since no Mac opens a real
 *     relay line here; the row itself comes from the real GET /v2/me/desktops;
 *   - the MAC'S "SAME WORDS" / "NOT THE SAME" HANDLER: it lives inside src/main/index.ts
 *     ('phone-pair:answer') and cannot be imported, so macSays() below reproduces it line for line
 *     (seal → keep at the registry → publish, or publish anyway for an answered refusal of a browser/
 *     phone listed on the account → else refuse; "not the same" = refuse + remove);
 *   - the clock (one shared clock, sleep advances it) and the owner pressing the button.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import http, { type IncomingMessage, type Server } from 'node:http'
import { mkdtempSync, rmSync } from 'node:fs'
import { randomBytes, randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { AddressInfo } from 'node:net'
import { createRegistry } from '../registry/src/server'
import { RegistryStore } from '../registry/src/store'
import { TransparencyLog } from '../registry/src/log'
import { IdentityService } from '../registry/src/identity'
import { DoorStore } from '../registry/src/doors'
import { StarStore } from '../registry/src/stars'
import { createV2 } from '../registry/src/v2-routes'
import type { V2Identity } from '../registry/src/v2-http'
import { sessionGate } from '../registry/src/v2-canvas-relay'
import { JOIN_CODE_TTL_MS } from '../registry/src/v2-join-codes'
import { callerDeviceHeaders, CANVAS_DEVICE_HEADER, CANVAS_DEVICE_NAME_HEADER } from '../relay/src/canvas-policy'
import { RELAY_SESSION_HEADER } from '../src/shared/machine-relay'
import { handlePhonePairRoutes, PhonePairing, PHONE_CODE_GUESSES } from '../src/main/phone-pairing'
import { PAIR_PAGE_COPY, pairWithCode, type ConsolePairDeps, type PairStage } from '../src/renderer/src/console/console-pair'
import { createConsoleSession, type ConsoleSession, type KeyValue, type RegistryCall } from '../src/renderer/src/console/console-session'
import { consoleDevice, type ConsoleDevice, type StoredDevice } from '../src/renderer/src/console/device-key'
import { relayAccountMachines } from '../src/renderer/src/relay-machines'
import type { MachineScope } from '../src/renderer/src/machine-scope'
import type { Http } from '../src/renderer/src/account-pair-client'

const PASSWORD = 'correct horse battery staple'
const CONSOLE = 'https://console.cookrew.dev'
const IPHONE_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1'

/* ── the clock, shared by registry, Macs and phone ─────────────────────────── */

let clock = Date.now()
const now = (): number => clock

/* ── the registry ───────────────────────────────────────────────────────────── */

interface World {
  readonly origin: string
  readonly v2: V2Identity
  close(): Promise<void>
}

/** As tests/support/grant-world.ts, with the join limiter left at its real default when asked. */
async function makeWorld(options: { realJoinLimit?: boolean } = {}): Promise<World> {
  const dir = mkdtempSync(path.join(tmpdir(), 'pair-qa-'))
  const v2 = createV2(dir, {
    now,
    limits: {
      accountsPerMinute: 1000,
      sessionsPerMinute: 1000,
      lookupsPerMinute: 1000,
      joinCodesPerHour: 1000,
      renewPerMinute: 1000,
      ...(options.realJoinLimit ? {} : { joinPerMinute: 1000 })
    }
  })
  const server: Server = createRegistry({
    store: new RegistryStore(dir),
    log: new TransparencyLog(dir),
    identity: new IdentityService(dir),
    doors: new DoorStore(dir, { allowPrivate: true }),
    stars: new StarStore(dir),
    v2
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  return {
    origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    v2,
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections()
        server.close(() => {
          rmSync(dir, { recursive: true, force: true })
          resolve()
        })
      })
  }
}

interface Answer {
  readonly status: number
  readonly body: unknown
}

async function call(origin: string, method: string, p: string, body?: unknown, headers: Record<string, string> = {}): Promise<Answer> {
  try {
    const response = await fetch(`${origin}${p}`, {
      method,
      headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...headers },
      ...(body === undefined ? {} : { body: JSON.stringify(body) })
    })
    const text = await response.text()
    let parsed: unknown = null
    try {
      parsed = text ? JSON.parse(text) : null
    } catch {
      parsed = null
    }
    return { status: response.status, body: parsed }
  } catch {
    return { status: 0, body: null }
  }
}
const bearer = (token: string): Record<string, string> => ({ authorization: `Bearer ${token}` })
const rec = (value: unknown): Record<string, unknown> => (typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {})

/* ── a Mac: its account session, its PhonePairing behind its real routes ──── */

interface Mac {
  readonly id: string
  readonly name: string
  readonly username: string
  readonly token: string
  readonly pairing: PhonePairing
  readonly origin: string
  online: boolean
}

const servers: Server[] = []

async function macServer(id: string, pairing: PhonePairing): Promise<string> {
  const server = http.createServer((request, response) => {
    // The relay named the device; nothing the caller wrote did.
    const named = request.headers[CANVAS_DEVICE_HEADER]
    const name = request.headers[CANVAS_DEVICE_NAME_HEADER]
    void handlePhonePairRoutes({
      request,
      response,
      method: request.method ?? 'GET',
      path: (request.url ?? '/').split('?')[0],
      deviceId: typeof named === 'string' ? named : null,
      deviceName: typeof name === 'string' ? name : null,
      pairing,
      machine: () => id
    }).then((handled) => {
      if (!handled) {
        response.statusCode = 404
        response.end()
      }
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  servers.push(server)
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`
}

const desktopJwk = (): Record<string, string> => ({ kty: 'OKP', crv: 'Ed25519', x: randomBytes(32).toString('base64url') })

let n = 0
/** An account with a password, its first Mac signed in and filed as a desktop. */
async function account(world: World, prefix = 'qa'): Promise<{ username: string; mac: Mac }> {
  const username = `${prefix}${++n}${randomBytes(2).toString('hex')}`
  const device = { id: randomUUID(), kind: 'desktop', name: 'Mac', jwk: desktopJwk() }
  const made = await world.v2.accounts.create({ username, password: PASSWORD, device })
  if (!made.ok) throw new Error(made.reason)
  return { username, mac: await signedInMac(world, username, device.id, 'Mac') }
}

async function signedInMac(world: World, username: string, id: string, name: string): Promise<Mac> {
  const session = world.v2.accounts.startSession(username, id, { verifiedBy: 'passkey' })
  if (session === null) throw new Error('no Mac session')
  const token = world.v2.tokens.mintSession(username, id, session.jti).token
  const filed = await call(world.origin, 'PUT', `/v2/me/desktops/${id}`, { name, workspaces: [] }, bearer(token))
  if (filed.status !== 204) throw new Error(`desktop not filed: ${filed.status}`)
  const pairing = new PhonePairing({ now })
  return { id, name, username, token, pairing, origin: await macServer(id, pairing), online: true }
}

async function secondMac(world: World, username: string, name: string): Promise<Mac> {
  const id = randomUUID()
  const attached = world.v2.accounts.attachDevice(username, { id, kind: 'desktop', name, jwk: desktopJwk() })
  if (!attached.ok) throw new Error(attached.reason)
  return signedInMac(world, username, id, name)
}

/** New device → A phone: the Mac mints the account's PLAIN join code under step-up and arms its pairing with it (account-ipc.ts · mintPairInvite). */
async function mintPhoneCode(world: World, mac: Mac): Promise<string> {
  const minted = await call(world.origin, 'POST', '/v2/me/join-codes', { current: PASSWORD }, bearer(mac.token))
  if (minted.status !== 201) throw new Error(`mint answered ${minted.status} ${JSON.stringify(minted.body)}`)
  const { code, expiresAt } = rec(minted.body) as { code: string; expiresAt: number }
  mac.pairing.arm(code, expiresAt)
  return code
}

/** AccountV2.answerPhone (src/main/account-v2.ts:1422) as the Mac's handler reads its result. */
async function answerPhone(world: World, mac: Mac, deviceId: string, answer: 'keep' | 'remove'): Promise<{ ok: true } | { ok: false; reason: string }> {
  const r = await call(world.origin, 'POST', `/v2/me/phones/${encodeURIComponent(deviceId)}/${answer}`, {}, bearer(mac.token))
  if (r.status >= 200 && r.status < 300) return { ok: true }
  return { ok: false, reason: r.status === 0 ? 'offline' : r.status === 401 ? 'session-expired' : r.status === 429 ? 'rate_limited' : String(rec(r.body).error ?? 'unknown') }
}

/**
 * src/main/index.ts 'phone-pair:answer' (lines ~11103-11142 at the time of writing), reproduced: it
 * lives inside main's index.ts and cannot be imported. The handout is the console page of this Mac,
 * its connect code in the fragment.
 */
async function macSays(world: World, mac: Mac, deviceId: string, same: boolean): Promise<{ ok: boolean; reason?: string; joined?: string }> {
  if (!same) {
    mac.pairing.refuse(deviceId)
    // Nothing handed over; the device that joined is named so the owner can remove it in Devices.
    const me = await call(world.origin, 'GET', '/v2/me', undefined, bearer(mac.token))
    const devices = (me.status === 200 ? (rec(me.body).devices ?? []) : []) as { id: string; name: string; current?: boolean }[]
    const joined = devices.find((d) => d.id === deviceId) ?? null
    return { ok: true, ...(joined && !joined.current ? { joined: joined.name } : {}) }
  }
  const sealed = await mac.pairing.seal(deviceId, { url: handoutOf(mac), machine: mac.id })
  if (!sealed) {
    mac.pairing.refuse(deviceId)
    await answerPhone(world, mac, deviceId, 'remove')
    return { ok: false, reason: 'unknown' }
  }
  const kept = await answerPhone(world, mac, deviceId, 'keep')
  const answered = !kept.ok && kept.reason !== 'offline' && kept.reason !== 'session-expired' && kept.reason !== 'rate_limited'
  const known = answered ? await signedInDeviceOfAccount(world, mac, deviceId) : false
  if (!kept.ok && !known) {
    mac.pairing.refuse(deviceId)
    return { ok: false, reason: kept.reason }
  }
  return { ok: mac.pairing.publish(deviceId) }
}

async function signedInDeviceOfAccount(world: World, mac: Mac, deviceId: string): Promise<boolean> {
  const me = await call(world.origin, 'GET', '/v2/me', undefined, bearer(mac.token))
  if (me.status !== 200) return false
  const devices = (rec(me.body).devices ?? []) as { id: string; kind: string }[]
  return devices.some((d) => d.id === deviceId && (d.kind === 'browser' || d.kind === 'phone'))
}

const handoutOf = (mac: Mac): string => `${CONSOLE}/d/${mac.id}#code=connect-${mac.id.slice(0, 8)}`

/* ── the relay hop ─────────────────────────────────────────────────────────── */

function relayTo(world: World, macs: readonly Mac[], session: () => string | null, macId: string): Http {
  const post = async (p: string, body: unknown): Promise<Answer> => {
    const token = session()
    if (token === null || token === '') return { status: 401, body: { error: 'unauthenticated' } }
    const caller = sessionGate(world.v2).caller({ headers: { [RELAY_SESSION_HEADER]: token } } as unknown as IncomingMessage)
    if (caller === null) return { status: 401, body: { error: 'unauthenticated' } }
    // NOT YOURS READS AS NOT THERE.
    if (!caller.machines.includes(macId)) return { status: 404, body: { error: 'not_found' } }
    const mac = macs.find((m) => m.id === macId)
    if (mac === undefined || !mac.online) return { status: 503, body: { error: 'no_link' } }
    return call(mac.origin, 'POST', p, body, callerDeviceHeaders(caller.device))
  }
  return { get: async () => ({ status: 404, body: null }), post }
}

/* ── a phone's browser on the console ─────────────────────────────────────── */

const memory = (): KeyValue & { map: Map<string, string> } => {
  const map = new Map<string, string>()
  return { map, getItem: (k) => map.get(k) ?? null, setItem: (k, v) => void map.set(k, v), removeItem: (k) => void map.delete(k) }
}

interface Phone {
  readonly session: ConsoleSession
  readonly registry: RegistryCall
  device(): Promise<ConsoleDevice>
  freshDevice(): Promise<void>
  held(): StoredDevice | null
}

/** One browser: its IndexedDB key (in memory), its localStorage session, wired as console-wiring.ts wires them. */
function phoneBrowser(world: World): Phone {
  let stored: StoredDevice | null = null
  const keys = {
    load: async () => stored,
    claim: async (device: StoredDevice, usable: (held: StoredDevice) => boolean) => {
      if (stored !== null && usable(stored)) return stored
      stored = device
      return device
    },
    clear: async () => {
      stored = null
    }
  }
  let minted: Promise<ConsoleDevice> | null = null
  const device = (): Promise<ConsoleDevice> => {
    minted ??= consoleDevice({ ...keys, userAgent: IPHONE_UA })
    return minted
  }
  const registry: RegistryCall = (method, p, body, headers) => call(world.origin, method, p, body, headers)
  const session = createConsoleSession({
    registry,
    authOrigin: 'https://auth.cookrew.dev',
    device,
    forgetDevice: async () => {
      minted = null
      await keys.clear()
    },
    kept: memory(),
    pending: memory(),
    navigate: () => undefined,
    now,
    setTimer: () => null,
    clearTimer: () => undefined
  })
  return {
    session,
    registry,
    device,
    // console-wiring.ts · freshDevice
    freshDevice: async () => {
      if (session.get().status === 'signed-in') return
      minted = null
      await keys.clear()
    },
    held: () => stored
  }
}

/** This browser signed in to an account on the console (auth host round trip, done in-process). */
async function signIn(world: World, phone: Phone, username: string): Promise<string> {
  const d = await phone.device()
  const attached = world.v2.accounts.attachDevice(username, d.payload)
  if (!attached.ok) throw new Error(attached.reason)
  const s = world.v2.accounts.startSession(username, d.id, { verifiedBy: 'passkey', via: 'console' })
  if (s === null) throw new Error('no session')
  const t = world.v2.tokens.mintSession(username, d.id, s.jti, undefined, 'console')
  phone.session.joined({ token: t.token, exp: t.exp, username, deviceId: d.id })
  return d.id
}

/** The owner at the Mac: what they press when the words show there, and what both screens showed. */
interface Owner {
  answer: 'same' | 'not' | 'never'
  mac: Mac | null
  macWords: readonly string[] | null
  acted: boolean
  said?: { ok: boolean; reason?: string; joined?: string }
}

function pairDeps(world: World, phone: Phone, macs: readonly Mac[], owner: Owner): ConsolePairDeps {
  const scope = (): MachineScope => ({ machineId: null, slug: '', relay: { origin: world.origin, session: () => phone.session.token(), refused: () => undefined } })
  // Presence is the relay's to know: the real rows, marked online when that Mac holds its line here.
  const withPresence = async (input: string, init: RequestInit): Promise<Response> => {
    const response = await fetch(input, init)
    if (!response.ok) return response
    const rows = (await response.json()) as Record<string, unknown>[]
    const marked = rows.map((row) => ({ ...row, online: macs.some((m) => m.id === (row.id ?? row.deviceId) && m.online) }))
    return new Response(JSON.stringify(marked), { status: 200, headers: { 'content-type': 'application/json' } })
  }
  return {
    registry: phone.registry,
    // ConsolePairPage.tsx · readWho
    who: async () => {
      await phone.session.boot().catch(() => undefined)
      const state = phone.session.get()
      return state.status === 'signed-in' ? { status: 'signed-in', username: state.username } : { status: 'signed-out' }
    },
    freshDevice: phone.freshDevice,
    device: phone.device,
    joined: (held) => phone.session.joined(held),
    machines: () => relayAccountMachines(scope(), withPresence),
    machine: (machineId) => relayTo(world, macs, () => phone.session.token(), machineId),
    consoleOrigin: CONSOLE,
    sleep: async (ms) => {
      clock += ms
      const mac = owner.mac
      if (owner.acted || owner.answer === 'never' || mac === null) return
      const waiting = mac.pairing.waiting()
      if (waiting === null) return
      owner.macWords = waiting.words
      owner.acted = true
      owner.said = await macSays(world, mac, waiting.deviceId, owner.answer === 'same')
    },
    now
  }
}

interface Run {
  readonly last: PairStage
  readonly seen: PairStage[]
  readonly owner: Owner
}

type Variant = (world: World, phone: Phone, macs: readonly Mac[]) => Partial<ConsolePairDeps>

async function pair(world: World, phone: Phone, macs: readonly Mac[], typed: string, answer: Owner['answer'] = 'same', armedMac: Mac | null = macs[0] ?? null, variant?: Variant): Promise<Run> {
  const owner: Owner = { answer, mac: armedMac, macWords: null, acted: false }
  const seen: PairStage[] = []
  const deps = { ...pairDeps(world, phone, macs, owner), ...(variant ? variant(world, phone, macs) : {}) }
  const last = await pairWithCode(deps, typed, (stage) => seen.push(stage))
  return { last, seen, owner }
}

/** What the person saw, for a failing expectation's message. */
const told = (run: Run): string => `${run.seen.map((s) => s.kind).join(' → ')} | last: ${JSON.stringify(run.last)}`
const phoneWords = (run: Run): readonly string[] | null => {
  const words = run.seen.find((s) => s.kind === 'words')
  return words?.kind === 'words' ? words.words : null
}

function expectDone(run: Run, mac: Mac): void {
  expect(run.last, told(run)).toEqual({ kind: 'done', url: handoutOf(mac) })
  expect(phoneWords(run), 'both screens show the same six words').toEqual(run.owner.macWords)
  expect(phoneWords(run)).toHaveLength(6)
}

function expectProblem(run: Run, message: string, action?: string): void {
  expect(run.last.kind, told(run)).toBe('problem')
  if (run.last.kind !== 'problem') return
  expect(run.last.message, told(run)).toBe(message)
  if (action !== undefined) expect(run.last.action, told(run)).toBe(action)
}

const deviceOn = (world: World, username: string, id: string) => world.v2.accounts.get(username)?.devices.find((d) => d.id === id)
const liveCode = (world: World, username: string): string | null => world.v2.joinCodes.liveFor(username)?.code ?? null

/* ── the matrix ────────────────────────────────────────────────────────────── */

let world: World
beforeAll(async () => {
  world = await makeWorld()
})
afterAll(async () => {
  await world.close()
  await Promise.all(servers.map((s) => new Promise<void>((resolve) => {
    s.closeAllConnections()
    s.close(() => resolve())
  })))
})

describe('phone pairing QA matrix (real registry, real Mac pairing, real console code)', () => {
  it('1. a fresh browser that never signed in joins, sees the same words, and opens the Mac', async () => {
    const { username, mac } = await account(world)
    const code = await mintPhoneCode(world, mac)
    const phone = phoneBrowser(world)
    const run = await pair(world, phone, [mac], code)
    const id = phone.held()?.id ?? ''
    // Registry state, whatever the page said.
    const after = deviceOn(world, username, id)
    expect(liveCode(world, username), 'the code was spent at the registry').toBeNull()
    expect(after?.kind, `the phone is on the account (${told(run)})`).toBe('phone')
    expectDone(run, mac)
    expect(after?.phonePending, 'the Mac kept the phone').toBeUndefined()
  })

  it('2. a browser already signed in to the same account pairs without spending the code', async () => {
    const { username, mac } = await account(world)
    const code = await mintPhoneCode(world, mac)
    const phone = phoneBrowser(world)
    const id = await signIn(world, phone, username)
    const run = await pair(world, phone, [mac], code)
    expectDone(run, mac)
    expect(run.seen.map((s) => s.kind)).not.toContain('joining')
    expect(deviceOn(world, username, id)?.kind).toBe('phone')
    // NOTE: the registry code is still live after the pairing; it dies on its own at ten minutes.
    expect(liveCode(world, username)).toBe(code)
  })

  it('3. a browser signed in to ANOTHER account: code not spent; signed out, the same code works', async () => {
    const { username, mac } = await account(world)
    const other = await account(world, 'other')
    const code = await mintPhoneCode(world, mac)
    const phone = phoneBrowser(world)
    await signIn(world, phone, other.username)
    const first = await pair(world, phone, [mac, other.mac], code)
    // 'retry': the code was spent nowhere, so the page keeps it in the field for the sign-out and a second try.
    expectProblem(first, PAIR_PAGE_COPY.NO_COMPUTER_AS(other.username), 'retry')
    expect(liveCode(world, username), 'code not spent').toBe(code)
    await phone.session.signOut()
    await phone.freshDevice()
    const second = await pair(world, phone, [mac, other.mac], code)
    expectDone(second, mac)
  })

  it('4. a browser whose old key the account revoked, signed out, joins with a fresh key first try', async () => {
    const { username, mac } = await account(world)
    const phone = phoneBrowser(world)
    const oldId = await signIn(world, phone, username)
    await phone.session.signOut()
    world.v2.accounts.revokeDevice(username, oldId)
    const code = await mintPhoneCode(world, mac)
    const run = await pair(world, phone, [mac], code)
    expect(phone.held()?.id).not.toBe(oldId)
    expect(run.last.kind === 'problem' && run.last.message === PAIR_PAGE_COPY.USED_UP, `not refused as a revoked key: ${told(run)}`).toBe(false)
    expectDone(run, mac)
  })

  it('5. a browser whose old key belongs to another account, signed out, joins first try', async () => {
    const { mac } = await account(world)
    const other = await account(world, 'other')
    const phone = phoneBrowser(world)
    const oldId = await signIn(world, phone, other.username)
    await phone.session.signOut()
    const code = await mintPhoneCode(world, mac)
    const run = await pair(world, phone, [mac], code)
    expect(phone.held()?.id).not.toBe(oldId)
    expect(run.last.kind === 'problem' && run.last.message === PAIR_PAGE_COPY.USED_UP, `not refused as another's key: ${told(run)}`).toBe(false)
    expectDone(run, mac)
  })

  it('6. a typo (signed out) is BAD_CODE/retry and the real code still works next', async () => {
    const { username, mac } = await account(world)
    const code = await mintPhoneCode(world, mac)
    const phone = phoneBrowser(world)
    const typo = await pair(world, phone, [mac], code.slice(0, 8) + (code[8] === 'Z' ? 'Y' : 'Z'))
    expectProblem(typo, PAIR_PAGE_COPY.BAD_CODE, 'retry')
    expect(liveCode(world, username), 'the real code survives a typo').toBe(code)
    const real = await pair(world, phone, [mac], code)
    expectDone(real, mac)
  })

  it('7. a typo while signed in: the Mac says wrong (retry); the fifth burns the code', async () => {
    const { username, mac } = await account(world)
    const code = await mintPhoneCode(world, mac)
    const phone = phoneBrowser(world)
    await signIn(world, phone, username)
    const typo = code.slice(0, 8) + (code[8] === 'Z' ? 'Y' : 'Z')
    for (let i = 1; i < PHONE_CODE_GUESSES; i += 1) expectProblem(await pair(world, phone, [mac], typo), PAIR_PAGE_COPY.WRONG_HERE, 'retry')
    expectProblem(await pair(world, phone, [mac], typo), PAIR_PAGE_COPY.BURNED, 'new-code')
    // After that the real code finds no Mac on offer.
    expectProblem(await pair(world, phone, [mac], code), PAIR_PAGE_COPY.NO_COMPUTER_AS(username), 'retry')
  })

  it('8a. an expired code (signed out) says to get a new one (weakly: BAD_CODE, action retry)', async () => {
    const { mac } = await account(world)
    const code = await mintPhoneCode(world, mac)
    clock += JOIN_CODE_TTL_MS + 1000
    const run = await pair(world, phoneBrowser(world), [mac], code)
    // The registry answers a typo, a spent and an expired code alike (401), so the page cannot tell them apart.
    expectProblem(run, PAIR_PAGE_COPY.BAD_CODE, 'retry')
  })

  it('8b. an expired code (signed in) says to get a new one, not to sign out', async () => {
    const { username, mac } = await account(world)
    const code = await mintPhoneCode(world, mac)
    const phone = phoneBrowser(world)
    clock += JOIN_CODE_TTL_MS + 1000
    await signIn(world, phone, username)
    const run = await pair(world, phone, [mac], code)
    expectProblem(run, PAIR_PAGE_COPY.NO_COMPUTER_AS(username), 'retry')
  })

  it('9. the same code tried again after a success is used up', async () => {
    const { username, mac } = await account(world)
    const code = await mintPhoneCode(world, mac)
    const phone = phoneBrowser(world)
    await signIn(world, phone, username)
    expectDone(await pair(world, phone, [mac], code), mac)
    expectProblem(await pair(world, phone, [mac], code), PAIR_PAGE_COPY.NO_COMPUTER_AS(username), 'retry')
  })

  it('10. a sixth join in a minute from one address is RATE with a wait', async () => {
    const strict = await makeWorld({ realJoinLimit: true })
    try {
      const { mac } = await account(strict)
      await mintPhoneCode(strict, mac)
      const phone = phoneBrowser(strict)
      for (let i = 0; i < 5; i += 1) expectProblem(await pair(strict, phone, [mac], 'ZZZZ-ZZZZ'), PAIR_PAGE_COPY.BAD_CODE, 'retry')
      const sixth = await pair(strict, phone, [mac], 'ZZZZ-ZZZZ')
      expectProblem(sixth, PAIR_PAGE_COPY.RATE(60), 'retry')
      expect(sixth.last.kind === 'problem' && sixth.last.waitUntil).toBe(clock + 60_000)
    } finally {
      await strict.close()
    }
  })

  it('11a. "Not the same", signed-out path: REFUSED, nothing handed over; the joined phone stays on the account and the Mac names it', async () => {
    const { username, mac } = await account(world)
    const code = await mintPhoneCode(world, mac)
    const phone = phoneBrowser(world)
    const run = await pair(world, phone, [mac], code, 'not')
    const id = phone.held()?.id ?? ''
    expectProblem(run, PAIR_PAGE_COPY.REFUSED, 'new-code')
    expect(mac.pairing.result(id)).toEqual({ state: 'refused' })
    expect(run.owner.said).toEqual({ ok: true, joined: deviceOn(world, username, id)?.name })
    // By design now: the device that typed the code keeps a full account session until the owner removes it in Devices.
    expect(deviceOn(world, username, id)?.kind).toBe('phone')
    expect((await call(world.origin, 'GET', '/v2/me/desktops', undefined, bearer(phone.session.token() ?? ''))).status).toBe(200)
  })

  it('11b. "Not the same", signed-in path: REFUSED and the browser stays the owner’s', async () => {
    const { username, mac } = await account(world)
    const code = await mintPhoneCode(world, mac)
    const phone = phoneBrowser(world)
    const id = await signIn(world, phone, username)
    const run = await pair(world, phone, [mac], code, 'not')
    expectProblem(run, PAIR_PAGE_COPY.REFUSED, 'new-code')
    expect(deviceOn(world, username, id)?.kind).toBe('phone')
  })

  it('12b. the owner never answers (signed out): TIMED_OUT, not REMOVED', async () => {
    const { mac } = await account(world)
    const code = await mintPhoneCode(world, mac)
    expectProblem(await pair(world, phoneBrowser(world), [mac], code, 'never'), PAIR_PAGE_COPY.TIMED_OUT, 'new-code')
  })

  it('12c. the phone is removed from the account while it waits: REMOVED', async () => {
    const { username, mac } = await account(world)
    const code = await mintPhoneCode(world, mac)
    const phone = phoneBrowser(world)
    let removed = false
    const run = await pair(world, phone, [mac], code, 'never', mac, (w) => ({
      sleep: async (ms) => {
        clock += ms
        if (removed) return
        removed = true
        w.v2.accounts.revokeDevice(username, phone.held()?.id ?? '')
      }
    }))
    expectProblem(run, PAIR_PAGE_COPY.REMOVED, 'new-code')
  })

  it('12. the owner never answers: TIMED_OUT', async () => {
    const { username, mac } = await account(world)
    const code = await mintPhoneCode(world, mac)
    const phone = phoneBrowser(world)
    await signIn(world, phone, username)
    expectProblem(await pair(world, phone, [mac], code, 'never'), PAIR_PAGE_COPY.TIMED_OUT, 'new-code')
  })

  it('13a. the Mac dialog closed before the phone claims (signed in): NO_COMPUTER_AS, get a new code', async () => {
    const { username, mac } = await account(world)
    const code = await mintPhoneCode(world, mac)
    mac.pairing.clear()
    const phone = phoneBrowser(world)
    await signIn(world, phone, username)
    expectProblem(await pair(world, phone, [mac], code), PAIR_PAGE_COPY.NO_COMPUTER_AS(username), 'retry')
  })

  it('13b. the Mac dialog closed before the phone claims (signed out): NO_COMPUTER', async () => {
    const { mac } = await account(world)
    const code = await mintPhoneCode(world, mac)
    mac.pairing.clear()
    const run = await pair(world, phoneBrowser(world), [mac], code)
    expectProblem(run, PAIR_PAGE_COPY.NO_COMPUTER, 'new-code')
  })

  it('14. two Macs online, only the second armed: the armed one is found', async () => {
    const { username, mac } = await account(world)
    const studio = await secondMac(world, username, 'Mac Studio')
    const code = await mintPhoneCode(world, studio)
    const phone = phoneBrowser(world)
    await signIn(world, phone, username)
    const run = await pair(world, phone, [mac, studio], code, 'same', studio)
    expectDone(run, studio)
  })

  it('14b. two Macs, only the second armed, browser signed out: the armed one is found', async () => {
    const { username, mac } = await account(world)
    const studio = await secondMac(world, username, 'Mac Studio')
    const code = await mintPhoneCode(world, studio)
    const run = await pair(world, phoneBrowser(world), [mac, studio], code, 'same', studio)
    expectDone(run, studio)
  })

  it('15a. lowercase with a space instead of the dash is the same code (signed in)', async () => {
    const { username, mac } = await account(world)
    const code = await mintPhoneCode(world, mac)
    const phone = phoneBrowser(world)
    await signIn(world, phone, username)
    expectDone(await pair(world, phone, [mac], ` ${code.toLowerCase().replace('-', ' ')} `), mac)
  })

  it('15b. a pasted link with the code in its fragment', async () => {
    const { username, mac } = await account(world)
    const code = await mintPhoneCode(world, mac)
    const phone = phoneBrowser(world)
    await signIn(world, phone, username)
    expectDone(await pair(world, phone, [mac], `${CONSOLE}/pair#${code}`), mac)
  })

  it('15c. a console sign-in from earlier today (token past its fifteen minutes) renews and pairs', async () => {
    const { username, mac } = await account(world)
    const phone = phoneBrowser(world)
    await signIn(world, phone, username)
    clock += 20 * 60 * 1000
    const code = await mintPhoneCode(world, mac)
    expectDone(await pair(world, phone, [mac], code), mac)
  })

  it('15d. after "Not the same" (signed out), a new code pairs: the page is now signed in by the join', async () => {
    const { username, mac } = await account(world)
    const phone = phoneBrowser(world)
    const first = await pair(world, phone, [mac], await mintPhoneCode(world, mac), 'not')
    expect(first.last.kind).toBe('problem')
    expect(phone.session.get()).toEqual({ status: 'signed-in', username })
    const second = await pair(world, phone, [mac], await mintPhoneCode(world, mac))
    expectDone(second, mac)
  })

  it('15e. a browser the owner removed elsewhere (kept token still fresh): SESSION_ENDED; signed out, the same code pairs', async () => {
    const { username, mac } = await account(world)
    const phone = phoneBrowser(world)
    const id = await signIn(world, phone, username)
    world.v2.accounts.revokeDevice(username, id)
    const code = await mintPhoneCode(world, mac)
    expectProblem(await pair(world, phone, [mac], code), PAIR_PAGE_COPY.SESSION_ENDED, 'sign-out')
    expect(liveCode(world, username)).toBe(code)
    await phone.session.signOut()
    await phone.freshDevice()
    expectDone(await pair(world, phone, [mac], code), mac)
  })

  it('15f. two presses of Pair at once (signed in): one pairs, the other does not break it', async () => {
    const { username, mac } = await account(world)
    const code = await mintPhoneCode(world, mac)
    const phone = phoneBrowser(world)
    await signIn(world, phone, username)
    const [a, b] = await Promise.all([pair(world, phone, [mac], code), pair(world, phone, [mac], code)])
    const done = [a, b].filter((r) => r.last.kind === 'done')
    expect(done.length, `${told(a)} || ${told(b)}`).toBe(1)
  })
})

/* ── a guard: the trusted-phone code is not this flow ────────────────────── */

describe('a PHONE-PURPOSE join code still cannot carry this flow (do not re-wire it)', () => {
  it('a phone joined with a phone-purpose code is not kept yet: no machine list, no relay', async () => {
    const { username, mac } = await account(world)
    const minted = await call(world.origin, 'POST', '/v2/me/join-codes', { current: PASSWORD, purpose: 'phone' }, bearer(mac.token))
    const code = String(rec(minted.body).code)
    const phone = phoneBrowser(world)
    const d = await phone.device()
    const proof = Buffer.from(await d.sign(new TextEncoder().encode(`cookrew-join/1 ${code} ${d.id.toLowerCase()}`))).toString('base64url')
    const joined = await call(world.origin, 'POST', '/v2/join', { code, device: { ...d.payload, kind: 'phone' }, proof })
    expect(joined.status).toBe(201)
    const token = String(rec(joined.body).token)
    expect(deviceOn(world, username, d.id)?.phonePending?.by).toBe(mac.id)
    // registry/src/v2-http.ts · signedIn: "A PHONE NOT KEPT YET OPENS NOTHING" — and Keep comes only after a claim through the relay.
    expect((await call(world.origin, 'GET', '/v2/me/desktops', undefined, bearer(token))).status).toBe(401)
    expect(sessionGate(world.v2).caller({ headers: { [RELAY_SESSION_HEADER]: token } } as unknown as IncomingMessage)).toBeNull()
  })
})
