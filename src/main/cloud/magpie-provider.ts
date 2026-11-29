import { randomBytes } from 'node:crypto'
import { readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { MODELS_PROVIDER_ID, MODELS_PROVIDER_NAME } from '../../shared/cloud'

/**
 * THE COOKREW CLOUD PROVIDER IN THIS DEVICE'S MAGPIE (shared/cloud.ts · MODELS).
 *
 * Its key is the device's MODEL PASS, and a pass is a secret: it never goes on
 * a `magpie` command line, where every process of the user can read it. This
 * Magpie (0.1.5092, probed 2026-11-29 in a throwaway home) has no way to take
 * a provider's key on stdin: `provider key <id> -` stores the literal "-",
 * `provider add … key=-` the same, and `provider keys <id> add -` ADDS a second
 * key beside the first, so the placeholder would stay in rotation. So:
 *
 *   1. `magpie provider add "Cookrew Cloud" id=cookrew url=<origin>/v1
 *      anthropic=<origin>/anthropic models=… key=<placeholder>`, once
 *   2. the pass written into that one entry's `key` in providers.json, by an
 *      atomic rename of a 0600 file (every other provider and field as it was)
 *   3. `magpie provider set cookrew url=… anthropic=… models=…`, which Magpie
 *      reads and writes back with the pass in it, and whose change reaches the
 *      gateway the way every CLI change does
 *   4. read back: the entry holds the pass, or the write failed
 *
 * A renewal is steps 2 to 4. Turning it off is `magpie provider rm cookrew`.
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
  read(): CloudProviderEntry | null
  write(input: { origin: string; models: readonly string[]; pass: string }): Promise<WriterAnswer>
  remove(): Promise<void>
}

export interface CloudProviderWriterDeps {
  /** The CLI runner; null where Magpie is not installed. Asked afresh each time. */
  run(): MagpieRun | null
  /** providers.json (route/remote-ports.ts · providersFile). */
  file(): string
}

export const WRITER_WORDS = {
  noMagpie: 'Magpie is not installed on this computer.',
  badOrigin: 'Cookrew Cloud answered with an address this app does not use.',
  badModels: 'Cookrew Cloud answered with model names this app cannot give Magpie.',
  notAdded: 'Magpie did not add Cookrew Cloud.',
  notKept: 'Magpie did not keep the Cookrew Cloud key.',
  unreadable: 'Magpie’s providers file could not be changed.'
} as const

const MODEL_ID = /^[A-Za-z0-9._:/-]{1,128}$/
const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]'])

/** https anywhere, http only on this computer's loopback (a gateway under test); no path, query or credentials. */
export function gatewayOrigin(value: string): string | null {
  try {
    const url = new URL(value)
    const plain = url.username === '' && url.password === '' && url.search === '' && url.hash === '' && (url.pathname === '/' || url.pathname === '')
    const allowed = url.protocol === 'https:' || (url.protocol === 'http:' && LOOPBACK.has(url.hostname))
    return plain && allowed ? url.origin : null
  } catch {
    return null
  }
}

type Entry = Record<string, unknown>

function readProviders(file: string): { data: Entry; providers: Entry[] } | null {
  try {
    const data = JSON.parse(readFileSync(file, 'utf8')) as unknown
    if (typeof data !== 'object' || data === null || Array.isArray(data)) return null
    const providers = (data as Entry).providers
    return Array.isArray(providers) ? { data: data as Entry, providers: providers as Entry[] } : null
  } catch {
    return null
  }
}

/** One file swapped in whole, under a name no other writer uses: a reader sees the old file or the new one. */
function replaceFile(file: string, text: string): void {
  const tmp = `${file}.cookrew-${process.pid}-${randomBytes(4).toString('hex')}.tmp`
  try {
    writeFileSync(tmp, text, { mode: 0o600 })
    renameSync(tmp, file)
  } catch (error) {
    rmSync(tmp, { force: true })
    throw error instanceof Error ? error : new Error(String(error))
  }
}

const stripSuffix = (value: unknown, suffix: string): string | null =>
  typeof value === 'string' && value.endsWith(suffix) ? value.slice(0, -suffix.length) : null

