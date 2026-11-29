import { createGate } from './gate'
import type { KeyStore, StoredKey } from './key-store'
import { silentLog, type Log } from './log'
import type { OpenApi, UpstreamKey } from './openapi'
import { createRateLimiter } from './rate-limit'
import { createSerial } from './serial'

/**
 * EVERY USER GOES UPSTREAM WITH THEIR OWN SUB-KEY. It carries the user's
 * daily credit as a BACKSTOP (creditResetInterval daily); the gateway's own
 * ledger is the authority (ledger.ts), so replacing a key never resets
 * anyone's spend. A key is made on a user's first request
 * (`cookrew:<username>`, the tag) and made once however many of that user's
 * requests arrive together (serial.ts).
 *
 * EXPIRY. By default a key never expires (`expiration: 'never'`, accepted by
 * the upstream, probed 2026-11-29) and is replaced only on compromise: delete
 * it upstream (`cookrew-gateway revoke-subkey <user>`) and the gateway makes a
 * new one when the key API shows it gone. With `<n>d`, a key is rotated
 * `rotateBeforeMs` before it ends.
 *
 * REPLACED ONLY ON AUTHORITATIVE LOSS: the key API says it is deleted or
 * expired. An upstream 401, or a key that is disabled (the gateway never
 * disables one, so that is the provider's pause), never makes a new key.
 *
 * Issuance runs shared and RECONCILE exclusive (gate.ts): a key made during a
 * reconcile is never discarded. At most `issuancePerMinute` new keys a
 * minute, across all users.
 */

export interface SubKeysOptions {
  readonly api: OpenApi
  readonly store: KeyStore
  readonly tag: string
  readonly dailyCredit: number
  /** As the upstream takes it: 'never' or '<n>d'. */
  readonly expiration: string
  readonly rotateBeforeMs: number
  readonly issuancePerMinute: number
  readonly now?: () => number
  readonly log?: Log
}

export interface SubKeys {
  keyFor(user: string): Promise<StoredKey>
  /** The upstream refused this key: drop it only if the key API shows it deleted or expired. True when dropped. */
  confirmLost(user: string, id: string): Promise<boolean>
  reconcile(): Promise<void>
}

export class IssuanceLimited extends Error {
  constructor() {
    super('too many new sub-keys this minute')
    this.name = 'IssuanceLimited'
  }
}

const PREFIX = 'cookrew:'
const DAY_MS = 24 * 60 * 60 * 1000
export const descriptionFor = (user: string): string => `${PREFIX}${user}`
export const userOf = (description: string): string | null => /^cookrew:([a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])?)$/.exec(description)?.[1] ?? null

const newestFirst = (a: UpstreamKey, b: UpstreamKey): number => (b.createdAt ?? 0) - (a.createdAt ?? 0)

/** How long a key made with this expiration lives, or null for never. */
export const lifetimeOf = (expiration: string): number | null => {
  const days = /^(\d+)d$/.exec(expiration)?.[1]
  return days === undefined ? null : Number(days) * DAY_MS
}

/** Delete every upstream key of a user (compromise): the running gateway makes a new one on its next refusal. */
export async function revokeUpstream(api: OpenApi, tag: string, user: string): Promise<number> {
  const theirs = (await api.list(tag)).filter((key) => key.description === descriptionFor(user))
  for (const key of theirs) await api.remove(key.id)
  return theirs.length
}

