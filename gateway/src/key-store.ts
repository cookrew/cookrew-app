import { chmodSync, closeSync, existsSync, fsyncSync, openSync, readFileSync, writeSync } from 'node:fs'
import path from 'node:path'
import { privateDir, writeAtomically } from './atomic-file'

/**
 * EACH USER'S UPSTREAM SUB-KEY, on disk: an append-only journal, one JSON
 * line per change (`put` a user's key, `remove` it), mode 0600 in a folder of
 * mode 0700. A change appends and fsyncs its own line, so a new user costs one
 * line, not a rewrite of every key. On open the journal is replayed and
 * compacted (rewritten atomically as one `put` per user). A last line torn by
 * a crash is ignored; any other unreadable line stops the gateway rather than
 * forget keys (an empty store would make a fresh key for everyone).
 */

export interface StoredKey {
  readonly id: string
  readonly apiKey: string
  /** ms, or null for a key that never expires. */
  readonly expiresAt: number | null
}

export interface KeyStore {
  get(user: string): StoredKey | null
  all(): ReadonlyMap<string, StoredKey>
  put(user: string, key: StoredKey): void
  remove(user: string): void
}

type Entry = { readonly op: 'put'; readonly user: string; readonly key: StoredKey } | { readonly op: 'remove'; readonly user: string }

const isStored = (value: unknown): value is StoredKey => {
  if (typeof value !== 'object' || value === null) return false
  const key = value as Record<string, unknown>
  return typeof key.id === 'string' && key.id !== '' && typeof key.apiKey === 'string' && key.apiKey !== '' && (key.expiresAt === null || typeof key.expiresAt === 'number')
}

const entryOf = (line: string): Entry | null => {
  try {
    const raw = JSON.parse(line) as Record<string, unknown>
    if (typeof raw.user !== 'string' || raw.user === '') return null
    if (raw.op === 'remove') return { op: 'remove', user: raw.user }
    return raw.op === 'put' && isStored(raw.key) ? { op: 'put', user: raw.user, key: raw.key } : null
  } catch {
    return null
  }
}

const apply = (users: ReadonlyMap<string, StoredKey>, entry: Entry): ReadonlyMap<string, StoredKey> =>
  entry.op === 'put' ? new Map([...users, [entry.user, entry.key]]) : new Map([...users].filter(([name]) => name !== entry.user))

function replay(file: string): ReadonlyMap<string, StoredKey> {
  if (!existsSync(file)) return new Map()
  const text = readFileSync(file, 'utf8')
  const lines = text.split('\n')
  const torn = lines.pop() ?? ''
  const entries = lines.filter((line) => line.trim() !== '').map((line) => ({ line, entry: entryOf(line) }))
  if (entries.some((one) => one.entry === null)) throw new Error(`cannot read the sub-key store ${file}: a line is not a change; fix or move it aside`)
  // A last line with no newline after it is a write a crash cut short, unless it reads whole.
  const last = torn.trim() === '' ? null : entryOf(torn)
  return [...entries.map((one) => one.entry as Entry), ...(last === null ? [] : [last])].reduce(apply, new Map<string, StoredKey>())
}

const lineOf = (entry: Entry): string => `${JSON.stringify(entry)}\n`

function appendDurably(file: string, line: string): void {
  const fd = openSync(file, 'a', 0o600)
  try {
    writeSync(fd, line)
    fsyncSync(fd)
  } finally {
    closeSync(fd)
  }
}

export function openKeyStore(file: string): KeyStore {
  privateDir(path.dirname(file))
  let users = replay(file)
  writeAtomically(file, [...users].map(([user, key]) => lineOf({ op: 'put', user, key })).join(''))

  const change = (entry: Entry): void => {
    appendDurably(file, lineOf(entry))
    chmodSync(file, 0o600)
    users = apply(users, entry)
  }

  return {
    get: (user) => users.get(user) ?? null,
    all: () => users,
    put: (user, key) => change({ op: 'put', user, key: { id: key.id, apiKey: key.apiKey, expiresAt: key.expiresAt } }),
    remove: (user) => {
      if (users.has(user)) change({ op: 'remove', user })
    }
  }
}
