import { afterEach, describe, expect, it } from 'vitest'
import { mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { openKeyStore } from '../src/key-store'

const dirs: string[] = []
const fresh = (): string => {
  const dir = mkdtempSync(path.join(tmpdir(), 'gw-store-'))
  dirs.push(dir)
  return path.join(dir, 'state')
}
afterEach(() => dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })))

const KEY = { id: '931', apiKey: 'sk-stored0123456789', expiresAt: 1_900_000_000_000 }

describe('the sub-key store', () => {
  it('keeps username → { id, apiKey, expiresAt } in a 0600 file in a 0700 directory, across a restart', () => {
    const dir = fresh()
    const store = openKeyStore(path.join(dir, 'sub-keys.json'))
    expect(store.get('ada')).toBeNull()
    store.put('ada', KEY)
    expect(statSync(dir).mode & 0o777).toBe(0o700)
    expect(statSync(path.join(dir, 'sub-keys.json')).mode & 0o777).toBe(0o600)
    expect(openKeyStore(path.join(dir, 'sub-keys.json')).get('ada')).toEqual(KEY)
  })

  it('writes atomically, leaving no temporary file, and removes', () => {
    const dir = fresh()
    const store = openKeyStore(path.join(dir, 'sub-keys.json'))
    store.put('ada', KEY)
    store.put('bob', { ...KEY, id: '932' })
    store.remove('ada')
    expect(readdirSync(dir)).toEqual(['sub-keys.json'])
    expect([...openKeyStore(path.join(dir, 'sub-keys.json')).all().keys()]).toEqual(['bob'])
  })

  it('refuses to start on a file it cannot read, rather than forget every key', () => {
    const dir = fresh()
    openKeyStore(path.join(dir, 'sub-keys.json'))
    writeFileSync(path.join(dir, 'sub-keys.json'), '{ not json')
    expect(() => openKeyStore(path.join(dir, 'sub-keys.json'))).toThrow(/sub-keys.json/)
  })
})
