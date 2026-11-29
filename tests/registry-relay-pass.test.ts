import { afterEach, describe, expect, it } from 'vitest'
import { generateKeyPairSync, randomUUID, sign } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { V2Tokens, type V2Claims, type V2RelayPassClaims, type V2Scope } from '../registry/src/v2-tokens'
import { createV2 } from '../registry/src/v2-routes'
import type { V2Account, V2Device } from '../registry/src/v2-accounts'
import {
  RELAY_NODES_ENV,
  RELAY_NODES_MAX,
  RELAY_PASS_TTL_MS,
  createRelayPasses,
  readRelayNodes,
  readRelayPassAsk,
  relayPassClaims
} from '../registry/src/v2-relay-pass'
import { PASS_SKEW_MS, relayAudience, verifyPass, type PassKeys } from '../relay/src/pass'
import { thumbprintOf, createKeyRing } from '../relay/src/keys'
import type { PublicJwk } from '../relay/src/config-values'
import { v2GrantClaimsFor, v2MachineGrantClaimsFor, v2PhoneGrantClaimsFor, v2WatchGrantClaimsFor } from '../src/main/v2-call-token'
import { claimsOf, reshaped } from './registry-relay-pass-world'

/**
 * RELAY PASSES, AS THE REGISTRY MINTS THEM — the pure half.
 *
 * The verifier is relay/src/pass.ts and is not this suite's to change: every
 * pass minted here is checked by that code, with the key as /v2/keys would
 * publish it, so the two descriptions of one wire format cannot drift apart
 * without this file going red.
 */

