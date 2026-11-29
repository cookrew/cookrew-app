import type { KeyStore, StoredKey } from './key-store'
import { silentLog, type Log } from './log'
import type { OpenApi, UpstreamKey } from './openapi'
import { createSerial } from './serial'

/**
 * EVERY USER GOES UPSTREAM WITH THEIR OWN SUB-KEY, which carries their daily
 * credit cap (creditResetInterval daily): the upstream enforces it, so the
 * gateway needs no ledger of its own. A key is made on a user's first request
 * (`cookrew:<username>`, the tag), kept in the store, rotated `rotateBeforeMs`
 * before it expires, and made once however many of that user's requests
 * arrive together: everything that changes a user's key runs one at a time
 * for that user (serial.ts).
 *
 * RECONCILE, at start: the upstream's tagged keys are the truth. A stored key
 * the upstream no longer has is dropped; a user's key the store lost (a crash
 * between the create and the write) is adopted; a user's extra keys and
 * expired keys are deleted.
 */

export interface SubKeysOptions {
  readonly api: OpenApi
  readonly store: KeyStore
  readonly tag: string
  readonly dailyCredit: number
  /** As the upstream takes it: '90d'. */
  readonly expiration: string
  /** The same span, in ms. */
  readonly lifetimeMs: number
  readonly rotateBeforeMs: number
  readonly now?: () => number
  readonly log?: Log
}

export interface SubKeys {
  keyFor(user: string): Promise<StoredKey>
  /** The upstream refused this key as unknown: drop it, so the next request makes another. */
  forget(user: string, id: string): Promise<void>
  usage(user: string): Promise<{ readonly usedCredit: number; readonly dailyCredit: number }>
  reconcile(): Promise<void>
}

const PREFIX = 'cookrew:'
export const descriptionFor = (user: string): string => `${PREFIX}${user}`
export const userOf = (description: string): string | null => /^cookrew:([a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])?)$/.exec(description)?.[1] ?? null

const newestFirst = (a: UpstreamKey, b: UpstreamKey): number => (b.createdAt ?? 0) - (a.createdAt ?? 0)

export function createSubKeys(options: SubKeysOptions): SubKeys {
  const { api, store } = options
  const now = options.now ?? Date.now
  const log = options.log ?? silentLog
  const serial = createSerial()

  /** Not near its end: used as it is, without asking for the user's turn. */
  const fresh = (key: StoredKey | null, at: number): boolean => key !== null && key.expiresAt - at > options.rotateBeforeMs

  const create = async (user: string): Promise<StoredKey> => {
    const made = await api.create({
      description: descriptionFor(user),
      creditLimit: options.dailyCredit,
      creditResetInterval: 'daily',
      expiration: options.expiration,
      tags: [options.tag]
    })
    const key: StoredKey = { id: made.id, apiKey: made.apiKey, expiresAt: now() + options.lifetimeMs }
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
    } catch {
      if (stored !== null && stored.expiresAt > now()) {
        log({ ev: 'subkey_rotation_failed', user, note: 'keeping the current sub-key until it expires' })
        return stored
      }
      log({ ev: 'subkey_create_failed', user })
      throw new Error('could not make an upstream sub-key')
    }
  }

  /** One user's keys against the store: keep the stored one if the upstream has it, else adopt the newest; delete the rest. */
  const settle = async (user: string, theirs: readonly UpstreamKey[]): Promise<void> => {
    const stored = store.get(user)
    const held = theirs.find((key) => key.id === stored?.id) ?? null
    if (stored !== null && held === null) {
      store.remove(user)
      log({ ev: 'subkey_lost', user })
    }
    const kept = held ?? [...theirs].sort(newestFirst)[0] ?? null
    if (kept !== null && held === null) {
      store.put(user, { id: kept.id, apiKey: await api.plaintext(kept.id), expiresAt: kept.expiresAt ?? now() + options.lifetimeMs })
      log({ ev: 'subkey_adopted', user })
    } else if (stored !== null && held !== null && held.expiresAt !== null && held.expiresAt !== stored.expiresAt) {
      store.put(user, { ...stored, expiresAt: held.expiresAt })
    }
    for (const extra of theirs.filter((key) => key.id !== kept?.id)) await retire(user, extra.id)
  }

  return {
    keyFor: (user) => {
      const stored = store.get(user)
      return stored !== null && fresh(stored, now()) ? Promise.resolve(stored) : serial(user, () => obtain(user))
    },
    forget: (user, id) =>
      serial(user, async () => {
        if (store.get(user)?.id !== id) return
        store.remove(user)
        log({ ev: 'subkey_forgotten', user })
      }),
    usage: async (user) => {
      const stored = store.get(user)
      const key = stored === null ? null : await api.get(stored.id)
      return { usedCredit: key?.usedCredit ?? 0, dailyCredit: key?.creditLimit ?? options.dailyCredit }
    },
    reconcile: async () => {
      const at = now()
      const ours = (await api.list(options.tag)).filter((key) => userOf(key.description) !== null)
      const expired = ours.filter((key) => key.expiresAt !== null && key.expiresAt <= at)
      const live = ours.filter((key) => !expired.includes(key))
      const users = new Set([...store.all().keys(), ...live.map((key) => userOf(key.description) as string)])
      for (const user of users) await serial(user, () => settle(user, live.filter((key) => userOf(key.description) === user)))
      for (const key of expired) await retire(userOf(key.description) as string, key.id)
      log({ ev: 'subkeys_reconciled', count: store.all().size })
    }
  }
}
