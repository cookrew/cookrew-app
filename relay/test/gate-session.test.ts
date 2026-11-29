import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { IncomingMessage } from 'node:http'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { generateKeyPairSync, randomUUID } from 'node:crypto'
import { createV2 } from '../../registry/src/v2-routes'
import { SESSION_COOKIE, signedIn, type Signed, type V2Identity } from '../../registry/src/v2-http'
import { sessionGate } from '../../registry/src/v2-canvas-relay'
import type { CanvasGate, RelayCaller } from '../src/gate'
import { RELAY_SESSION_HEADER } from '../../src/shared/machine-relay'

/**
 * THE GATE IS signedIn, ASKED THE SAME TWO WAYS IT ALWAYS WAS.
 *
 * Before the relay was lifted out it called `signedIn` itself: for a desktop's
 * own line with the request as it came (cookie or Bearer, never a console
 * session), and on the relay path with the session header turned into a
 * Bearer, console sessions allowed. `sessionGate` must give exactly those
 * verdicts. Real sessions throughout — the account store and the token layer
 * are the shipping ones — and every kind of session the relay meets: a
 * desktop's, a phone's, a console page's, a phone not kept yet, and a revoked
 * device's, each presented as a Bearer, a cookie and the relay header.
 */

const PASSWORD = 'correct horse battery staple'
const USERNAME = 'gateowner'

type Kind = 'desktop' | 'phone' | 'console' | 'pending' | 'revoked'
type Shape = 'bearer' | 'cookie' | 'header'

const jwkOf = (): Record<string, string> =>
  generateKeyPairSync('ed25519').publicKey.export({ format: 'jwk' }) as Record<string, string>

const requestOf = (shape: Shape, token: string): IncomingMessage => {
  const headers =
    shape === 'bearer'
      ? { authorization: `Bearer ${token}` }
      : shape === 'cookie'
        ? { cookie: `${SESSION_COOKIE}=${token}` }
        : { [RELAY_SESSION_HEADER]: token }
  return { headers } as unknown as IncomingMessage
}

/**
 * What the relay used to compute from `signedIn`'s answer, field by field —
 * plus the two facts the sandbox lane added: the session id (a guest's
 * standing is asked about it) and a sandbox reaching only itself.
 */
const asCaller = (signed: Signed | null): RelayCaller | null =>
  signed === null
    ? null
    : {
        account: signed.account.username,
        tokenDevice: signed.claims.dev,
        device: { id: signed.device.id, name: signed.device.name },
        machines: signed.device.sandbox === undefined ? signed.account.devices.map((device) => device.id) : [signed.device.id],
        session: signed.claims.jti
      }

/** The relay path's question, exactly as v2-canvas-relay.ts asked it before the gate. */
const relayPathSignedIn = (request: IncomingMessage, v2: V2Identity): Signed | null => {
  const session = request.headers[RELAY_SESSION_HEADER]
  if (typeof session !== 'string' || session === '') return null
  return signedIn({ headers: { authorization: `Bearer ${session}` } } as IncomingMessage, v2, 'bearer', { console: true })
}

/**
 * Who is let in where, pinned: so a change that moved signedIn AND the gate
 * the same way still fails here.
 */
const ADMITTED: Record<Kind, { line: readonly Shape[]; caller: readonly Shape[] }> = {
  desktop: { line: ['bearer', 'cookie'], caller: ['header'] },
  phone: { line: ['bearer', 'cookie'], caller: ['header'] },
  console: { line: [], caller: ['header'] },
  pending: { line: [], caller: [] },
  revoked: { line: [], caller: [] }
}

let dir: string
let v2: V2Identity
let gate: CanvasGate
const tokens = new Map<Kind, string>()

/** A device of the account, signed in directly against the store. */
const signIn = (deviceId: string, via?: 'console'): string => {
  const session = v2.accounts.startSession(USERNAME, deviceId, via === undefined ? {} : { via })
  expect(session).not.toBeNull()
  return v2.tokens.mintSession(USERNAME, deviceId, session!.jti, undefined, via).token
}

const attach = (kind: 'phone' | 'browser', as: { phoneKeptBy?: string } = {}): string => {
  const id = randomUUID()
  const attached = v2.accounts.attachDevice(USERNAME, { id, kind, name: `Gate ${kind}`, jwk: jwkOf() }, as)
  expect(attached.ok).toBe(true)
  return id
}

