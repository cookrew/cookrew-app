import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createPublicKey } from 'node:crypto'
import { IdentityService } from '../registry/src/identity'
import { forgetGrantRests } from '../registry/src/v2-device-grant'
import type { V2Scope } from '../registry/src/v2-tokens'
import { verifyPass } from '../relay/src/pass'
import {
  MODEL_PASS_TTL_MS,
  MODELS_ORIGIN,
  MODELS_PROVIDER_ID,
  OFFICIAL_MODELS,
  USER_DAILY_CREDIT,
  parseModelPassAnswer,
  type ModelPassClaims
} from '../src/shared/cloud'
import {
  v2AnyGrantClaimsFor,
  v2CallClaimsFor,
  v2GrantClaimsFor,
  v2MachineGrantClaimsFor,
  v2PhoneGrantClaimsFor,
  v2WatchGrantClaimsFor,
  verifyV2Grant
} from '../src/main/v2-call-token'
import { PASSWORD, bearer, bodyOf, cloudWorld, device, errorOf, fullOffer, type CloudWorld, type Signed } from './registry-v2-cloud-world'

/**
 * THE MODEL PASS (Cookrew Cloud): a registry-signed key a device hands the
 * official gateway. One live per device; minting again, revoking the device
 * and deleting the account each publish the old jti on /v2/keys; no verifier
 * of any other pass reads it, and it verifies as nothing else.
 */

let world: CloudWorld
beforeAll(async () => {
  world = await cloudWorld()
  const provider = await world.provider()
  expect((await world.offer(provider)).status).toBe(200)
})
afterAll(async () => {
  await world.close()
  forgetGrantRests()
})

const claimsOf = (pass: string): Record<string, unknown> => JSON.parse(Buffer.from(pass.split('.')[0], 'base64url').toString('utf8'))
const mint = (who: Signed): Promise<Response> => world.call('POST', '/v2/me/official-models', {}, bearer(who.token))
const passOf = async (who: Signed): Promise<string> => {
  const res = await mint(who)
  expect(res.status).toBe(201)
  return (await bodyOf<{ pass: string }>(res)).pass
}
const revokedNow = async (): Promise<string[]> => (await bodyOf<{ revoked: string[] }>(await world.call('GET', '/v2/keys'))).revoked

describe('POST /v2/me/official-models', () => {
  it('answers the pass and the offer, as the contract parses it', async () => {
    const user = await world.host()
    const res = await mint(user)
    expect(res.status).toBe(201)
    expect(res.headers.get('cache-control')).toContain('no-store')
    const answer = parseModelPassAnswer(await res.json())
    expect(answer).not.toBeNull()
    expect(answer?.origin).toBe(MODELS_ORIGIN)
    expect(answer?.providerId).toBe(MODELS_PROVIDER_ID)
    expect(answer?.models).toEqual(OFFICIAL_MODELS)
    expect(answer?.dailyCredit).toBe(USER_DAILY_CREDIT)
  })

  it('claims exactly ModelPassClaims, in seconds, for this device, and verifies as a model pass', async () => {
    const user = await world.host()
    const res = await mint(user)
    const { pass, exp } = await bodyOf<{ pass: string; exp: number }>(res)
    const claims = claimsOf(pass)
    expect(Object.keys(claims).sort()).toEqual(['aud', 'dev', 'exp', 'iat', 'jti', 'scope', 'sub'])
    expect(claims).toMatchObject({ scope: 'models', aud: 'cookrew-models', sub: user.username, dev: user.deviceId })
    expect(claims.iat).toBe(Math.floor(world.clock.now / 1000))
    expect(claims.exp).toBe(Math.floor((world.clock.now + MODEL_PASS_TTL_MS) / 1000))
    expect(exp).toBe(claims.exp)
    const verified = world.v2.tokens.verifyModelPass(pass) as ModelPassClaims
    expect(verified.jti).toBe(claims.jti)
  })

  it('one live pass per device: minting again publishes the previous jti as revoked', async () => {
    const user = await world.host()
    const first = await passOf(user)
    const second = await passOf(user)
    const revoked = await revokedNow()
    expect(revoked).toContain(claimsOf(first).jti)
    expect(revoked).not.toContain(claimsOf(second).jti)
    expect(world.v2.tokens.verifyModelPass(first)).toBeNull()
    expect(world.v2.tokens.verifyModelPass(second)).not.toBeNull()
  })

  it('a sandbox device may hold its own pass (that is the point)', async () => {
    const owner = await world.host()
    const vm = await world.sandboxOf(owner)
    const pass = await passOf(vm)
    expect(claimsOf(pass)).toMatchObject({ sub: owner.username, dev: vm.deviceId })
  })

  it('ten an hour per device, then 429', async () => {
    const user = await world.host()
    for (let i = 0; i < 10; i++) expect((await mint(user)).status).toBe(201)
    const res = await mint(user)
    expect(res.status).toBe(429)
    expect(await errorOf(res)).toBe('rate_limited')
    world.clock.now += 60 * 60 * 1000
    expect((await mint(user)).status).toBe(201)
  })

  it('unauthenticated without a session', async () => {
    expect((await world.call('POST', '/v2/me/official-models', {})).status).toBe(401)
    expect((await world.call('GET', '/v2/me/official-models')).status).toBe(401)
  })
})

