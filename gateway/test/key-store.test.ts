import { afterEach, describe, expect, it } from 'vitest'
import { appendFileSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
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
const NEVER = { id: '932', apiKey: 'sk-never0123456789', expiresAt: null }

describe('the sub-key store', () => {
  it('keeps username → { id, apiKey, expiresAt } in a 0600 file in a 0700 directory, across a restart', () => {
    const dir = fresh()
    const store = openKeyStore(path.join(dir, 'sub-keys.json'))
    expect(store.get('ada')).toBeNull()
    store.put('ada', KEY)
    store.put('bob', NEVER)
    if (process.platform !== 'win32') {
      expect(statSync(dir).mode & 0o777).toBe(0o700)
      expect(statSync(path.join(dir, 'sub-keys.json')).mode & 0o777).toBe(0o600)
    }
    expect(openKeyStore(path.join(dir, 'sub-keys.json')).get('ada')).toEqual(KEY)
    expect(openKeyStore(path.join(dir, 'sub-keys.json')).get('bob')).toEqual(NEVER)
  })

  it('appends one line per change rather than rewriting the store, and replays it', () => {
    const dir = fresh()
    const file = path.join(dir, 'sub-keys.json')
    const store = openKeyStore(file)
    store.put('ada', KEY)
    const first = readFileSync(file, 'utf8')
    store.put('bob', { ...KEY, id: '933' })
    store.remove('ada')
    const after = readFileSync(file, 'utf8')
    expect(after.startsWith(first)).toBe(true)
    expect(after.trim().split('\n')).toHaveLength(3)
    expect(readdirSync(dir)).toEqual(['sub-keys.json'])
    expect([...openKeyStore(file).all().keys()]).toEqual(['bob'])
  })

  it('compacts on open, and ignores a last line torn by a crash', () => {
    const dir = fresh()
    const file = path.join(dir, 'sub-keys.json')
    const store = openKeyStore(file)
    for (let i = 0; i < 5; i += 1) store.put('ada', { ...KEY, id: String(i) })
    appendFileSync(file, '{"op":"put","user":"bob","ke')
    const reopened = openKeyStore(file)
    expect(reopened.get('ada')?.id).toBe('4')
    expect(reopened.get('bob')).toBeNull()
    expect(readFileSync(file, 'utf8').trim().split('\n')).toHaveLength(1)
  })

  it('refuses to start on a file it cannot read, rather than forget every key', () => {
    const dir = fresh()
    openKeyStore(path.join(dir, 'sub-keys.json')).put('ada', KEY)
    writeFileSync(path.join(dir, 'sub-keys.json'), '{ not json\n{"op":"put","user":"ada","key":{"id":"1","apiKey":"sk-x","expiresAt":null}}\n')
    expect(() => openKeyStore(path.join(dir, 'sub-keys.json'))).toThrow(/sub-keys.json/)
  })
})