export function createSubKeys(options: SubKeysOptions): SubKeys {
  const { api, store } = options
  const now = options.now ?? Date.now
  const log = options.log ?? silentLog
  const serial = createSerial()
  const gate = createGate()
  const issuance = createRateLimiter(options.issuancePerMinute)
  const lifetimeMs = lifetimeOf(options.expiration)

  const fresh = (key: StoredKey, at: number): boolean => key.expiresAt === null || key.expiresAt - at > options.rotateBeforeMs
  const ended = (expiresAt: number | null): boolean => expiresAt !== null && expiresAt <= now()

  const create = async (user: string): Promise<StoredKey> => {
    if (!issuance.take('*', now()).ok) {
      log({ ev: 'subkey_issuance_limited', user })
      throw new IssuanceLimited()
    }
    const made = await api.create({ description: descriptionFor(user), creditLimit: options.dailyCredit, creditResetInterval: 'daily', expiration: options.expiration, tags: [options.tag] })
    const key: StoredKey = { id: made.id, apiKey: made.apiKey, expiresAt: lifetimeMs === null ? null : now() + lifetimeMs }
    store.put(user, key)
    log({ ev: 'subkey_created', user, credits: options.dailyCredit })
    return key
  }

  const retire = async (user: string, id: string): Promise<void> => {
    try {
      await api.remove(id)
      log({ ev: 'subkey_deleted', user })
    } catch {
      log({ ev: 'subkey_delete_failed', user, note: 'the old sub-key stays upstream until the next reconcile' })
    }
  }

  const obtain = async (user: string): Promise<StoredKey> => {
    const stored = store.get(user)
    if (stored !== null && fresh(stored, now())) return stored
    try {
      const made = await create(user)
      if (stored !== null) await retire(user, stored.id)
      return made
    } catch (error) {
      if (stored !== null && !ended(stored.expiresAt)) {
        log({ ev: 'subkey_rotation_failed', user, note: 'keeping the current sub-key until it expires' })
        return stored
      }
      if (error instanceof IssuanceLimited) throw error
      log({ ev: 'subkey_create_failed', user })
      throw new Error('could not make an upstream sub-key')
    }
  }

  /** Does the key API say this key is no more? Never on a failed question. */
  const gone = async (id: string): Promise<boolean> => {
    try {
      const key = await api.get(id)
      return key === null || ended(key.expiresAt)
    } catch {
      return false
    }
  }

  /** One user's keys against the store, during a reconcile. */
  const settle = async (user: string, theirs: readonly UpstreamKey[]): Promise<void> => {
    const stored = store.get(user)
    const listed = theirs.find((key) => key.id === stored?.id) ?? null
    // Not in the listing is not yet lost: the key API must say so.
    const held = stored === null ? null : listed !== null ? stored : (await gone(stored.id)) ? null : stored
    if (stored !== null && held === null) {
      store.remove(user)
      log({ ev: 'subkey_lost', user })
    }
    const adopt = held === null ? ([...theirs].sort(newestFirst)[0] ?? null) : null
    if (adopt !== null) {
      store.put(user, { id: adopt.id, apiKey: await api.plaintext(adopt.id), expiresAt: adopt.expiresAt })
      log({ ev: 'subkey_adopted', user })
    } else if (stored !== null && listed !== null && listed.expiresAt !== stored.expiresAt) {
      store.put(user, { ...stored, expiresAt: listed.expiresAt })
    }
    const keep = adopt?.id ?? held?.id
    for (const extra of theirs.filter((key) => key.id !== keep)) await retire(user, extra.id)
  }

  return {
    keyFor: (user) => {
      const stored = store.get(user)
      if (stored !== null && fresh(stored, now())) return Promise.resolve(stored)
      return gate.shared(() => serial(user, () => obtain(user)))
    },
    confirmLost: (user, id) =>
      gate.shared(() =>
        serial(user, async () => {
          if (store.get(user)?.id !== id || !(await gone(id))) return false
          store.remove(user)
          log({ ev: 'subkey_lost', user })
          return true
        })
      ),
    reconcile: () =>
      gate.exclusive(async () => {
        const ours = (await api.list(options.tag)).filter((key) => userOf(key.description) !== null)
        const expired = ours.filter((key) => ended(key.expiresAt))
        const live = ours.filter((key) => !expired.includes(key))
        const users = new Set([...store.all().keys(), ...live.map((key) => userOf(key.description) as string)])
        for (const user of users) await serial(user, () => settle(user, live.filter((key) => userOf(key.description) === user)))
        for (const key of expired) await retire(userOf(key.description) as string, key.id)
        log({ ev: 'subkeys_reconciled', count: store.all().size })
      })
  }
}