const NOW = Date.parse('2026-11-28T09:00:00Z')
const dirs: string[] = []
const tempDir = (): string => {
  const dir = mkdtempSync(path.join(tmpdir(), 'relay-pass-unit-'))
  dirs.push(dir)
  return dir
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

const tokensAt = (now: number = NOW): V2Tokens => new V2Tokens(tempDir(), { now: () => now })

/** The relay's key ring, pinned to the registry's public half exactly as /v2/keys publishes it (no kid). */
const ringFor = (tokens: V2Tokens, revoked: readonly string[] = []): PassKeys => {
  const ring = createKeyRing({ pinned: [tokens.publicKeyJwk() as unknown as PublicJwk], keysUrl: null, pollMs: 60_000 })
  return { key: (kid) => ring.key(kid), missing: () => undefined, revoked: () => new Set(revoked) }
}

const device = (kind: V2Device['kind'], extra: Partial<V2Device> = {}): V2Device => ({
  id: randomUUID(),
  kind,
  name: `${kind} one`,
  jwk: { kty: 'OKP', crv: 'Ed25519', x: 'x' },
  addedAt: NOW,
  lastSeenAt: NOW,
  ...extra
})

const accountWith = (username: string, devices: readonly V2Device[]): V2Account =>
  ({ username, devices, desktops: [], sessions: [], recovery: [], displayName: username, avatar: null, claimedAt: NOW, password: {} }) as unknown as V2Account

const session = (dev: string, extra: Partial<V2Claims> = {}): V2Claims => ({
  sub: 'drej',
  dev,
  scope: 'session',
  exp: NOW + 30 * 24 * 60 * 60 * 1000,
  jti: randomUUID(),
  ...extra
})

const NODES = new Set(['fra-1', 'tyo-1'])

describe('which relays the registry mints for: an allow-list of node ids, off when empty', () => {
  it('reads the environment list, trimmed and de-duplicated, and nothing when unset or blank', () => {
    expect(RELAY_NODES_ENV).toBe('COOKREW_RELAY_NODES')
    expect(readRelayNodes(undefined)).toEqual({ ok: true, nodes: null })
    expect(readRelayNodes('  ')).toEqual({ ok: true, nodes: null })
    expect(readRelayNodes(' fra-1, tyo-1 ,fra-1')).toEqual({
      ok: true,
      nodes: [
        { id: 'fra-1', origin: null },
        { id: 'tyo-1', origin: null }
      ]
    })
  })

  it('reads id=https://origin pairs beside bare ids: the origin is the operator’s, exactly as written', () => {
    expect(readRelayNodes('hkg=https://relay-hkg.cookrew.dev, fra-1 , hkg=https://relay-hkg.cookrew.dev')).toEqual({
      ok: true,
      nodes: [
        { id: 'hkg', origin: 'https://relay-hkg.cookrew.dev' },
        { id: 'fra-1', origin: null }
      ]
    })
    // A port that is not the default is part of the origin.
    expect(readRelayNodes('lab=https://relay-lab.cookrew.dev:8443')).toEqual({ ok: true, nodes: [{ id: 'lab', origin: 'https://relay-lab.cookrew.dev:8443' }] })
  })

  it('refuses an origin that is not a bare https origin, and an id or origin named two ways', () => {
    const refused = [
      'hkg=',
      'hkg=relay-hkg.cookrew.dev',
      'hkg=http://relay-hkg.cookrew.dev',
      'hkg=ftp://relay-hkg.cookrew.dev',
      'hkg=wss://relay-hkg.cookrew.dev',
      'hkg=https://',
      'hkg=https://relay-hkg.cookrew.dev/',
      'hkg=https://relay-hkg.cookrew.dev/v2',
      'hkg=https://relay-hkg.cookrew.dev?x=1',
      'hkg=https://relay-hkg.cookrew.dev#top',
      'hkg=https://user@relay-hkg.cookrew.dev',
      'hkg=https://user:secret@relay-hkg.cookrew.dev',
      // Not written as a browser would write it: the origin is compared whole, so it must be canonical.
      'hkg=https://RELAY-HKG.cookrew.dev',
      'hkg=https://relay-hkg.cookrew.dev:443',
      'hkg= https://relay-hkg.cookrew.dev x',
      `hkg=https://${'a'.repeat(300)}.example`,
      'Bad=https://relay-hkg.cookrew.dev',
      '=https://relay-hkg.cookrew.dev',
      // One id, two answers; one origin, two nodes.
      'hkg=https://relay-hkg.cookrew.dev,hkg=https://relay-hkg2.cookrew.dev',
      'hkg,hkg=https://relay-hkg.cookrew.dev',
      'hkg=https://relay-hkg.cookrew.dev,hkg2=https://relay-hkg.cookrew.dev'
    ]
    for (const bad of refused) {
      const read = readRelayNodes(bad)
      expect(read.ok, bad).toBe(false)
      // The reason names the setting, never an origin's credentials.
      if (!read.ok) expect(read.reason).not.toContain('secret')
    }
  })

  it('the feature keeps each node’s configured origin, or none, and createV2 refuses a bad one at boot', () => {
    const feature = createRelayPasses({ nodes: ['hkg=https://relay-hkg.cookrew.dev', { id: 'fra-1', origin: null }] })
    expect(feature?.nodes).toEqual(new Set(['hkg', 'fra-1']))
    expect(feature?.origins).toEqual(new Map([['hkg', 'https://relay-hkg.cookrew.dev']]))
    expect(() => createRelayPasses({ nodes: [{ id: 'hkg', origin: 'http://relay-hkg.cookrew.dev' }] })).toThrow()
    expect(() => createV2(tempDir(), { relay: { nodes: ['hkg=https://relay-hkg.cookrew.dev/path'] } })).toThrow()
  })

  it('refuses a node id the relay itself would refuse as its audience', () => {
    for (const bad of ['FRA-1', 'fra_1', '-fra', 'fra-', 'relay:fra-1', 'https://fra-1.relay.cookrew.dev', 'a'.repeat(64), 'fra-1,,tyo-1']) {
      const read = readRelayNodes(bad)
      expect(read.ok, bad).toBe(false)
    }
  })

  it('refuses a list longer than the bound', () => {
    const many = Array.from({ length: RELAY_NODES_MAX + 1 }, (_, i) => `n${i}`).join(',')
    expect(readRelayNodes(many).ok).toBe(false)
  })

  it('is off with no nodes; createV2 refuses a bad node at boot rather than minting for it', () => {
    expect(createRelayPasses(undefined)).toBeNull()
    expect(createRelayPasses({ nodes: [] })).toBeNull()
    expect(createRelayPasses({ nodes: ['fra-1'] })?.nodes).toEqual(new Set(['fra-1']))
    expect(() => createRelayPasses({ nodes: ['Not A Node'] })).toThrow()
    expect(() => createV2(tempDir(), { relay: { nodes: ['bad node'] } })).toThrow()
    expect(createV2(tempDir()).relayPasses).toBeNull()
  })
})

describe('what a client may ask for: a node and a role, and nothing that names a person', () => {
  it('reads { node, role } and drops every other member', () => {
    expect(readRelayPassAsk({ node: 'fra-1', role: 'line', sub: 'mallory', mach: ['x'], exp: 1 })).toEqual({ node: 'fra-1', role: 'line' })
    expect(readRelayPassAsk({ node: 'fra-1', role: 'caller' })).toEqual({ node: 'fra-1', role: 'caller' })
  })

  it('refuses any other role, a missing node, and anything that is not an object', () => {
    for (const bad of [null, [], 'fra-1', { node: 'fra-1' }, { role: 'line' }, { node: 'fra-1', role: 'admin' }, { node: 7, role: 'line' }, { node: 'fra-1', role: 'LINE' }]) {
      expect(readRelayPassAsk(bad), JSON.stringify(bad)).toBeNull()
    }
  })
})

describe('the claims: the account’s own machines, the sitting, a short life inside the session’s', () => {
  const desk = device('desktop')
  const legacy = device('legacy')
  const phone = device('phone')
  const watch = device('watch')
  const pending = device('phone', { phonePending: { by: desk.id, at: NOW, until: NOW + 60_000, salt: 's' } })
  const oddId = device('desktop', { id: 'not-a-uuid' })
  const account = accountWith('drej', [desk, legacy, phone, watch, pending, oddId])
  const base = { account, nodes: NODES, now: NOW, jti: 'pass-jti', kid: 'kid-1', sitting: 'sitting-1' }

  it('a line pass for a machine: every field the relay reads, sid the sitting, exp ten minutes on', () => {
    const out = relayPassClaims({ ...base, device: desk, claims: session(desk.id), ask: { node: 'fra-1', role: 'line' } })
    expect(out).toEqual({
      ok: true,
      claims: {
        sub: 'drej',
        dev: desk.id,
        dn: desk.name,
        scope: 'relay',
        aud: 'relay:fra-1',
        role: 'line',
        mach: [desk.id, legacy.id],
        sid: 'sitting-1',
        iat: NOW,
        exp: NOW + RELAY_PASS_TTL_MS,
        jti: 'pass-jti',
        kid: 'kid-1'
      }
    })
    expect(relayAudience('fra-1')).toBe('relay:fra-1')
  })

  // Found at the 0.6.73 rebase: a sandbox is a desktop to this code, so its pass named every machine and
  // the relay node would have let it reach the owner's others (the registry relay lets it reach only itself).
  it('a sandbox’s pass names the sandbox alone, as a line or a caller; the owner’s passes still name it', () => {
    const box = device('desktop', { sandbox: { by: desk.id, at: NOW } })
    const withBox = { ...base, account: accountWith('drej', [desk, legacy, phone, box]) }
    for (const role of ['line', 'caller'] as const) {
      const out = relayPassClaims({ ...withBox, device: box, claims: session(box.id), ask: { node: 'fra-1', role } })
      expect(out.ok && out.claims.mach, role).toEqual([box.id])
    }
    const owners = relayPassClaims({ ...withBox, device: desk, claims: session(desk.id), ask: { node: 'fra-1', role: 'caller' } })
    expect(owners.ok && owners.claims.mach).toEqual([desk.id, legacy.id, box.id])
  })

  it('mach lists machines only: no phone, watch, pending phone, or id the relay could not read', () => {
    const out = relayPassClaims({ ...base, device: phone, claims: session(phone.id), ask: { node: 'tyo-1', role: 'caller' } })
    expect(out.ok && out.claims.mach).toEqual([desk.id, legacy.id])
  })

  it('never outlives the session token it was asked with', () => {
    const short = session(phone.id, { exp: NOW + 90_000 })
    const out = relayPassClaims({ ...base, device: phone, claims: short, ask: { node: 'fra-1', role: 'caller' } })
    expect(out.ok && out.claims.exp).toBe(NOW + 90_000)
  })

  it('a session token at its last millisecond mints nothing: exp must be after iat', () => {
    const spent = session(phone.id, { exp: NOW })
    expect(relayPassClaims({ ...base, device: phone, claims: spent, ask: { node: 'fra-1', role: 'caller' } })).toEqual({ ok: false, reason: 'expired' })
  })

  it('a console session: a caller pass inside its fifteen minutes, never a line', () => {
    const consoleSession = session(phone.id, { via: 'console', exp: NOW + 15 * 60_000 })
    const caller = relayPassClaims({ ...base, device: phone, claims: consoleSession, ask: { node: 'fra-1', role: 'caller' } })
    expect(caller.ok && caller.claims.exp).toBe(NOW + Math.min(RELAY_PASS_TTL_MS, 15 * 60_000))
    const deskConsole = session(desk.id, { via: 'console' })
    expect(relayPassClaims({ ...base, device: desk, claims: deskConsole, ask: { node: 'fra-1', role: 'line' } })).toEqual({ ok: false, reason: 'console_scope' })
  })

  it('a line is a machine’s alone: a phone, a watch or a browser asking for one is refused', () => {
    for (const asking of [phone, watch, device('browser')]) {
      expect(relayPassClaims({ ...base, device: asking, claims: session(asking.id), ask: { node: 'fra-1', role: 'line' } })).toEqual({ ok: false, reason: 'not_machine' })
    }
  })

  it('a node off the allow-list is refused, however well formed', () => {
    expect(relayPassClaims({ ...base, device: desk, claims: session(desk.id), ask: { node: 'ams-1', role: 'line' } })).toEqual({ ok: false, reason: 'unknown_relay' })
  })

  it('a device whose id the relay cannot read as a line name is refused, not minted a pass the relay throws away', () => {
    expect(relayPassClaims({ ...base, device: oddId, claims: session(oddId.id), ask: { node: 'fra-1', role: 'line' } })).toEqual({ ok: false, reason: 'bad_device' })
  })
})

describe('signing: the registry’s own key and format, named the way the relay finds it', () => {
  const claimsFor = (tokens: V2Tokens, extra: Partial<V2RelayPassClaims> = {}): V2RelayPassClaims => {
    const dev = randomUUID()
    return {
      sub: 'drej',
      dev,
      dn: 'Solis',
      scope: 'relay',
      aud: relayAudience('fra-1'),
      role: 'line',
      mach: [dev],
      sid: 'sitting-1',
      iat: NOW,
      exp: NOW + RELAY_PASS_TTL_MS,
      jti: randomUUID(),
      kid: tokens.relayKeyId(),
      ...extra
    }
  }

  it('the kid is the RFC 7638 thumbprint of the public half /v2/keys publishes', () => {
    const tokens = tokensAt()
    expect(tokens.relayKeyId()).toBe(thumbprintOf(tokens.publicKeyJwk() as unknown as PublicJwk))
    expect(tokens.relayKeyId()).toMatch(/^[A-Za-z0-9_-]{43}$/)
  })

  it('a pass the registry signs verifies at the relay, and only at the node and role it names', () => {
    const tokens = tokensAt()
    const pass = tokens.mintRelayPass(claimsFor(tokens))
    const keys = ringFor(tokens)
    const verdict = verifyPass(pass, { audience: 'relay:fra-1', role: 'line', now: NOW }, keys)
    expect(verdict.ok).toBe(true)
    expect(verifyPass(pass, { audience: 'relay:tyo-1', role: 'line', now: NOW }, keys)).toEqual({ ok: false, reason: 'wrong_audience' })
    expect(verifyPass(pass, { audience: 'relay:fra-1', role: 'caller', now: NOW }, keys)).toEqual({ ok: false, reason: 'wrong_role' })
  })

  it('a pinned key that carries an operator’s own kid still finds a pass named by thumbprint', () => {
    const tokens = tokensAt()
    const pass = tokens.mintRelayPass(claimsFor(tokens))
    const ring = createKeyRing({ pinned: [{ ...(tokens.publicKeyJwk() as unknown as PublicJwk), kid: 'reg-2026-11' }], keysUrl: null, pollMs: 60_000 })
    expect(verifyPass(pass, { audience: 'relay:fra-1', role: 'line', now: NOW }, { key: (k) => ring.key(k), missing: () => undefined, revoked: () => new Set() }).ok).toBe(true)
  })

  it('expires at the relay at exp plus its skew, not before', () => {
    const tokens = tokensAt()
    const claims = claimsFor(tokens)
    const pass = tokens.mintRelayPass(claims)
    const keys = ringFor(tokens)
    expect(verifyPass(pass, { audience: 'relay:fra-1', role: 'line', now: claims.exp + PASS_SKEW_MS }, keys).ok).toBe(true)
    expect(verifyPass(pass, { audience: 'relay:fra-1', role: 'line', now: claims.exp + PASS_SKEW_MS + 1 }, keys)).toEqual({ ok: false, reason: 'expired' })
  })

  it('signs nothing that is not a relay pass under its own key name', () => {
    const tokens = tokensAt()
    expect(() => tokens.mintRelayPass({ ...claimsFor(tokens), scope: 'session' as never })).toThrow()
    expect(() => tokens.mintRelayPass({ ...claimsFor(tokens), kid: 'someone-else' })).toThrow()
    expect(() => tokens.mintRelayPass({ ...claimsFor(tokens), aud: 'fra-1' })).toThrow()
    expect(() => tokens.mintRelayPass({ ...claimsFor(tokens), exp: NOW })).toThrow()
  })

  it('a changed claim, a borrowed signature or a stranger’s key is refused at the relay', () => {
    const tokens = tokensAt()
    const claims = claimsFor(tokens)
    const pass = tokens.mintRelayPass(claims)
    const keys = ringFor(tokens)
    const want = { audience: 'relay:fra-1', role: 'line' as const, now: NOW }
    const other = randomUUID()
    expect(verifyPass(reshaped(pass, (c) => ({ ...c, mach: [...(c.mach as string[]), other] })), want, keys)).toEqual({ ok: false, reason: 'bad_signature' })
    expect(verifyPass(reshaped(pass, (c) => ({ ...c, sub: 'mallory' })), want, keys)).toEqual({ ok: false, reason: 'bad_signature' })
    expect(verifyPass(reshaped(pass, (c) => ({ ...c, exp: (c.exp as number) + 86_400_000 })), want, keys)).toEqual({ ok: false, reason: 'bad_signature' })
    const second = tokens.mintRelayPass({ ...claims, jti: randomUUID() })
    expect(verifyPass(`${pass.split('.')[0]}.${second.split('.')[1]}`, want, keys)).toEqual({ ok: false, reason: 'bad_signature' })
    // The same claims, the registry's key name, a key that is not the registry's.
    const stranger = generateKeyPairSync('ed25519').privateKey
    const body = pass.split('.')[0]
    const forged = `${body}.${sign(null, Buffer.from(body, 'utf8'), stranger).toString('base64url')}`
    expect(verifyPass(forged, want, keys)).toEqual({ ok: false, reason: 'bad_signature' })
    expect(verifyPass(reshaped(pass, (c) => ({ ...c, kid: 'unknown-kid' })), want, keys)).toEqual({ ok: false, reason: 'unknown_kid' })
  })

  it('refused at the relay once its device, sitting or jti is on the published revoked list', () => {
    const tokens = tokensAt()
    const claims = claimsFor(tokens)
    const pass = tokens.mintRelayPass(claims)
    for (const id of [claims.dev, claims.sid, claims.jti]) {
      expect(verifyPass(pass, { audience: 'relay:fra-1', role: 'line', now: NOW }, ringFor(tokens, [id]))).toEqual({ ok: false, reason: 'revoked' })
    }
  })
})

describe('scope isolation: a relay pass opens nothing else, and nothing else is a relay pass', () => {
  const SCOPES: readonly V2Scope[] = ['session', 'call', 'canvas', 'grant', 'watch-grant', 'machine-grant', 'phone-grant']

  it('the registry’s own verifier refuses a relay pass in every scope it knows', () => {
    const tokens = tokensAt()
    const dev = randomUUID()
    const pass = tokens.mintRelayPass({
      sub: 'drej', dev, dn: 'Solis', scope: 'relay', aud: relayAudience('fra-1'), role: 'caller', mach: [dev],
      sid: 's', iat: NOW, exp: NOW + RELAY_PASS_TTL_MS, jti: randomUUID(), kid: tokens.relayKeyId()
    })
    for (const scope of SCOPES) expect(tokens.verify(pass, scope), scope).toBeNull()
    expect(tokens.verify(pass, { scope: 'canvas', aud: 'relay:fra-1' })).toBeNull()
    // A Mac's readers of the registry's passes read it as no pass at all.
    for (const read of [v2GrantClaimsFor, v2WatchGrantClaimsFor, v2MachineGrantClaimsFor, v2PhoneGrantClaimsFor]) expect(read(pass, NOW)).toBeNull()
  })

  it('the relay reads no other token the registry signs as a pass', () => {
    const tokens = tokensAt()
    const dev = randomUUID()
    const keys = ringFor(tokens)
    const others = [
      tokens.mintSession('drej', dev).token,
      tokens.mintCanvasToken('drej', dev, randomUUID()).token,
      tokens.mintCallToken('drej', dev, '@drej/alpha').token,
      tokens.mintMachineGrant('drej', dev, 'a'.repeat(43), 's').token
    ]
    for (const token of others) {
      for (const role of ['line', 'caller'] as const) {
        expect(verifyPass(token, { audience: 'relay:fra-1', role, now: NOW }, keys).ok).toBe(false)
      }
    }
    // Even dressed with the members a pass needs, a session is not a pass: the signature covers the scope.
    const session = tokens.mintSession('drej', dev).token
    const dressed = reshaped(session, (c) => ({ ...c, scope: 'relay', aud: 'relay:fra-1', role: 'line', mach: [dev], dn: 'x', sid: 's', iat: NOW, kid: tokens.relayKeyId() }))
    expect(verifyPass(dressed, { audience: 'relay:fra-1', role: 'line', now: NOW }, keys)).toEqual({ ok: false, reason: 'bad_signature' })
    expect(claimsOf(session).scope).toBe('session')
  })
})
