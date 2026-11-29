import { randomBytes } from 'node:crypto'
import { readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { MODELS_ORIGIN, MODELS_PROVIDER_ID, MODELS_PROVIDER_NAME } from '../../shared/cloud'

/**
 * THE COOKREW CLOUD PROVIDER IN THIS DEVICE'S MAGPIE (shared/cloud.ts · MODELS).
 *
 * Its key is the device's MODEL PASS, and a pass is a secret: it never goes on
 * a `magpie` command line, where every process of the user can read it. This
 * Magpie (0.1.5092, probed 2026-11-29 in a throwaway home) has no way to take
 * a provider's key on stdin: `provider key <id> -` stores the literal "-",
 * `provider add … key=-` the same, and `provider keys <id> add -` ADDS a second
 * key beside the first, so the placeholder would stay in rotation.
 *
 * THE PASS GOES ONLY INTO AN ENTRY THIS APP OWNS (security review H2): one the
 * app recorded making (`claim`, before the add) AND whose endpoints are exactly
 * the official gateway's. A `cookrew` entry that is not ours is refused with a
 * sentence and never given the pass, read or removed. So:
 *
 *   1. ours missing: claimed, then `magpie provider add "Cookrew Cloud"
 *      id=cookrew url=<official>/v1 anthropic=<official>/anthropic models=…
 *      key=<placeholder>`; ours there: `magpie provider set cookrew url=…
 *      anthropic=… models=…`; then the endpoints checked
 *   2. the pass written into that one entry in ONE write that also pins its
 *      endpoints and drops every other field but its name, icon and models (an
 *      address added meanwhile is never sent the pass); a 0600 temp file,
 *      renamed only if providers.json is still what it was read as, else read
 *      again and merged (an edit Magpie made in between is kept)
 *   3. `magpie provider set cookrew models=…`, no address on it, which Magpie
 *      reads and writes back with the pass in it, and whose change reaches the
 *      gateway the way every CLI change does
 *   4. read back: the entry holds the pass at the official endpoints, or the write failed
 */

export const PASS_PLACEHOLDER = 'cookrew-pass-pending'

export type MagpieRun = (args: readonly string[]) => Promise<{ code: number; stderr: string }>

export type WriterAnswer = { readonly ok: true } | { readonly ok: false; readonly why: string }

export interface CloudProviderEntry {
  readonly origin: string
  readonly models: readonly string[]
  /** Null while the entry holds the placeholder or nothing. */
  readonly pass: string | null
}

export interface CloudProviderWriter {
  /** Ours only: null for no entry, and for a `cookrew` entry this app does not own. */
  read(): CloudProviderEntry | null
  write(input: { origin: string; models: readonly string[]; pass: string }): Promise<WriterAnswer>
  /** Removes ours only, and gives up the claim. */
  remove(): Promise<void>
}

export interface CloudProviderWriterDeps {
  /** The CLI runner; null where Magpie is not installed. Asked afresh each time. */
  run(): MagpieRun | null
  /** providers.json (route/remote-ports.ts · providersFile). */
  file(): string
  /** This app recorded making the entry (cloud-record.ts). */
  owned(): boolean
  /** Recorded before the add: a crash after it leaves an entry this app still knows it made. */
  claim(): void
  release(): void
  /** The one gateway a pass is ever paired with; MODELS_ORIGIN. */
  readonly origin?: string
  /** Tests: called after the new file is made and before providers.json is looked at again. */
  beforeSwap?(): void
}

export const WRITER_WORDS = {
  noMagpie: 'Magpie is not installed on this computer.',
  notOurs: 'A Magpie provider named cookrew already exists; rename it to use Cookrew Cloud.',
  badOrigin: 'Cookrew Cloud answered with an address this app does not use.',
  badModels: 'Cookrew Cloud answered with model names this app cannot give Magpie.',
  notAdded: 'Magpie did not add Cookrew Cloud.',
  notKept: 'Magpie did not keep the Cookrew Cloud key.',
  unreadable: 'Magpie’s providers file could not be changed.'
} as const

const MODEL_ID = /^[A-Za-z0-9._:/-]{1,128}$/
/** What of our entry survives the key write, beside its endpoints and key. */
const KEPT_FIELDS = ['id', 'name', 'icon', 'models', 'baseAPI', 'thisDevice'] as const
const SWAP_TRIES = 4

/** An origin as a URL would name it: https, no path, query or credentials; null for anything else. */
export function gatewayOrigin(value: string): string | null {
  try {
    const url = new URL(value)
    const plain = url.username === '' && url.password === '' && url.search === '' && url.hash === '' && (url.pathname === '/' || url.pathname === '')
    return plain && (url.protocol === 'https:' || url.protocol === 'http:') ? url.origin : null
  } catch {
    return null
  }
}

type Entry = Record<string, unknown>

const readText = (file: string): string | null => {
  try {
    return readFileSync(file, 'utf8')
  } catch {
    return null
  }
}

function parseProviders(text: string | null): { data: Entry; providers: Entry[] } | null {
  if (text === null) return null
  try {
    const data = JSON.parse(text) as unknown
    if (typeof data !== 'object' || data === null || Array.isArray(data)) return null
    const providers = (data as Entry).providers
    return Array.isArray(providers) ? { data: data as Entry, providers: providers as Entry[] } : null
  } catch {
    return null
  }
}

/** Magpie's last sentence on stderr, its log lines and prefix off, the pass cut out should it ever be there. */
const lastLine = (stderr: string, pass: string | null): string =>
  (stderr
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l !== '' && !/^\d{4}\/\d{2}\/\d{2} /.test(l))
    .at(-1)
    ?.replace(/^magpie:\s*/, '')
    .split(pass ?? '\n')
    .join('[pass]')
    .slice(0, 200)) || WRITER_WORDS.notAdded

