import type { ProviderEntry, RemotesStore } from './remotes'

/**
 * ANOTHER COMPUTER AS A SOURCE IN THIS ONE'S MAGPIE: named after the computer, sitting out a few
 * minutes at most, and hidden while it has no model of its own.
 *
 * Hidden, not left: Magpie refuses an empty list and keeps the one it had (0.1.7246), so the echoes
 * already there would stay for good. It goes on fetching a hidden provider's list on its schedule, so
 * the first model that computer has of its own shows it again.
 */

type Told = { readonly ok: true } | { readonly ok: false; readonly why: string }

/**
 * Out of quota, a source sits out until the time it named: a daily cap raised on the other computer
 * would go unnoticed here until midnight. Asked again after this instead.
 */
const REST_CAP = '5m'
/** What Magpie calls a Remote magpie nobody named. */
const UNNAMED = /^Remote magpie(?: \d+)?$/

export interface OwnSourceDeps {
  readonly store: Pick<RemotesStore, 'list' | 'markQuiet'>
  entries(): Promise<ProviderEntry[] | null>
  magpie(args: string[]): Promise<Told>
  /** The models changed: the routing catalog is read again. */
  changed(): void
  log(line: string): void
}

/** This computer's provider for that one, while it is still the one Cookrew made; undefined otherwise. */
async function entryOf(peer: string, deps: OwnSourceDeps): Promise<{ entry: ProviderEntry; name: string; quiet: boolean } | undefined> {
  const remote = deps.store.list().find((r) => r.peer === peer && r.acked !== false)
  if (remote === undefined) return undefined
  const entry = (await deps.entries())?.find((e) => e.id === remote.providerId && e.preset === 'remote-magpie' && e.urls.some((u) => u.includes(`/peer/${peer}`)))
  return entry === undefined ? undefined : { entry, name: remote.name, quiet: remote.quiet === true }
}

const failed = (what: string, answer: Told, deps: OwnSourceDeps): boolean => {
  if (!answer.ok) deps.log(`magpie remote: ${what}: ${answer.why}`)
  return !answer.ok
}

/** That computer listed `own` models of its own: hide the source at none, show again one this app hid. */
export async function sourceListed(peer: string, own: number, deps: OwnSourceDeps): Promise<void> {
  const found = await entryOf(peer, deps)
  if (found === undefined) return
  const { entry, quiet } = found
  if (own === 0 && entry.hidden !== true) {
    // Written first: hidden with no record of who hid it, it would never be shown again.
    deps.store.markQuiet(peer, true)
    if (failed('a source with no models of its own could not be hidden', await deps.magpie(['provider', 'models', entry.id, 'none']), deps)) return
    deps.changed()
  } else if (own > 0 && quiet) {
    // Shown by the owner since: only the record is out of date.
    if (entry.hidden === true && failed('a source could not be shown again', await deps.magpie(['provider', 'models', entry.id, 'all']), deps)) return
    deps.store.markQuiet(peer, false)
    deps.changed()
  }
}

/** Name it after its computer and cap how long it sits out, each only where the owner has not. */
export async function sourceTidied(peer: string, deps: OwnSourceDeps): Promise<void> {
  const found = await entryOf(peer, deps)
  if (found === undefined) return
  const { entry, name } = found
  if (entry.name !== undefined && UNNAMED.test(entry.name)) failed('a source could not be named', await deps.magpie(['provider', 'set', entry.id, `name=${name}`]), deps)
  if (entry.restCapped !== true) failed('a source’s rest could not be capped', await deps.magpie(['provider', 'limit-rest-cap', entry.id, REST_CAP]), deps)
}
