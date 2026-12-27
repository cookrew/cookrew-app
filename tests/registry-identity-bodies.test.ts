import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createHash, generateKeyPairSync, sign, type KeyObject } from 'node:crypto'
import type { AddressInfo } from 'node:net'
import type { Server } from 'node:http'
import { createRegistry } from '../registry/src/server'
import { RegistryStore } from '../registry/src/store'
import { TransparencyLog } from '../registry/src/log'
import { DEV_CONFIG, IdentityService } from '../registry/src/identity'

/**
 * WHAT A STRANGER MAY SEND TO THE TWO IDENTITY ROUTES.
 *
 * Nobody is signed in at `/v1/identity/register` and `/v1/identity/assert`, so
 * every shape of body is somebody's to send. Each one here is answered with a
 * refusal, and the registry answers the next request.
 */

const b64 = (value: Buffer | string): string => Buffer.from(value).toString('base64url')

let dir = ''
let origin = ''
let server: Server
let identity: IdentityService

/** A handle whose key was written before keys were checked: this registry cannot read it. */
const OLD_UNREADABLE = 'kept-from-before'

beforeAll(async () => {
  dir = mkdtempSync(path.join(tmpdir(), 'identity-bodies-'))
  writeFileSync(path.join(dir, 'credentials.json'), JSON.stringify([{ credentialId: OLD_UNREADABLE, jwk: {} }]))
  identity = new IdentityService(dir)
  server = createRegistry({ store: new RegistryStore(dir), log: new TransparencyLog(dir), identity })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})

afterAll(async () => {
  await new Promise<void>((resolve) => {
    server.closeAllConnections()
    server.close(() => resolve())
  })
  rmSync(dir, { recursive: true, force: true })
})

