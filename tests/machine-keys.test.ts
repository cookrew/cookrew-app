import { existsSync, mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { expectMode } from './support/file-mode'
import { createMachineKeyStore, createRefusedMachines, dropMachineKeys, enterMachines, removedFromAccount, type MachineKeysDeps } from '../src/main/machine-keys'
import { pairTranscript } from '../src/shared/account-pair'

/**
 * THE ACCOUNT'S MACHINES TRUST EACH OTHER (owner 2026-11-09, full control):
 * this machine collects a key for every other one, with its machine pass, at
 * each one's door down the relay.
 */

const store = () => createMachineKeyStore(path.join(mkdtempSync(path.join(tmpdir(), 'machine-keys-')), 'machine-keys.json'))

const deps = (over: Partial<MachineKeysDeps> = {}): MachineKeysDeps => {
  const signed: string[] = []
  return {
    self: () => ({ deviceId: 'self-id', name: 'MacBook Pro', jwk: { kty: 'OKP', crv: 'Ed25519', x: 'abc' } }),
    desktops: async () => [
      { id: 'self-id', name: 'MacBook Pro', online: true },
      { id: 'solis-id', name: 'Solis-Core', online: true },
      { id: 'away-id', name: 'Studio', online: false }
    ],
    grant: async () => 'MACHINE-PASS',
    relay: vi.fn(async (desktopId: string, route: string) =>
      route === 'api/pair/begin'
        ? { status: 200, body: { challengeId: 'c1', nonce: 'n1', desktopId, expiresAt: 1 } }
        : { status: 200, body: { ok: true, outcome: 'admitted', token: `key-for-${desktopId}`, desktopId, deviceId: 'self-id', until: 0 } }
    ),
    sign: (message: string) => (signed.push(message), `sig(${message})`),
    store: store(),
    ...over
  }
}

describe('a machine collecting keys for the account’s others', () => {
  it('enters every other online machine with its pass, signs that machine’s challenge, and keeps the key 0600', async () => {
    const d = deps()
    expect(await enterMachines(d)).toEqual(['solis-id'])
    expect(d.store.token('solis-id')).toBe('key-for-solis-id')
    expect(d.store.token('self-id')).toBeNull()
    const finish = (d.relay as ReturnType<typeof vi.fn>).mock.calls.find((call) => call[1] === 'api/pair')
    expect(finish?.[2]).toMatchObject({
      grant: 'MACHINE-PASS',
      challengeId: 'c1',
      sig: `sig(${pairTranscript({ desktopId: 'solis-id', challengeId: 'c1', nonce: 'n1', deviceId: 'self-id' })})`
    })
    expectMode(d.store.file, 0o600)
    expect(readFileSync(d.store.file, 'utf8')).toContain('Solis-Core')
  })

  it('a machine it already holds a key for is not asked again', async () => {
    const d = deps()
    await enterMachines(d)
    ;(d.relay as ReturnType<typeof vi.fn>).mockClear()
    expect(await enterMachines(d)).toEqual([])
    expect(d.relay).not.toHaveBeenCalled()
  })

  it('leaving the account takes the keys, file and all; signed in again, they are collected anew', async () => {
    const d = deps()
    await enterMachines(d)
    dropMachineKeys(d.store)
    expect(existsSync(d.store.file)).toBe(false)
    expect([d.store.token('solis-id'), d.store.ids()]).toEqual([null, []])
    expect(() => dropMachineKeys(d.store)).not.toThrow() // none held
    expect(await enterMachines(d)).toEqual(['solis-id'])
  })

  it('keys that cannot be removed are said, without a path, and stop nothing', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'machine-keys-'))
    const said: string[] = []
    // A folder at the file's name: rm without recursive refuses it on every system.
    expect(() => dropMachineKeys({ file: dir }, (line) => void said.push(line))).not.toThrow()
    expect(said).toHaveLength(1)
    expect(said[0]).not.toContain(dir)
  })

  it('this machine is removed from the account when the registry\'s list names it, and only then', () => {
    expect(removedFromAccount('self-id', ['other', 'SELF-ID'])).toBe(true)
    expect([removedFromAccount('self-id', ['other']), removedFromAccount('self-id', []), removedFromAccount(null, ['self-id'])]).toEqual([false, false, false])
  })

  it('a key that comes back after the account is left is not kept', async () => {
    let left = false
    const base = deps()
    const d = deps({
      self: () => (left ? null : base.self()),
      relay: async (desktopId, route, body) => {
        const answer = await base.relay(desktopId, route, body)
        if (route === 'api/pair') {
          left = true
          dropMachineKeys(base.store)
        }
        return answer
      },
      store: base.store
    })
    expect(await enterMachines(d)).toEqual([])
    expect(existsSync(base.store.file)).toBe(false)
  })

  it('signs nothing for a machine answering in another’s name, and keeps no key it was not meant to get', async () => {
    const d = deps({
      relay: vi.fn(async () => ({ status: 200, body: { challengeId: 'c1', nonce: 'n1', desktopId: 'someone-else', expiresAt: 1 } }))
    })
    const sign = vi.spyOn(d, 'sign')
    expect(await enterMachines(d)).toEqual([])
    expect(sign).not.toHaveBeenCalled()
    expect(d.store.token('solis-id')).toBeNull()
  })

  it('a machine older than machine passes refuses; nothing is kept and the rest go on', async () => {
    const d = deps({ relay: vi.fn(async () => ({ status: 401, body: { ok: false, outcome: 'regrant', error: 'no' } })) })
    expect(await enterMachines(d)).toEqual([])
    expect(d.store.token('solis-id')).toBeNull()
  })

  it('no pass, no knocking', async () => {
    const d = deps({ grant: async () => null })
    expect(await enterMachines(d)).toEqual([])
    expect(d.relay).not.toHaveBeenCalled()
  })

  it('a machine revoked at the account is forgotten here', () => {
    const s = store()
    s.keep('solis-id', 'Solis-Core', 'k')
    s.forget(['solis-id'])
    expect(s.token('solis-id')).toBeNull()
  })
})

describe('machines forgotten on this one', () => {
  it('are remembered as refused, across a restart, until allowed again', () => {
    const file = path.join(mkdtempSync(path.join(tmpdir(), 'machine-refused-')), 'machine-refused.json')
    const refused = createRefusedMachines(file)
    refused.add('Solis-ID')
    expect(createRefusedMachines(file).has('solis-id')).toBe(true)
    expect(refused.has('other')).toBe(false)
    expectMode(file, 0o600)
  })
})