function entryOf(raw: Entry): CloudProviderEntry | null {
  const origin = stripSuffix(raw.chat, '/v1') ?? stripSuffix(raw.anthropic, '/anthropic')
  if (origin === null) return null
  const models = Array.isArray(raw.models) ? raw.models.filter((m): m is string => typeof m === 'string') : []
  const key = typeof raw.key === 'string' && raw.key !== '' && raw.key !== PASS_PLACEHOLDER ? raw.key : null
  return { origin, models, pass: key }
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
  const ours = (): Entry | null => readProviders(deps.file())?.providers.find((p) => p.id === MODELS_PROVIDER_ID) ?? null

  const read = (): CloudProviderEntry | null => {
    const raw = ours()
    return raw === null ? null : entryOf(raw)
  }

  /** Step 2: the pass into our entry, everything else as it was. */
  const writeKey = (pass: string): boolean => {
    const file = deps.file()
    const held = readProviders(file)
    if (held === null || !held.providers.some((p) => p.id === MODELS_PROVIDER_ID)) return false
    const providers = held.providers.map((p) => (p.id === MODELS_PROVIDER_ID ? { ...p, key: pass } : p))
    replaceFile(file, `${JSON.stringify({ ...held.data, providers }, null, 2)}\n`)
    return true
  }

  const remove = async (): Promise<void> => {
    const run = deps.run()
    if (run === null || ours() === null) return
    const done = await run(['provider', 'rm', MODELS_PROVIDER_ID])
    if (done.code !== 0) console.error(`[cookrew] cloud models: Magpie did not remove its provider: ${lastLine(done.stderr, null)}`)
  }

  const write = async (input: { origin: string; models: readonly string[]; pass: string }): Promise<WriterAnswer> => {
    const origin = gatewayOrigin(input.origin)
    if (origin === null) return { ok: false, why: WRITER_WORDS.badOrigin }
    if (input.models.length === 0 || !input.models.every((m) => MODEL_ID.test(m))) return { ok: false, why: WRITER_WORDS.badModels }
    const run = deps.run()
    if (run === null) return { ok: false, why: WRITER_WORDS.noMagpie }
    const fields = [`url=${origin}/v1`, `anthropic=${origin}/anthropic`, `models=${input.models.join(',')}`]
    const added = ours() === null
    if (added) {
      const done = await run(['provider', 'add', MODELS_PROVIDER_NAME, `id=${MODELS_PROVIDER_ID}`, ...fields, `key=${PASS_PLACEHOLDER}`])
      if (done.code !== 0) return { ok: false, why: lastLine(done.stderr, input.pass) }
    }
    const failed = async (why: string): Promise<WriterAnswer> => {
      if (added) await remove().catch(() => undefined)
      // Whatever Magpie made of an add under another name (`cookrew-2`) is not left behind either.
      if (added) await cleanStray(run)
      return { ok: false, why }
    }
    try {
      if (!writeKey(input.pass)) return await failed(WRITER_WORDS.notAdded)
    } catch (error) {
      console.error('[cookrew] cloud models: providers.json could not be written:', error instanceof Error ? error.message : 'unknown')
      return failed(WRITER_WORDS.unreadable)
    }
    const set = await run(['provider', 'set', MODELS_PROVIDER_ID, ...fields])
    if (set.code !== 0) return failed(lastLine(set.stderr, input.pass))
    return read()?.pass === input.pass ? { ok: true } : failed(WRITER_WORDS.notKept)
  }

  /** A provider Magpie added under a numbered id of ours (it does when the id is taken), named as ours: removed. */
  const cleanStray = async (run: MagpieRun): Promise<void> => {
    const stray = readProviders(deps.file())?.providers.filter((p) => typeof p.id === 'string' && new RegExp(`^${MODELS_PROVIDER_ID}-\\d+$`).test(p.id) && String(p.name ?? '').startsWith(MODELS_PROVIDER_NAME)) ?? []
    for (const one of stray) await run(['provider', 'rm', String(one.id)]).catch(() => undefined)
  }

  return { read, write, remove }
}
