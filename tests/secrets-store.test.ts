// ONE FILE PER SECRET, UNDER A DIRECTORY NOBODY ELSE CAN LIST — and the
// value comes out of exactly one call.
import { mkdtempSync, mkdirSync, readdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { expectMode } from './support/file-mode'
import { createSecretsStore, STALE_TMP_MS } from '../src/main/secrets-store'

const fresh = () => {
  const base = mkdtempSync(path.join(tmpdir(), 'cookrew-secrets-'))
  // A wall clock that still moves on every call: the sweep compares it with
  // file mtimes, and the dates in the records must still differ per put.
  let t = Date.now()
  const store = createSecretsStore({ baseDir: base, now: () => (t += 1000) })
  return { base, store }
}
const VALUE = 'sk_live_51Hx9QxTESTVALUE0000'

describe('createSecretsStore', () => {
  it('keeps the directory 0700 and each file 0600, written whole', () => {
    const { base, store } = fresh()
    store.put('stripe-key', VALUE)
    const dir = path.join(base, 'secrets')
    expectMode(dir, 0o700)
    expectMode(path.join(dir, 'stripe-key'), 0o600)
    expect(readdirSync(dir)).toEqual(['stripe-key'])
    expect(JSON.parse(readFileSync(path.join(dir, 'stripe-key'), 'utf8'))).toMatchObject({
      value: VALUE,
      served: false
    })
  })

  it('reads back the value, the flag and both dates; an update keeps createdAt', () => {
    const { store } = fresh()
    const first = store.put('stripe-key', VALUE)
    const again = store.put('stripe-key', `${VALUE}2`, { served: true })
    const record = store.read('stripe-key')
    expect(record).toEqual({ value: `${VALUE}2`, served: true, createdAt: first.updatedAt, updatedAt: again.updatedAt })
    expect(again.updatedAt).toBeGreaterThan(first.updatedAt)
    expect(store.read('nothing-here')).toBeNull()
  })

  it('refuses a name that is not a slot name, and an empty value', () => {
    const { store } = fresh()
    for (const bad of ['Stripe', '-x', 'a b', 'a'.repeat(65), '../etc', '']) {
      expect(() => store.put(bad, VALUE)).toThrow(/not a secret name|value/)
      expect(() => store.read(bad)).toThrow(/not a secret name/)
    }
    expect(() => store.put('ok-name', '')).toThrow(/needs a value/)
  })

  it('list() carries names, flags and dates — NEVER a value', () => {
    const { store } = fresh()
    store.put('b-key', VALUE, { served: true })
    store.put('a-key', `${VALUE}A`)
    const rows = store.list()
    expect(rows.map((row) => row.name)).toEqual(['a-key', 'b-key'])
    expect(rows[1]).toEqual({ name: 'b-key', served: true, updatedAt: expect.any(Number) })
    expect(JSON.stringify(rows)).not.toContain('sk_live')
    expect(Object.keys(rows[0])).toEqual(['name', 'served', 'updatedAt'])
  })

  it('remove() forgets one secret and says whether there was one', () => {
    const { store } = fresh()
    store.put('a-key', VALUE)
    expect(store.remove('a-key')).toBe(true)
    expect(store.remove('a-key')).toBe(false)
    expect(store.read('a-key')).toBeNull()
    expect(store.list()).toEqual([])
  })

  it('an empty or missing directory lists nothing and reads null', () => {
    const { store } = fresh()
    expect(store.list()).toEqual([])
    expect(store.read('a-key')).toBeNull()
  })
})

describe('the write is wx, and the sweep knows a crash from a live writer', () => {
  const planted = (base: string) => {
    const dir = path.join(base, 'secrets')
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    const file = path.join(dir, `stripe-key.${process.pid}.tmp`)
    writeFileSync(file, 'planted', { mode: 0o644 })
    return { dir, file }
  }

  it('a FRESH file at the tmp path is another writer\'s: the put fails, the file keeps its bytes', () => {
    const { base, store } = fresh()
    const { dir, file } = planted(base)
    expect(() => store.put('stripe-key', VALUE)).toThrow(/EEXIST/)
    expect(readFileSync(file, 'utf8')).toBe('planted')
    expect(store.read('stripe-key')).toBeNull()
    // Neither list nor remove touches a file younger than the stale age.
    store.list()
    store.remove('stripe-key')
    expect(readdirSync(dir)).toEqual([path.basename(file)])
  })

  it('a STALE file at the tmp path was a crash: the put sweeps it first and lands at 0600', () => {
    const { base, store } = fresh()
    const { dir, file } = planted(base)
    const old = new Date(Date.now() - STALE_TMP_MS - 5_000)
    utimesSync(file, old, old)
    store.put('stripe-key', VALUE)
    expect(store.read('stripe-key')?.value).toBe(VALUE)
    expect(readdirSync(dir)).toEqual(['stripe-key'])
    expectMode(path.join(dir, 'stripe-key'), 0o600)
  })

  it('list() and remove() sweep a stale tmp file too', () => {
    const { base, store } = fresh()
    const { dir, file } = planted(base)
    const old = new Date(Date.now() - STALE_TMP_MS - 5_000)
    utimesSync(file, old, old)
    store.list()
    expect(readdirSync(dir)).toEqual([])
  })
})

describe('the change signal', () => {
  it('fires after a put and after a remove, and an unsubscribed listener stays quiet', () => {
    const { store } = fresh()
    let fired = 0
    const off = store.onChange(() => (fired += 1))
    store.put('a-key', VALUE)
    expect(fired).toBe(1)
    store.remove('a-key')
    expect(fired).toBe(2)
    store.remove('a-key')
    expect(fired).toBe(2)
    off()
    store.put('a-key', VALUE)
    expect(fired).toBe(2)
  })
})

// A VALUE FROM AN OLDER COOKREW (owner 2026-12-02): its key was another's, so it
// cannot be opened — read says null with words, the slot is not broken, and the
// owner entering it again replaces it.
describe('a value sealed by another build', () => {
  const keyOf = (byte: number) => ({
    available: () => true,
    seal: (value: string) => Buffer.from(`${byte}:${value}`),
    open: (box: Buffer) => {
      const [which, ...rest] = box.toString().split(':')
      if (which !== String(byte)) throw new Error('another key')
      return rest.join(':')
    }
  })

  it('reads null, says why once, and keeps the file', () => {
    const base = mkdtempSync(path.join(tmpdir(), 'cookrew-secrets-'))
    createSecretsStore({ baseDir: base, sealer: keyOf(1) }).put('stripe-key', VALUE)
    const warnings: string[] = []
    const store = createSecretsStore({ baseDir: base, sealer: keyOf(2), warn: (m: string) => warnings.push(m) })
    expect(store.read('stripe-key')).toBeNull()
    expect(store.unreadable('stripe-key')).toBe(true)
    // Once, and it names the slot the owner fills again — the sentence, not a stack.
    expect(warnings).toHaveLength(1)
    expect(warnings[0]).toContain('stripe-key')
    expect(warnings[0]).toContain('enter it again')
    // The file is still there for the build that can open it.
    const kept = readFileSync(path.join(base, 'secrets', 'stripe-key'), 'utf8')
    expect(kept).toContain('"sealed"')
    expect(kept).not.toContain(VALUE)
    // Entering it again replaces it, and the slot is readable as itself again.
    store.put('stripe-key', 'sk_live_NEW')
    expect(store.read('stripe-key')?.value).toBe('sk_live_NEW')
    expect(store.unreadable('stripe-key')).toBe(false)
  })
})
