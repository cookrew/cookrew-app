import type { NewKey, OpenApi, UpstreamKey } from '../../src/openapi'

/**
 * RouterBrain's key API, in memory: what the sub-key manager and the global
 * cap talk to in a test. Each create can be held open (`hold`) so a test can
 * crowd it with concurrent asks.
 */

export interface FakeKey extends UpstreamKey {
  readonly apiKey: string
}

export interface FakeOpenApi extends OpenApi {
  readonly keys: () => readonly FakeKey[]
  readonly creates: () => number
  readonly removed: () => readonly string[]
  seed(key: Partial<FakeKey> & { description: string }): FakeKey
  setUsed(id: string, used: number): void
  hold(): () => void
  holdLists(): () => void
  setEnabled(id: string, enabled: boolean): void
  retag(id: string, tags: readonly string[]): void
  lastCreate(): NewKey | null
  failCreates(fail: boolean): void
  failLists(fail: boolean): void
}

export function makeFakeOpenApi(now: () => number): FakeOpenApi {
  let keys: readonly FakeKey[] = []
  let next = 100
  let creates = 0
  let removed: readonly string[] = []
  let gate: Promise<void> | null = null
  let listGate: Promise<void> | null = null
  let last: NewKey | null = null
  let createsFail = false
  let listsFail = false

  const make = (input: Partial<FakeKey> & { description: string }): FakeKey => {
    next += 1
    return {
      id: String(next),
      apiKey: `sk-fake${next}${'x'.repeat(30)}`,
      enabled: true,
      creditLimit: 14_000_000,
      expiresAt: now() + 90 * 86_400_000,
      usedCredit: 0,
      tags: ['cookrew-cloud'],
      createdAt: now(),
      ...input
    }
  }
  const bare = ({ apiKey: _apiKey, ...key }: FakeKey): UpstreamKey => key

  return {
    keys: () => keys,
    creates: () => creates,
    removed: () => removed,
    seed: (input) => {
      const key = make(input)
      keys = [...keys, key]
      return key
    },
    setUsed: (id, used) => {
      keys = keys.map((key) => (key.id === id ? { ...key, usedCredit: used } : key))
    },
    hold: () => {
      let release = (): void => undefined
      gate = new Promise((resolve) => (release = resolve))
      return () => {
        gate = null
        release()
      }
    },
    holdLists: () => {
      let release = (): void => undefined
      listGate = new Promise((resolve) => (release = resolve))
      return () => {
        listGate = null
        release()
      }
    },
    setEnabled: (id, enabled) => {
      keys = keys.map((key) => (key.id === id ? { ...key, enabled } : key))
    },
    retag: (id, tags) => {
      keys = keys.map((key) => (key.id === id ? { ...key, tags } : key))
    },
    lastCreate: () => last,
    failCreates: (fail) => void (createsFail = fail),
    failLists: (fail) => void (listsFail = fail),
    create: async (input: NewKey) => {
      creates += 1
      last = input
      if (gate !== null) await gate
      if (createsFail) throw new Error('create refused')
      const days = /^(\d+)d$/.exec(input.expiration)?.[1]
      const key = make({ description: input.description, creditLimit: input.creditLimit, tags: input.tags, expiresAt: days === undefined ? null : now() + Number(days) * 86_400_000 })
      keys = [...keys, key]
      return { id: key.id, apiKey: key.apiKey }
    },
    list: async (tag) => {
      // The listing is what was there when asked, even if it is answered later (a slow page).
      const asked = keys
      if (listGate !== null) await listGate
      if (listsFail) throw new Error('list refused')
      return asked.filter((key) => key.tags.includes(tag)).map(bare)
    },
    get: async (id) => {
      const key = keys.find((one) => one.id === id)
      return key === undefined ? null : bare(key)
    },
    plaintext: async (id) => {
      const key = keys.find((one) => one.id === id)
      if (key === undefined) throw new Error('no such key')
      return key.apiKey
    },
    remove: async (id) => {
      removed = [...removed, id]
      keys = keys.filter((key) => key.id !== id)
    }
  }
}
