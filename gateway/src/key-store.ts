import { randomBytes } from 'node:crypto'
import { chmodSync, closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, writeSync } from 'node:fs'
import path from 'node:path'

/**
 * EACH USER'S UPSTREAM SUB-KEY, on disk: { username → { id, apiKey,
 * expiresAt } } in one JSON file, mode 0600, in a directory of mode 0700.
 * Written whole to a temporary file beside it and renamed over it, so a
 * crash leaves the old file or the new one, never half of either. A file
 * that cannot be read stops the gateway rather than being overwritten: an
 * empty store would make a fresh key for everyone.
 */

export interface StoredKey {
  readonly id: string
  readonly apiKey: string
  readonly expiresAt: number
}

export interface KeyStore {
  get(user: string): StoredKey | null
  all(): ReadonlyMap<string, StoredKey>
  put(user: string, key: StoredKey): void
  remove(user: string): void
}

interface Persisted {
  readonly version: 1
  readonly users: Readonly<Record<string, StoredKey>>
}

const isStored = (value: unknown): value is StoredKey => {
  if (typeof value !== 'object' || value === null) return false
  const key = value as Record<string, unknown>
  return typeof key.id === 'string' && key.id !== '' && typeof key.apiKey === 'string' && key.apiKey !== '' && typeof key.expiresAt === 'number'
}

function read(file: string): ReadonlyMap<string, StoredKey> {
  if (!existsSync(file)) return new Map()
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as Partial<Persisted>
    const users = typeof parsed.users === 'object' && parsed.users !== null ? parsed.users : {}
    return new Map(Object.entries(users).filter((entry): entry is [string, StoredKey] => isStored(entry[1])))
  } catch (error) {
    throw new Error(`cannot read the sub-key store ${file}: ${error instanceof Error ? error.name : 'unknown error'}; fix or move it aside`)
  }
}

function write(file: string, users: ReadonlyMap<string, StoredKey>): void {
  const persisted: Persisted = { version: 1, users: Object.fromEntries(users) }
  const temporary = `${file}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`
  const fd = openSync(temporary, 'w', 0o600)
  try {
    writeSync(fd, `${JSON.stringify(persisted, null, 2)}\n`)
    fsyncSync(fd)
  } finally {
    closeSync(fd)
  }
  renameSync(temporary, file)
  chmodSync(file, 0o600)
}

export function openKeyStore(file: string): KeyStore {
  const dir = path.dirname(file)
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  chmodSync(dir, 0o700)
  let users = read(file)
  if (existsSync(file)) chmodSync(file, 0o600)

  const replace = (next: ReadonlyMap<string, StoredKey>): void => {
    write(file, next)
    users = next
  }

  return {
    get: (user) => users.get(user) ?? null,
    all: () => users,
    put: (user, key) => replace(new Map([...users, [user, { id: key.id, apiKey: key.apiKey, expiresAt: key.expiresAt }]])),
    remove: (user) => {
      if (users.has(user)) replace(new Map([...users].filter(([name]) => name !== user)))
    }
  }
}