beforeAll(async () => {
  dir = mkdtempSync(path.join(tmpdir(), 'relay-gate-session-'))
  v2 = createV2(dir, {
    secondStep: 'legacy',
    consoleOrigin: 'https://console.example',
    limits: { accountsPerMinute: 1000, sessionsPerMinute: 1000 }
  })
  gate = sessionGate(v2)
  const desktopId = randomUUID()
  const created = await v2.accounts.create({
    username: USERNAME,
    password: PASSWORD,
    device: { id: desktopId, kind: 'desktop', name: 'Gate Mac', jwk: jwkOf() }
  })
  expect(created.ok).toBe(true)
  tokens.set('desktop', signIn(desktopId))
  tokens.set('phone', signIn(attach('phone')))
  tokens.set('console', signIn(attach('browser'), 'console'))
  // Joined by a phone's code and not kept yet: its session opens nothing here.
  tokens.set('pending', signIn(attach('phone', { phoneKeptBy: desktopId })))
  const revokedId = attach('phone')
  tokens.set('revoked', signIn(revokedId))
  expect(v2.accounts.revokeDevice(USERNAME, revokedId).ok).toBe(true)
})

afterAll(() => {
  rmSync(dir, { recursive: true, force: true })
})

const KINDS: readonly Kind[] = ['desktop', 'phone', 'console', 'pending', 'revoked']
const SHAPES: readonly Shape[] = ['bearer', 'cookie', 'header']

describe('sessionGate gives signedIn’s verdict', () => {
  for (const kind of KINDS) {
    for (const shape of SHAPES) {
      it(`for a ${kind} session sent as a ${shape}`, () => {
        const token = tokens.get(kind)!
        const line = gate.line(requestOf(shape, token))
        const caller = gate.caller(requestOf(shape, token))
        // The same answer, field by field, as signedIn asked the old way.
        expect(line).toEqual(asCaller(signedIn(requestOf(shape, token), v2)))
        expect(caller).toEqual(asCaller(relayPathSignedIn(requestOf(shape, token), v2)))
        // And the verdict itself, pinned.
        expect(line !== null).toBe(ADMITTED[kind].line.includes(shape))
        expect(caller !== null).toBe(ADMITTED[kind].caller.includes(shape))
      })
    }
  }

  it('names the account, the token’s own device and every machine of the account', () => {
    const caller = gate.caller(requestOf('header', tokens.get('phone')!))
    expect(caller?.account).toBe(USERNAME)
    expect(caller?.device.name).toBe('Gate phone')
    expect(caller?.tokenDevice).toBe(caller?.device.id)
    expect(caller?.machines).toEqual(v2.accounts.get(USERNAME)?.devices.map((device) => device.id))
  })

  it('takes nothing from an empty or missing relay header, and nothing from a token that is not one', () => {
    expect(gate.caller({ headers: { [RELAY_SESSION_HEADER]: '' } } as unknown as IncomingMessage)).toBeNull()
    expect(gate.caller({ headers: {} } as unknown as IncomingMessage)).toBeNull()
    expect(gate.line(requestOf('bearer', 'not.a.token'))).toBeNull()
    expect(gate.caller(requestOf('header', 'not.a.token'))).toBeNull()
  })
})

describe('the rest of the gate', () => {
  it('reads the console origin from the identity at each ask', () => {
    expect(gate.consoleOrigin).toBe('https://console.example')
    const before = v2.consoleOrigin
    v2.consoleOrigin = null
    expect(gate.consoleOrigin).toBeNull()
    v2.consoleOrigin = before
    expect(gate.consoleOrigin).toBe(before)
  })

  it('says an account is retired exactly when the store does', async () => {
    expect(gate.isRetired(USERNAME)).toBe(false)
    expect(gate.isRetired('nobody-ever')).toBe(false)
    const created = await v2.accounts.create({
      username: 'gategone',
      password: PASSWORD,
      device: { id: randomUUID(), kind: 'desktop', name: 'Gone Mac', jwk: jwkOf() }
    })
    expect(created.ok).toBe(true)
    expect(gate.isRetired('gategone')).toBe(false)
    expect(v2.accounts.close('gategone')).toBe(true)
    expect(v2.accounts.isRetired('gategone')).toBe(true)
    expect(gate.isRetired('gategone')).toBe(true)
  })
})
