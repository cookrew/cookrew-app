import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { cloudProviderWriter, PASS_PLACEHOLDER, type MagpieRun } from '../src/main/cloud/magpie-provider'
import { MODELS_PROVIDER_ID, MODELS_PROVIDER_NAME } from '../src/shared/cloud'

/**
 * THE COOKREW CLOUD PROVIDER IN THIS DEVICE'S MAGPIE (main/cloud/magpie-provider.ts).
 * A fake `magpie` CLI that edits a real providers.json the way the real one does
 * (an add with a key, a set of fields, a remove), so every argument it is given
 * is seen: the pass is never one of them.
 */

const PASS = 'eyJzY29wZSI6Im1vZGVscyJ9.c2lnbmF0dXJlLW9mLXRoZS1wYXNz'
const ORIGIN = 'https://models.cookrew.dev'

let dir = ''
afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true })
  dir = ''
})

type Entry = Record<string, unknown>

function fakeMagpie(file: string, options: { failAdd?: string; addAs?: string; dropKeyOnSet?: boolean } = {}) {
  const calls: string[][] = []
  const read = (): { providers: Entry[] } => {
    try {
      return JSON.parse(readFileSync(file, 'utf8')) as { providers: Entry[] }
    } catch {
      return { providers: [] }
    }
  }
  const save = (data: { providers: Entry[] }): void => writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`, { mode: 0o600 })
  const fields = (args: readonly string[]): Entry =>
    Object.fromEntries(args.filter((a) => a.includes('=')).map((a) => {
      const [k, ...v] = a.split('=')
      const value = v.join('=')
      return k === 'url' ? ['chat', value] : k === 'models' ? ['models', value.split(',')] : [k, value]
    }))
  const run: MagpieRun = async (args) => {
    calls.push([...args])
    const data = read()
    if (args[0] === 'provider' && args[1] === 'add') {
      if (options.failAdd) return { code: 1, stderr: `magpie: ${options.failAdd}\n` }
      const f = fields(args.slice(3))
      save({ ...data, providers: [...data.providers, { ...f, id: options.addAs ?? f.id, name: args[2] }] })
      return { code: 0, stderr: '' }
    }
    if (args[0] === 'provider' && args[1] === 'set') {
      const f = fields(args.slice(3))
      save({ ...data, providers: data.providers.map((p) => (p.id === args[2] ? { ...p, ...f, ...(options.dropKeyOnSet ? { key: PASS_PLACEHOLDER } : {}) } : p)) })
      return { code: 0, stderr: '' }
    }
    if (args[0] === 'provider' && args[1] === 'rm') {
      save({ ...data, providers: data.providers.filter((p) => p.id !== args[2]) })
      return { code: 0, stderr: '' }
    }
    return { code: 2, stderr: 'magpie: unknown\n' }
  }
  return { run, calls, read }
}

function setup(options: Parameters<typeof fakeMagpie>[1] & { initial?: Entry[]; owned?: boolean } = {}) {
  dir = mkdtempSync(path.join(tmpdir(), 'cloud-magpie-'))
  const file = path.join(dir, 'magpie', 'providers.json')
  mkdirSync(path.dirname(file), { recursive: true })
  if (options.initial) writeFileSync(file, `${JSON.stringify({ providers: options.initial, groups: [{ id: 'g' }] }, null, 2)}\n`, { mode: 0o600 })
  const magpie = fakeMagpie(file, options)
  let owned = options.owned ?? false
  const writer = cloudProviderWriter({ run: () => magpie.run, file: () => file, owned: () => owned, claim: () => void (owned = true), release: () => void (owned = false) })
  return { file, magpie, writer }
}

describe('cloudProviderWriter · write', () => {
  it('adds the provider with a placeholder, writes the pass into its entry, then sets its fields', async () => {
    const { file, magpie, writer } = setup()
    expect(await writer.write({ origin: ORIGIN, models: ['DeepSeek-V4.1-Flash-HS'], pass: PASS })).toEqual({ ok: true })
    expect(magpie.calls).toEqual([
      ['provider', 'add', MODELS_PROVIDER_NAME, `id=${MODELS_PROVIDER_ID}`, `url=${ORIGIN}/v1`, `anthropic=${ORIGIN}/anthropic`, 'models=DeepSeek-V4.1-Flash-HS', `key=${PASS_PLACEHOLDER}`],
      // After the key: no address on the command line, only the models (the endpoints were pinned with the key).
      ['provider', 'set', MODELS_PROVIDER_ID, 'models=DeepSeek-V4.1-Flash-HS']
    ])
    const entry = magpie.read().providers.find((p) => p.id === 'cookrew')
    expect(entry?.key).toBe(PASS)
    expect(writer.read()).toEqual({ origin: ORIGIN, models: ['DeepSeek-V4.1-Flash-HS'], pass: PASS })
    // Windows has no POSIX modes: the private-mode claim is POSIX's to keep (0.7.x CI).
    if (process.platform !== 'win32') expect(statSync(file).mode & 0o777).toBe(0o600)
  })

  it('never puts the pass on a command line', async () => {
    const { magpie, writer } = setup()
    await writer.write({ origin: ORIGIN, models: ['m1', 'm2'], pass: PASS })
    await writer.write({ origin: ORIGIN, models: ['m1'], pass: `${PASS}-renewed` })
    await writer.remove()
    expect(magpie.calls.flat().some((arg) => arg.includes(PASS) || arg.includes('c2lnbmF0dXJl'))).toBe(false)
  })

  it('a renewal replaces the key in place, keeping every other provider and field', async () => {
    const other = { id: 'deepseek', name: 'DeepSeek', key: 'sk-other', chat: 'https://api.deepseek.com/v1' }
    const { file, magpie, writer } = setup({ initial: [other] })
    await writer.write({ origin: ORIGIN, models: ['m1'], pass: PASS })
    await writer.write({ origin: ORIGIN, models: ['m1'], pass: 'next.pass' })
    expect(magpie.calls.filter((c) => c[1] === 'add')).toHaveLength(1)
    const saved = JSON.parse(readFileSync(file, 'utf8')) as { providers: Entry[]; groups: unknown }
    expect(saved.providers.find((p) => p.id === 'deepseek')).toEqual(other)
    expect(saved.providers.find((p) => p.id === 'cookrew')?.key).toBe('next.pass')
    expect(saved.groups).toEqual([{ id: 'g' }])
  })

  it('says why when Magpie refuses, in its last line, the pass cut out', async () => {
    const { writer } = setup({ failAdd: `bad key ${PASS}` })
    const answer = await writer.write({ origin: ORIGIN, models: ['m1'], pass: PASS })
    expect(answer.ok).toBe(false)
    expect(!answer.ok && answer.why).toBe('bad key [pass]')
  })

  it('an add that lands under another id is taken back and refused', async () => {
    const { magpie, writer } = setup({ addAs: 'cookrew-2' })
    const answer = await writer.write({ origin: ORIGIN, models: ['m1'], pass: PASS })
    expect(answer.ok).toBe(false)
    expect(magpie.read().providers.map((p) => p.id)).toEqual([])
  })

  it('a key Magpie did not keep is a failure, and the provider it added goes', async () => {
    const { magpie, writer } = setup({ dropKeyOnSet: true })
    const answer = await writer.write({ origin: ORIGIN, models: ['m1'], pass: PASS })
    expect(answer).toEqual({ ok: false, why: 'Magpie did not keep the Cookrew Cloud key.' })
    expect(magpie.read().providers.map((p) => p.id)).toEqual([])
  })

  it('no Magpie here: says so, and writes nothing', async () => {
    dir = mkdtempSync(path.join(tmpdir(), 'cloud-magpie-'))
    const writer = cloudProviderWriter({ run: () => null, file: () => path.join(dir, 'providers.json'), owned: () => false, claim: () => undefined, release: () => undefined })
    expect(await writer.write({ origin: ORIGIN, models: ['m1'], pass: PASS })).toEqual({ ok: false, why: 'Magpie is not installed on this computer.' })
  })

  it('refuses any origin but the official one, and a model id with a comma', async () => {
    const { magpie, writer } = setup()
    expect((await writer.write({ origin: 'http://models.example', models: ['m1'], pass: PASS })).ok).toBe(false)
    expect((await writer.write({ origin: ORIGIN, models: ['a,b'], pass: PASS })).ok).toBe(false)
    expect(magpie.calls).toEqual([])
  })
})

describe('cloudProviderWriter · read and remove', () => {
  it('reads nothing where there is no file or no entry, and a placeholder as no pass', async () => {
    const { writer } = setup()
    expect(writer.read()).toBeNull()
    const placeholder = setup({ owned: true, initial: [{ id: 'cookrew', name: 'Cookrew Cloud', key: PASS_PLACEHOLDER, chat: `${ORIGIN}/v1`, anthropic: `${ORIGIN}/anthropic`, models: ['m1'] }] })
    expect(placeholder.writer.read()).toEqual({ origin: ORIGIN, models: ['m1'], pass: null })
  })

  it('removes only its own provider, and only when it is there', async () => {
    const { magpie, writer } = setup({ initial: [{ id: 'deepseek', key: 'k' }] })
    await writer.remove()
    expect(magpie.calls).toEqual([])
    await writer.write({ origin: ORIGIN, models: ['m1'], pass: PASS })
    await writer.remove()
    expect(magpie.calls.at(-1)).toEqual(['provider', 'rm', 'cookrew'])
    expect(magpie.read().providers.map((p) => p.id)).toEqual(['deepseek'])
  })
})