/** The answer's status, or `none` when the registry never answered. */
const post = async (route: string, body: string): Promise<number | 'none'> => {
  try {
    const answer = await fetch(`${origin}${route}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body,
      signal: AbortSignal.timeout(4000)
    })
    await answer.arrayBuffer()
    return answer.status
  } catch {
    return 'none'
  }
}

const serving = async (): Promise<boolean> => {
  try {
    return (await fetch(`${origin}/v1/health`, { signal: AbortSignal.timeout(4000) })).status === 200
  } catch {
    return false
  }
}

const challenge = async (): Promise<string> => {
  const answer = await fetch(`${origin}/v1/identity/challenge`, { method: 'POST' })
  return ((await answer.json()) as { challenge: string }).challenge
}

/** Everything a ceremony checks before it reads the key, done right: the challenge, the type, the origin, the relying party. */
const ceremony = async (): Promise<{ clientDataJSON: string; authenticatorData: string; signed: Buffer }> => {
  const clientData = Buffer.from(JSON.stringify({ type: 'webauthn.get', origin: DEV_CONFIG.origin, challenge: await challenge() }))
  const authData = Buffer.concat([createHash('sha256').update(DEV_CONFIG.rpId).digest(), Buffer.from([0x01]), Buffer.from([0, 0, 0, 1])])
  return {
    clientDataJSON: b64(clientData),
    authenticatorData: b64(authData),
    signed: Buffer.concat([authData, createHash('sha256').update(clientData).digest()])
  }
}

const enrol = async (handle: string, publicKey: KeyObject, more: Record<string, unknown> = {}): Promise<number | 'none'> =>
  post('/v1/identity/register', JSON.stringify({ credentialId: handle, publicKeyJwk: { ...publicKey.export({ format: 'jwk' }), ...more } }))

describe('the identity routes, from a stranger', () => {
  it.each(['null', '[]', '"words"', '5', '', '{'])('a body of %s is refused on both routes, and the registry goes on', async (body) => {
    expect(await post('/v1/identity/register', body)).toBe(400)
    expect(await post('/v1/identity/assert', body)).toBe(400)
    expect(await serving()).toBe(true)
  })

  it('a body past the limit is told so, where the line was cut before', async () => {
    expect(await post('/v1/identity/register', JSON.stringify({ credentialId: 'big', publicKeyJwk: { kty: 'x'.repeat(70 * 1024) } }))).toBe(413)
    expect(await serving()).toBe(true)
  })

  it('a key nested thousands deep is refused, and the next key is still enrolled', async () => {
    const depth = 30_000
    const deep = `{"credentialId":"deep-key","publicKeyJwk":{"kty":${'['.repeat(depth)}${']'.repeat(depth)}}}`
    expect(await post('/v1/identity/register', deep)).toBe(400)
    expect(await serving()).toBe(true)
    expect(identity.known('deep-key')).toBe(false)
    // What was refused is not held either: the file is written again for the next one.
    expect(await enrol('after-deep', generateKeyPairSync('ed25519').publicKey)).toBe(201)
    expect((JSON.parse(readFileSync(path.join(dir, 'credentials.json'), 'utf8')) as { credentialId: string }[]).map((c) => c.credentialId)).toEqual([
      OLD_UNREADABLE,
      'after-deep'
    ])
  })

  it.each([
    ['no key type', {}],
    ['a key type nobody has', { kty: 'none' }],
    ['a key with a part missing', { kty: 'OKP', crv: 'Ed25519' }],
    ['a key with a part that is no text', { kty: 'OKP', crv: 'Ed25519', x: { length: 32 } }]
  ])('a key this registry cannot read is refused when it is offered: %s', async (_name, jwk) => {
    expect(await post('/v1/identity/register', JSON.stringify({ credentialId: 'unreadable', publicKeyJwk: jwk }))).toBe(400)
    expect(identity.known('unreadable')).toBe(false)
  })

  it('client data that is the word null is no ceremony', async () => {
    expect(await enrol('null-client-data', generateKeyPairSync('ed25519').publicKey)).toBe(201)
    const body = { credentialId: 'null-client-data', clientDataJSON: b64('null'), authenticatorData: '', signature: '' }
    expect(await post('/v1/identity/assert', JSON.stringify(body))).toBe(401)
    expect(await serving()).toBe(true)
  })

  it('a ceremony with no authenticator data is no ceremony', async () => {
    expect(await enrol('no-auth-data', generateKeyPairSync('ed25519').publicKey)).toBe(201)
    const { clientDataJSON } = await ceremony()
    expect(await post('/v1/identity/assert', JSON.stringify({ credentialId: 'no-auth-data', clientDataJSON }))).toBe(401)
    expect(await serving()).toBe(true)
  })

  it('a key kept from before that cannot be read fails the ceremony, not the registry', async () => {
    const { clientDataJSON, authenticatorData } = await ceremony()
    const body = { credentialId: OLD_UNREADABLE, clientDataJSON, authenticatorData, signature: b64('any') }
    expect(await post('/v1/identity/assert', JSON.stringify(body))).toBe(401)
    expect(await serving()).toBe(true)
  })

  it('a part that is an object and no text is no ceremony', async () => {
    expect(await enrol('long-part', generateKeyPairSync('ed25519').publicKey)).toBe(201)
    const { clientDataJSON } = await ceremony()
    // Text is the only thing read as bytes; this is none.
    const body = { credentialId: 'long-part', clientDataJSON, authenticatorData: { length: 3_000_000 }, signature: { length: 3_000_000 } }
    expect(await post('/v1/identity/assert', JSON.stringify(body))).toBe(401)
    expect(await serving()).toBe(true)
  })

  it('still signs in a key from Node and enrols one as a browser exports it', async () => {
    const pair = generateKeyPairSync('ed25519')
    expect(await enrol('real-key', pair.publicKey)).toBe(201)
    expect(await enrol('real-key', pair.publicKey)).toBe(201)
    expect(await enrol('real-key', generateKeyPairSync('ed25519').publicKey)).toBe(409)
    expect(await enrol('browser-key', generateKeyPairSync('ec', { namedCurve: 'P-256' }).publicKey, { ext: true, key_ops: ['verify'], alg: 'ES256' })).toBe(201)

    const { clientDataJSON, authenticatorData, signed } = await ceremony()
    const answer = await fetch(`${origin}/v1/identity/assert`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ credentialId: 'real-key', clientDataJSON, authenticatorData, signature: b64(sign(null, signed, pair.privateKey)) })
    })
    expect(answer.status).toBe(200)
    expect(typeof ((await answer.json()) as { token?: unknown }).token).toBe('string')
  })
})

describe('an assertion, read by the service', () => {
  /** Stands where text should: reading its length is the first step of taking it for bytes. */
  const probe = (): { part: unknown; read: () => boolean } => {
    let read = false
    return {
      part: {
        get length(): number {
          read = true
          return 0
        }
      },
      read: () => read
    }
  }

  it('reads no part as bytes that is not text', async () => {
    const service = new IdentityService(path.join(dir, 'parts'))
    expect(service.register('parts', generateKeyPairSync('ed25519').publicKey.export({ format: 'jwk' }) as Record<string, unknown>).ok).toBe(true)
    const clientData = (): string => b64(JSON.stringify({ type: 'webauthn.get', origin: DEV_CONFIG.origin, challenge: service.challenge() }))
    const authData = b64(Buffer.concat([createHash('sha256').update(DEV_CONFIG.rpId).digest(), Buffer.from([0x01, 0, 0, 0, 1])]))

    for (const which of ['clientDataJSON', 'authenticatorData', 'signature'] as const) {
      const stand = probe()
      const input = { credentialId: 'parts', clientDataJSON: clientData(), authenticatorData: authData, signature: b64('any'), [which]: stand.part }
      expect(service.assert(input as never).ok, which).toBe(false)
      expect(stand.read(), which).toBe(false)
    }
    for (const nothing of [null, undefined, 'words', 5]) expect(service.assert(nothing as never).ok).toBe(false)
  })
})

describe('challenges, made in numbers', () => {
  const held = (service: IdentityService): number => (Reflect.get(service, 'challenges') as Map<string, unknown>).size

  it('cost each the same however many are out, and those that ran out are let go', () => {
    let clock = 1_000_000
    const service = new IdentityService(path.join(dir, 'many'), DEV_CONFIG, () => clock)
    const began = performance.now()
    for (let n = 0; n < 25_000; n++) service.challenge()
    // Many times what it takes here; looked through whole for each one made, it took seconds.
    expect(performance.now() - began).toBeLessThan(1_000)
    expect(held(service)).toBe(25_000)

    clock += DEV_CONFIG.challengeTtlMs + 1
    const fresh = service.challenge()
    expect(held(service)).toBe(1)
    clock += DEV_CONFIG.challengeTtlMs
    service.challenge()
    // Not yet run out at this very moment: kept, with the one just made.
    expect(held(service)).toBe(2)
    expect(typeof fresh).toBe('string')
  })
})