describe('GET and DELETE /v2/me/official-models', () => {
  it('GET says whether this device holds a live pass, and when it ends', async () => {
    const user = await world.host()
    const before = await bodyOf<Record<string, unknown>>(await world.call('GET', '/v2/me/official-models', undefined, bearer(user.token)))
    expect(before).toEqual({ active: false, exp: null, origin: MODELS_ORIGIN, providerId: MODELS_PROVIDER_ID, models: OFFICIAL_MODELS, dailyCredit: USER_DAILY_CREDIT })
    const pass = await passOf(user)
    const after = await bodyOf<Record<string, unknown>>(await world.call('GET', '/v2/me/official-models', undefined, bearer(user.token)))
    expect(after).toMatchObject({ active: true, exp: claimsOf(pass).exp })
    expect(after.pass).toBeUndefined()
  })

  it('DELETE revokes this device’s pass, and is 204 when there was none', async () => {
    const user = await world.host()
    const pass = await passOf(user)
    expect((await world.call('DELETE', '/v2/me/official-models', undefined, bearer(user.token))).status).toBe(204)
    expect(await revokedNow()).toContain(claimsOf(pass).jti)
    expect(world.v2.tokens.verifyModelPass(pass)).toBeNull()
    const state = await bodyOf<{ active: boolean }>(await world.call('GET', '/v2/me/official-models', undefined, bearer(user.token)))
    expect(state.active).toBe(false)
    expect((await world.call('DELETE', '/v2/me/official-models', undefined, bearer(user.token))).status).toBe(204)
  })

  it('an expired pass is not live, and no longer verifies', async () => {
    // Its own world: thirty days on the clock would end the shared provider's sitting too.
    const other = await cloudWorld()
    try {
      expect((await other.offer(await other.provider())).status).toBe(200)
      const user = await other.host()
      const res = await other.call('POST', '/v2/me/official-models', {}, bearer(user.token))
      const { pass } = await bodyOf<{ pass: string }>(res)
      other.clock.now += MODEL_PASS_TTL_MS + 1000
      expect(other.v2.cloud.passes.live(user.deviceId)).toBeNull()
      expect(other.v2.tokens.verifyModelPass(pass)).toBeNull()
    } finally {
      await other.close()
    }
  })
})

describe('revoked with the device and with the account', () => {
  it('revoking the device (Devices) revokes its pass', async () => {
    const user = await world.host()
    const vm = await world.sandboxOf(user)
    const pass = await passOf(vm)
    const res = await world.call('DELETE', `/v2/me/devices/${vm.deviceId}`, { current: PASSWORD }, bearer(user.token))
    expect(res.status).toBe(204)
    expect(await revokedNow()).toContain(claimsOf(pass).jti)
    expect(world.v2.cloud.passes.live(vm.deviceId)).toBeNull()
  })

  it('a host tearing its sandbox down revokes the sandbox’s pass', async () => {
    const user = await world.host()
    const vm = await world.sandboxOf(user)
    const pass = await passOf(vm)
    expect((await world.call('DELETE', `/v2/me/sandboxes/${vm.deviceId}`, undefined, bearer(user.token))).status).toBe(204)
    expect(await revokedNow()).toContain(claimsOf(pass).jti)
  })

  it('deleting the account revokes every pass it held', async () => {
    const user = await world.host()
    const vm = await world.sandboxOf(user)
    const mine = await passOf(user)
    const its = await passOf(vm)
    const res = await world.call('DELETE', '/v2/me', { current: PASSWORD, confirm: user.username }, bearer(user.token))
    expect(res.status).toBe(204)
    const revoked = await revokedNow()
    expect(revoked).toContain(claimsOf(mine).jti)
    expect(revoked).toContain(claimsOf(its).jti)
    expect(world.v2.cloud.passes.forUser(user.username)).toEqual([])
  })
})

