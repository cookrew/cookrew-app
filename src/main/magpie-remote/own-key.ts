import { createHash } from 'node:crypto'
import { SEALED_PLACEHOLDER_KEY, REMOTE_MAGPIE_PRESET } from '../../shared/remote-magpie'

/**
 * A COMPUTER SHARES ITS OWN MODELS ONLY, the giving end. The key given to another computer may use
 * every account here but those behind a Remote magpie provider, so nothing that came from a third
 * computer (or from the asker itself) is passed on. Magpie holds the key to it everywhere: its model
 * list, a model asked for by name, and the members of a routing group, which no filter of names could
 * reach (0.1.7246, measured 2026-12-25). Groups stay shared; they go to this computer's members.
 *
 * Read afresh from Magpie's own files on every request, so a computer connected a minute ago is kept
 * out of the next one. What the owner set on the key stays. Unreadable or refused: not served.
 */

type Told = { readonly ok: true } | { readonly ok: false; readonly why: string }

export interface OwnKeyDeps {
  /** Magpie's providers.json and caller-keys.json as they are now; a throw refuses. */
  readProviders(): string
  readKeys(): string
  magpie(args: string[]): Promise<Told>
  log(line: string): void
}

export interface OwnKey {
  /** Is this key held to this computer's own accounts now (made so when it was not)? Never rejects. */
  held(id: string): Promise<boolean>
  /** A key just made: held to its own, and told the allowances of what it may use. */
  opened(id: string): Promise<boolean>
}

/** Magpie names a provider's key by the start of its SHA-256. */
export const accountId = (key: string): string => createHash('sha256').update(key, 'utf8').digest('hex').slice(0, 10)

interface Providers {
  readonly ids: ReadonlySet<string>
  /** `<provider>/!<account>` for every Remote magpie here. */
  readonly out: readonly string[]
}

export function remoteAccounts(text: string): Providers {
  const list = (JSON.parse(text) as { providers?: unknown }).providers ?? []
  if (!Array.isArray(list)) throw new Error('Magpie’s providers are not readable.')
  const rows = list as Record<string, unknown>[]
  const out = rows
    .filter((p) => p?.preset === REMOTE_MAGPIE_PRESET)
    .flatMap((p) => {
      const more = Array.isArray(p.keys) ? p.keys.map((k) => (typeof k === 'string' ? k : (k as { key?: unknown } | null)?.key)) : []
      const keys = [p.key, ...more].filter((k): k is string => typeof k === 'string' && k !== '')
      if (typeof p.id !== 'string' || keys.length === 0) throw new Error('A Remote magpie here has no key to keep out.')
      return keys.map((k) => `${String(p.id)}/!${accountId(k)}`)
    })
  return { ids: new Set(rows.flatMap((p) => (typeof p?.id === 'string' ? [p.id] : []))), out: [...new Set(out)] }
}

function accountsOf(text: string, id: string): readonly string[] {
  const parsed = JSON.parse(text) as unknown
  const row = Array.isArray(parsed) ? (parsed as Record<string, unknown>[]).find((k) => k?.id === id) : undefined
  if (row === undefined) throw new Error('Magpie does not list the key.')
  if (row.accounts === undefined || row.accounts === null) return []
  if (!Array.isArray(row.accounts) || !row.accounts.every((a) => typeof a === 'string')) throw new Error('The key’s accounts are not readable.')
  return row.accounts as string[]
}

export function createOwnKey(deps: OwnKeyDeps): OwnKey {
  /** What is still to be kept out, beside what the key already says. */
  const missing = (id: string): { held: readonly string[]; missing: readonly string[]; ids: ReadonlySet<string> } => {
    const { ids, out } = remoteAccounts(deps.readProviders())
    const held = accountsOf(deps.readKeys(), id)
    return { held, ids, missing: out.filter((a) => !held.includes(a)) }
  }
  const told = async (args: string[]): Promise<void> => {
    const answer = await deps.magpie(args)
    if (!answer.ok) throw new Error(answer.why)
  }
  const hold = async (id: string): Promise<void> => {
    const now = missing(id)
    if (now.missing.length === 0) return
    // A computer disconnected since: Magpie refuses a list that names a provider it no longer has.
    const gone = (a: string): boolean => a.endsWith(`/!${accountId(SEALED_PLACEHOLDER_KEY)}`) && !now.ids.has(a.split('/')[0])
    await told(['gateway-key', 'accounts', id, ...now.held.filter((a) => !gone(a)), ...now.missing])
    if (missing(id).missing.length > 0) throw new Error('Magpie did not keep the change.')
    // Magpie tells a key held to some accounts nothing of their allowances until this is on.
    await told(['gateway-key', 'quotas', id, 'on'])
  }
  /** One change at a time: two at once would each write the list the other one read. */
  let lane: Promise<unknown> = Promise.resolve()
  const inTurn = (work: () => Promise<void>): Promise<boolean> => {
    const next = lane.then(work).then(
      () => true,
      (error: unknown) => {
        deps.log(`magpie remote: a key could not be held to this computer's own models: ${error instanceof Error ? error.message : 'unknown'}`)
        return false
      }
    )
    lane = next
    return next
  }
  return {
    held: async (id) => {
      try {
        if (missing(id).missing.length === 0) return true
      } catch {
        // Said in the log by the turn below, which reads again.
      }
      return inTurn(() => hold(id))
    },
    opened: (id) =>
      inTurn(async () => {
        await hold(id)
        await told(['gateway-key', 'quotas', id, 'on'])
      })
  }
}
