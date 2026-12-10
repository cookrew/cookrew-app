import { mkdtempSync, readFileSync, rmSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { createJarStore, emptyJar, giveToJar, jarFingerprint, newJarKey, newMacKeyPair, openJar, sealJar, takeFromJar, unwrapJarKey } from '../src/main/signin-jar'
import { createSigninShare } from '../src/main/signin-share'
import { syncJar, type JarApi, type JarKeys, type JarRemote } from '../src/main/signin-jar-sync'
import type { SecretSealer } from '../src/main/secrets-store'
import { bootAuthSite, Client, desktopDevice, PASSWORD } from './support/auth-site-harness'

/**
 * THE OWNER'S SIGN-INS, SHARED AND SEALED (Kumomado's account sign-ins): a card
 * takes only what it lacks, the jar takes what a card gives, newest winning;
 * at rest it is sealed with the keychain key; between Macs it is sealed end to
 * end, with the content key wrapped to each Mac, and the registry reads nothing.
 */
const NOW = 1_800_000_000_000
const cookie = (name: string, value: string, domain = '.github.com', extra: Record<string, unknown> = {}) =>
  ({ name, value, domain, path: '/', httpOnly: true, secure: true, expires: NOW / 1000 + 86_400, ...extra })
/** A keychain stand-in: reversible, and visibly not plaintext. */
const sealer = (available = true): SecretSealer => ({
  available: () => available,
  seal: (value) => Buffer.from(`sealed:${Buffer.from(value).toString('base64')}`),
  open: (box) => Buffer.from(box.toString().slice(7), 'base64').toString()
})

describe('the jar’s rules', () => {
  it('takes what a card gives, newest winning, and drops the expired', () => {
    const jar = giveToJar([cookie('sid', 'old') as never], [cookie('sid', 'new'), cookie('gone', 'x', '.a.com', { expires: NOW / 1000 - 1 })], NOW)
    expect(jar.map((c) => [c.name, c.value])).toEqual([['sid', 'new']])
  })

  it('gives a card only what it lacks, never over its own', () => {
    const jar = giveToJar([], [cookie('sid', 'jar'), cookie('pref', 'dark')], NOW)
    expect(takeFromJar([cookie('sid', 'mine')], jar, NOW).map((c) => c.name)).toEqual(['pref'])
  })

  it('fingerprints the set and the values apart', () => {
    const a = jarFingerprint(giveToJar([], [cookie('sid', '1')], NOW))
    const b = jarFingerprint(giveToJar([], [cookie('sid', '2')], NOW))
    expect(a.ids).toBe(b.ids)
    expect(a.full).not.toBe(b.full)
  })
})

describe('at rest on this Mac', () => {
  it('is sealed, and fails closed with no keychain', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'jar-'))
    try {
      const file = path.join(dir, 'signin-jar.bin')
      const store = createJarStore({ file, sealer: sealer() })
      expect(store.save({ ...emptyJar(), cookies: giveToJar([], [cookie('sid', 'secret-value')], NOW), localVersion: 1 })).toBe(true)
      expect(readFileSync(file).toString()).not.toContain('secret-value')
      expect(store.load()).toMatchObject({ localVersion: 1, cookies: [{ name: 'sid', value: 'secret-value' }] })
      const locked = createJarStore({ file: path.join(dir, 'other.bin'), sealer: sealer(false) })
      expect(locked.save({ ...emptyJar(), cookies: [] })).toBe(false)
      expect(existsSync(path.join(dir, 'other.bin'))).toBe(false)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('the owner’s cards share it', () => {
  function share(own = (id: string) => id !== 'guest') {
    let saved = emptyJar()
    const live: Record<string, { cookies: unknown[]; setCookies: ReturnType<typeof vi.fn> }> = {
      a: { cookies: [cookie('sid', 'fresh'), cookie('theme', 'dark')], setCookies: vi.fn() },
      b: { cookies: [cookie('theme', 'light')], setCookies: vi.fn() },
      guest: { cookies: [], setCookies: vi.fn() }
    }
    const changed = vi.fn()
    const s = createSigninShare({
      jar: { load: () => saved, save: (next) => { saved = next; return true }, forget: () => {} },
      ownsCard: own,
      liveCards: () => Object.keys(live),
      live: (id) => live[id] ? { getCookies: async () => live[id].cookies, setCookies: live[id].setCookies } : null,
      changed,
      now: () => NOW
    })
    return { s, live, changed, saved: () => saved }
  }

  it('after a handoff, every other card of the owner takes what it lacks, and a guest’s card nothing', async () => {
    const { s, live, changed, saved } = share()
    expect(await s.spreadFrom('a')).toEqual({ given: 2, reached: 1 })
    expect(live.b.setCookies).toHaveBeenCalledWith([expect.objectContaining({ name: 'sid', value: 'fresh' })])
    expect(live.guest.setCookies).not.toHaveBeenCalled()
    expect(changed).toHaveBeenCalledTimes(1)
    expect(saved().localVersion).toBe(1)
    expect(await s.spreadFrom('guest')).toEqual({ given: 0, reached: 0 })
  })

  it('excludes a card under a sign-in handoff from every jar flow (ownsCard false)', async () => {
    // index.ts turns ownsCard false for a card under a sign-in handoff; 'a' stands for one here.
    const { s, live } = share((id) => id !== 'guest' && id !== 'a')
    expect(await s.spreadFrom('a')).toEqual({ given: 0, reached: 0 }) // its session is never spread out
    expect(live.b.setCookies).not.toHaveBeenCalled()
    expect(s.give('a', [cookie('sid', 'x')])).toBeNull() // nothing of it enters the jar
    expect(s.offer('a', [cookie('sid', 'x')])).toBeNull()
    expect(s.lacking('a', [])).toEqual([]) // nothing of the jar is pushed into it
    expect(s.keeper({ load: () => null, save: () => ({ saved: 0 }) }).load('a')).toBeNull()
  })

  it('starts a new card with the jar’s sign-ins, and keeps a closing card’s', async () => {
    const { s } = share()
    await s.spreadFrom('a')
    const vault = { load: vi.fn(() => null), save: vi.fn(() => ({ saved: 1 })) }
    const keeper = s.keeper(vault)
    expect(keeper.load('new-card')?.map((c) => c.name).sort()).toEqual(['sid', 'theme'])
    expect(keeper.load('guest')).toBeNull()
    keeper.save('c', [cookie('gh_token', 't')])
    expect(vault.save).toHaveBeenCalledWith('c', [cookie('gh_token', 't')])
    expect(s.state().cookies.map((c) => c.name)).toContain('gh_token')
  })
})

describe('the desktop’s web view and the console see one sign-in (owner 12-08)', () => {
  function cards() {
    let saved = emptyJar()
    const held: Record<string, unknown[]> = { a: [cookie('sid', 'old-in-vault')], b: [] }
    const set: Record<string, unknown[]> = { a: [], b: [] }
    const s = createSigninShare({
      jar: { load: () => saved, save: (n) => { saved = n; return true }, forget: () => {} },
      ownsCard: (id) => id !== 'guest',
      liveCards: () => Object.keys(held),
      live: (id) => held[id] ? { getCookies: async () => held[id], setCookies: async (c) => { set[id].push(...c); held[id] = [...held[id], ...c.map((x) => ({ ...x, domain: x.domain ?? '.github.com' }))] } } : null,
      now: () => NOW
    })
    return { s, held, set, jar: () => saved }
  }

  it('a card seen first only adds what the jar lacks; after that, only what changed in it goes in', async () => {
    const { s, held, jar } = cards()
    s.give('desk', [cookie('sid', 'fresh-from-desktop')])
    await s.sweep()
    expect(jar().cookies.find((c) => c.name === 'sid')?.value).toBe('fresh-from-desktop')
    // Card a now signs in again in Chrome (the console): its new value wins on the next sweep.
    held.a = [cookie('sid', 'signed-in-on-console')]
    await s.sweep()
    expect(jar().cookies.find((c) => c.name === 'sid')?.value).toBe('signed-in-on-console')
    // Nothing changed in a: a sweep gives nothing back over a newer value from elsewhere.
    s.give('desk', [cookie('sid', 'newer-on-desktop')])
    expect((await s.sweep()).offered).toBe(0)
    expect(jar().cookies.find((c) => c.name === 'sid')?.value).toBe('newer-on-desktop')
  })

  it('what the desktop sets reaches the card the console watches; the desktop loads with what the jar adds', async () => {
    const { s, set } = cards()
    expect(s.give('a', [cookie('user_session', 'desk-sign-in')])).toBe(1)
    expect(await s.reach('a')).toBe(1)
    expect(set.b).toEqual([expect.objectContaining({ name: 'user_session', value: 'desk-sign-in' })])
    expect(s.lacking('c', [cookie('user_session', 'mine')])).toEqual([])
    expect(s.lacking('c', []).map((c) => c.name)).toEqual(['user_session'])
    expect(s.lacking('guest', [])).toEqual([])
  })
})

describe('between Macs, end to end', () => {
  it('opens only with the content key, and only a listed Mac unwraps it', () => {
    const mac1 = newMacKeyPair()
    const mac2 = newMacKeyPair()
    const key = newJarKey()
    const envelope = sealJar(key, giveToJar([], [cookie('sid', 'plain-cookie-value')], NOW), { m1: mac1.publicKey })
    expect(JSON.stringify(envelope)).not.toContain('plain-cookie-value')
    expect(unwrapJarKey(envelope, 'm1', mac1.privateKey)?.equals(key)).toBe(true)
    expect(unwrapJarKey(envelope, 'm2', mac2.privateKey)).toBeNull()
    expect(unwrapJarKey(envelope, 'm1', mac2.privateKey)).toBeNull()
    expect(openJar(key, envelope)?.[0]).toMatchObject({ name: 'sid', value: 'plain-cookie-value' })
    expect(openJar(newJarKey(), envelope)).toBeNull()
    const tampered = { ...envelope, box: envelope.box.slice(0, -4) + (envelope.box.endsWith('AAAA') ? 'BBBB' : 'AAAA') }
    expect(openJar(key, tampered)).toBeNull()
  })

  /** A Mac: its jar (a share over a memory store), its sealed keys, its session on the registry. */
  function mac(api: (deviceId: string) => JarApi, deviceId: string) {
    let jar = emptyJar()
    let keys: JarKeys | null = null
    const s = createSigninShare({ jar: { load: () => jar, save: (n) => { jar = n; return true }, forget: () => {} }, ownsCard: () => true, liveCards: () => [], live: () => null, now: () => NOW })
    return {
      share: s,
      sync: () => syncJar({ api: api(deviceId), deviceId: () => deviceId, share: s, keys: { load: () => keys, save: (k) => { keys = k; return true } }, now: () => NOW })
    }
  }

  it('carries a sign-in from one Mac to another through a registry that cannot read it', async () => {
    const site = await bootAuthSite({ split: true })
    try {
      const login = async (username: string, create: boolean) => {
        const device = desktopDevice()
        if (create) {
          const made = await new Client(site).api('POST', '/v2/accounts', { username, password: PASSWORD, device: device.payload })
          expect(made.status, made.text).toBe(201)
          return { token: (made.body.session as { token: string }).token, id: device.payload.id }
        }
        // A second Mac of the account: its sign-in ladder is the auth suites' business; here it is simply on the account.
        const attached = site.v2.accounts.attachDevice(username, device.payload)
        expect(attached.ok).toBe(true)
        const session = site.v2.accounts.startSession(username, device.payload.id, { verifiedBy: 'password' })
        if (!session) throw new Error('no session')
        return { token: site.v2.tokens.mintSession(username, device.payload.id, session.jti).token, id: device.payload.id }
      }
      const first = await login('owner', true)
      const second = await login('owner', false)
      const seen: string[] = []
      const apiFor = (session: { token: string }) => (): JarApi => {
        const call = (method: string, route: string, body?: unknown) => new Client(site).api(method, route, body, { authorization: `Bearer ${session.token}` })
        return {
          get: async () => { const r = await call('GET', '/v2/me/signin-jar'); seen.push(r.text); return r.status === 200 ? r.body as unknown as JarRemote : null },
          putMac: async (publicKey) => (await call('PUT', '/v2/me/signin-jar/mac', { publicKey })).status === 200,
          put: async (base, envelope) => {
            const r = await call('PUT', '/v2/me/signin-jar', { base, envelope })
            seen.push(JSON.stringify({ base, envelope }))
            return r.status === 200 ? { version: r.body.version as number } : r.status === 409 ? { conflict: r.body.version as number } : null
          }
        }
      }
      const macA = mac(apiFor(first), first.id)
      const macB = mac(apiFor(second), second.id)

      // Mac A signed in to GitHub in a handoff; its jar has the cookie.
      macA.share.give('card', [cookie('user_session', 'gh-secret-session')])
      expect(await macA.sync()).toMatchObject({ state: 'pushed', version: 1 })
      // Mac B joins: it lists its key, but nothing is wrapped for it yet, so it reads and writes nothing.
      expect(await macB.sync()).toEqual({ state: 'waiting-for-key' })
      // Mac A's next sync wraps the content key for Mac B.
      expect(await macA.sync()).toMatchObject({ state: 'pushed', version: 2 })
      expect(await macB.sync()).toMatchObject({ state: 'pulled', version: 2 })
      expect(macB.share.state().cookies).toEqual([expect.objectContaining({ name: 'user_session', value: 'gh-secret-session' })])
      // Mac B signs in somewhere too; Mac A gets it back. Both keep both.
      macB.share.give('card', [cookie('sid', 'aliyun', '.aliyun.com')])
      expect(await macB.sync()).toMatchObject({ state: 'pushed' })
      expect(await macA.sync()).toMatchObject({ state: 'pulled' })
      expect(macA.share.state().cookies.map((c) => c.name).sort()).toEqual(['sid', 'user_session'])
      // A stale base is refused, and nothing in flight ever carried a value in the clear.
      const stale = await new Client(site).api('PUT', '/v2/me/signin-jar', { base: 0, envelope: {} }, { authorization: `Bearer ${first.token}` })
      expect(stale.status).toBe(409)
      for (const text of seen) expect(text).not.toMatch(/gh-secret-session|aliyun"/)
      // An account deletion would take it; a stranger's session sees an empty jar.
      const stranger = await login('stranger', true)
      const theirs = await new Client(site).api('GET', '/v2/me/signin-jar', undefined, { authorization: `Bearer ${stranger.token}` })
      expect(theirs.body).toMatchObject({ version: 0, envelope: null, macs: {} })
    } finally {
      await site.close()
    }
  })
})