describe('a model pass is no other pass, and no other pass is one', () => {
  it('no registry verifier reads it: every v2 scope, a session route, the v1 identity', async () => {
    const user = await world.host()
    const pass = await passOf(user)
    const scopes: V2Scope[] = ['session', 'call', 'canvas', 'grant', 'watch-grant', 'machine-grant', 'phone-grant', 'guest']
    for (const scope of scopes) expect(world.v2.tokens.verify(pass, scope), scope).toBeNull()
    expect((await world.call('GET', '/v2/me', undefined, bearer(pass))).status).toBe(401)
    expect((await world.call('POST', '/v2/me/official-models', {}, bearer(pass))).status).toBe(401)
    expect((await world.call('GET', '/v2/provider/orders', undefined, bearer(pass))).status).toBe(401)
    // identity.ts reads the same key file: its verifier must not take it either.
    expect(new IdentityService(world.dir).verifyToken(pass)).toBeNull()
  })

  it('no verifier a machine or a relay runs reads it', async () => {
    const user = await world.host()
    const pass = await passOf(user)
    const now = Date.now()
    expect(v2GrantClaimsFor(pass, now)).toBeNull()
    expect(v2WatchGrantClaimsFor(pass, now)).toBeNull()
    expect(v2MachineGrantClaimsFor(pass, now)).toBeNull()
    expect(v2PhoneGrantClaimsFor(pass, now)).toBeNull()
    expect(v2AnyGrantClaimsFor(pass, now)).toBeNull()
    expect(v2CallClaimsFor(pass, `@${user.username}/alpha`, now)).toBeNull()
    const material = await bodyOf<{ jwk: Record<string, unknown>; revoked: string[] }>(await world.call('GET', '/v2/keys'))
    expect(verifyV2Grant(pass, material, now)).toBeNull()
    const key = createPublicKey({ key: material.jwk as never, format: 'jwk' })
    const ring = { key: () => key, missing: () => undefined, revoked: () => new Set(material.revoked) }
    for (const role of ['line', 'caller'] as const) expect(verifyPass(pass, { audience: 'relay:hkg-1', role, now }, ring).ok, role).toBe(false)
  })

  it('no other token verifies as a model pass', async () => {
    const user = await world.host()
    const tokens = world.v2.tokens
    const session = user.token
    const call = tokens.mintCallToken(user.username, user.deviceId, `@${user.username}/alpha`).token
    const canvas = tokens.mintCanvasToken(user.username, user.deviceId, user.deviceId).token
    const jkt = 'a'.repeat(43)
    const grant = tokens.mintGrant(user.username, user.deviceId, jkt, 'sid').token
    const machine = tokens.mintMachineGrant(user.username, user.deviceId, jkt, 'sid').token
    const guest = tokens.mintGuestPass(user.username, 'someone', user.deviceId, user.deviceId, jkt, 'sid').token
    for (const [name, token] of Object.entries({ session, call, canvas, grant, machine, guest })) {
      expect(tokens.verifyModelPass(token), name).toBeNull()
    }
  })

  it('a pass with one claim more, or another audience, is not one', async () => {
    const user = await world.host()
    const pass = await passOf(user)
    const forged = (change: Record<string, unknown>): string => {
      const body = Buffer.from(JSON.stringify({ ...claimsOf(pass), ...change })).toString('base64url')
      return `${body}.${pass.split('.')[1]}`
    }
    expect(world.v2.tokens.verifyModelPass(forged({ aud: 'cookrew-other' }))).toBeNull()
    expect(world.v2.tokens.verifyModelPass(forged({ extra: 1 }))).toBeNull()
    expect(world.v2.tokens.verifyModelPass('nonsense')).toBeNull()
  })
})

describe('not offered, and kept across a restart', () => {
  it('live passes and revoked jtis are read back by a new registry over the same data', async () => {
    const user = await world.host()
    const old = await passOf(user)
    const live = await passOf(user)
    const again = world.reload()
    expect(again.cloud.passes.live(user.deviceId)?.jti).toBe(claimsOf(live).jti)
    expect(again.tokens.verifyModelPass(old)).toBeNull()
    expect(again.tokens.verifyModelPass(live)).not.toBeNull()
  })

  it('503 not_offered when no official provider offers models', async () => {
    const other = await cloudWorld()
    try {
      const user = await other.host()
      const none = await other.call('POST', '/v2/me/official-models', {}, bearer(user.token))
      expect(none.status).toBe(503)
      expect(await errorOf(none)).toBe('not_offered')
      const provider = await other.provider()
      expect((await other.offer(provider, { ...fullOffer(), models: null })).status).toBe(200)
      const sandboxesOnly = await other.call('POST', '/v2/me/official-models', {}, bearer(user.token))
      expect(sandboxesOnly.status).toBe(503)
      expect((await other.call('GET', '/v2/me/official-models', undefined, bearer(user.token))).status).toBe(503)
      expect((await other.offer(provider)).status).toBe(200)
      expect((await other.call('POST', '/v2/me/official-models', {}, bearer(user.token))).status).toBe(201)
    } finally {
      await other.close()
    }
  })

  it('a provider that is not the official account offers no models of the official kind', async () => {
    const other = await cloudWorld({ cloud: { providers: ['acme-cloud'] } })
    try {
      const acme = await other.call('POST', '/v2/accounts', { username: 'acme-cloud', password: PASSWORD, device: device() })
      const token = (await bodyOf<{ session: { token: string } }>(acme)).session.token
      expect((await other.call('PUT', '/v2/provider/offer', fullOffer(), bearer(token))).status).toBe(200)
      const user = await other.host()
      expect((await other.call('POST', '/v2/me/official-models', {}, bearer(user.token))).status).toBe(503)
    } finally {
      await other.close()
    }
  })
})