export function cloudProviderWriter(deps: CloudProviderWriterDeps): CloudProviderWriter {
  const pinned = gatewayOrigin(deps.origin ?? MODELS_ORIGIN) ?? MODELS_ORIGIN
  const chat = `${pinned}/v1`
  const anthropic = `${pinned}/anthropic`
  const entryNow = (): Entry | null => parseProviders(readText(deps.file()))?.providers.find((p) => p.id === MODELS_PROVIDER_ID) ?? null
  const atOfficial = (entry: Entry): boolean => entry.chat === chat && entry.anthropic === anthropic
  /** No address but the two pinned ones anywhere in the entry: nothing else could be sent its key. */
  const onlyOfficial = (entry: Entry): boolean =>
    atOfficial(entry) && Object.entries(entry).every(([field, value]) => field === 'chat' || field === 'anthropic' || !/https?:\/\//i.test(JSON.stringify(value)))
  const isOurs = (entry: Entry): boolean => deps.owned() && atOfficial(entry)

  const read = (): CloudProviderEntry | null => {
    const entry = entryNow()
    if (entry === null || !isOurs(entry)) return null
    const models = Array.isArray(entry.models) ? entry.models.filter((m): m is string => typeof m === 'string') : []
    const key = typeof entry.key === 'string' && entry.key !== '' && entry.key !== PASS_PLACEHOLDER ? entry.key : null
    return { origin: pinned, models, pass: key }
  }

  /** Our entry with only its kept fields, its endpoints pinned and the pass as its key. */
  const pinnedEntry = (entry: Entry, pass: string): Entry => ({
    ...Object.fromEntries(KEPT_FIELDS.flatMap((field) => (entry[field] === undefined ? [] : [[field, entry[field]]]))),
    chat,
    anthropic,
    key: pass
  })

  /** Step 2: one write of the key and the endpoints; renamed only over the file it was made from. */
  const swapKey = (pass: string): boolean => {
    const file = deps.file()
    for (let attempt = 0; attempt < SWAP_TRIES; attempt += 1) {
      const before = readText(file)
      const held = parseProviders(before)
      if (held === null || !held.providers.some((p) => p.id === MODELS_PROVIDER_ID)) return false
      const providers = held.providers.map((p) => (p.id === MODELS_PROVIDER_ID ? pinnedEntry(p, pass) : p))
      const tmp = `${file}.cookrew-${process.pid}-${randomBytes(4).toString('hex')}.tmp`
      try {
        writeFileSync(tmp, `${JSON.stringify({ ...held.data, providers }, null, 2)}\n`, { mode: 0o600 })
        deps.beforeSwap?.()
        // Changed since it was read (Magpie wrote it): read again, and merge into that.
        if (readText(file) !== before) continue
        renameSync(tmp, file)
        return true
      } finally {
        rmSync(tmp, { force: true })
      }
    }
    throw new Error('providers.json kept changing while the key was written')
  }

  const remove = async (): Promise<void> => {
    const entry = entryNow()
    const run = deps.run()
    if (entry !== null && isOurs(entry) && run !== null) {
      const done = await run(['provider', 'rm', MODELS_PROVIDER_ID])
      if (done.code !== 0) {
        console.error(`[cookrew] cloud models: Magpie did not remove its provider: ${lastLine(done.stderr, null)}`)
        return
      }
    }
    // A cookrew entry that is not ours is left as it is; the claim on ours is given up either way.
    if (entry === null || !isOurs(entry) || entryNow() === null) deps.release()
  }

  const write = async (input: { origin: string; models: readonly string[]; pass: string }): Promise<WriterAnswer> => {
    if (gatewayOrigin(input.origin) !== pinned) return { ok: false, why: WRITER_WORDS.badOrigin }
    if (input.models.length === 0 || !input.models.every((m) => MODEL_ID.test(m))) return { ok: false, why: WRITER_WORDS.badModels }
    const run = deps.run()
    if (run === null) return { ok: false, why: WRITER_WORDS.noMagpie }
    const existing = entryNow()
    if (existing !== null && !isOurs(existing)) return { ok: false, why: WRITER_WORDS.notOurs }
    const models = `models=${input.models.join(',')}`
    const fields = [`url=${chat}`, `anthropic=${anthropic}`, models]
    const added = existing === null
    const idsBefore = new Set((parseProviders(readText(deps.file()))?.providers ?? []).map((p) => String(p.id)))
    if (added) deps.claim()
    const first = await run(added ? ['provider', 'add', MODELS_PROVIDER_NAME, `id=${MODELS_PROVIDER_ID}`, ...fields, `key=${PASS_PLACEHOLDER}`] : ['provider', 'set', MODELS_PROVIDER_ID, ...fields])
    const failed = async (why: string): Promise<WriterAnswer> => {
      if (added) {
        await remove().catch(() => undefined)
        // What this add made under another id (Magpie numbers a taken one: cookrew-2) goes too; nothing older is touched.
        const made = (parseProviders(readText(deps.file()))?.providers ?? []).filter((p) => !idsBefore.has(String(p.id)) && String(p.name ?? '').startsWith(MODELS_PROVIDER_NAME))
        for (const one of made) await run(['provider', 'rm', String(one.id)]).catch(() => undefined)
      }
      return { ok: false, why }
    }
    if (first.code !== 0) return failed(lastLine(first.stderr, input.pass))
    const fresh = entryNow()
    if (fresh === null || !atOfficial(fresh)) return failed(added ? WRITER_WORDS.notAdded : WRITER_WORDS.notOurs)
    try {
      if (!swapKey(input.pass)) return await failed(WRITER_WORDS.notAdded)
    } catch (error) {
      console.error('[cookrew] cloud models: providers.json could not be written:', error instanceof Error ? error.message : 'unknown')
      return failed(WRITER_WORDS.unreadable)
    }
    // From here the entry holds the pass: whatever goes wrong takes the entry out, renewal or not.
    const holding = async (why: string): Promise<WriterAnswer> => {
      await remove().catch(() => undefined)
      return { ok: false, why }
    }
    const nudge = await run(['provider', 'set', MODELS_PROVIDER_ID, models])
    if (nudge.code !== 0) return holding(lastLine(nudge.stderr, input.pass))
    const kept = entryNow()
    return kept !== null && onlyOfficial(kept) && read()?.pass === input.pass ? { ok: true } : holding(WRITER_WORDS.notKept)
  }

  return { read, write, remove }
}
