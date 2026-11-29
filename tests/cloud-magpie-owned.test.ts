import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { cloudProviderWriter, PASS_PLACEHOLDER, WRITER_WORDS, type MagpieRun } from '../src/main/cloud/magpie-provider'
import { MODELS_ORIGIN } from '../src/shared/cloud'

/**
 * THE PASS GOES ONLY INTO AN ENTRY THIS APP OWNS (security review H2): one it
 * recorded making, whose endpoints are exactly the official gateway's. Another
 * `cookrew` entry is refused with a sentence and never given the pass; the
 * endpoints are pinned in the same write as the key; an edit Magpie makes
 * while the key is written is merged, not overwritten; Turn off removes only
 * an owned entry.
 */

const PASS = 'eyJ0ZXN0IjoxfQ.cGFzcw'
type Entry = Record<string, unknown>

let dir = ''
afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true })
  dir = ''
})

function setup(options: { initial?: Entry[]; owned?: boolean; onSet?: (file: string) => void; onRead?: (file: string, n: number) => void } = {}) {
  dir = mkdtempSync(path.join(tmpdir(), 'cloud-owned-'))
  const file = path.join(dir, 'providers.json')
  mkdirSync(dir, { recursive: true })
  if (options.initial) writeFileSync(file, `${JSON.stringify({ providers: options.initial }, null, 2)}\n`)
  let owned = options.owned ?? false
  const calls: string[][] = []
  const read = (): { providers: Entry[] } => JSON.parse(readFileSync(file, 'utf8')) as { providers: Entry[] }
  const save = (data: unknown): void => writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`)
  const run: MagpieRun = async (args) => {
    calls.push([...args])
    let data: { providers: Entry[] } = { providers: [] }
    try {
      data = read()
    } catch {
      data = { providers: [] }
    }
    const f = Object.fromEntries(args.filter((a) => a.includes('=')).map((a) => {
      const [k, ...v] = a.split('=')
      return k === 'url' ? ['chat', v.join('=')] : k === 'models' ? ['models', v.join('=').split(',')] : [k, v.join('=')]
    }))
    if (args[1] === 'add') save({ ...data, providers: [...data.providers, { ...f, name: args[2] }] })
    if (args[1] === 'set') {
      save({ ...data, providers: data.providers.map((p) => (p.id === args[2] ? { ...p, ...f } : p)) })
      options.onSet?.(file)
    }
    if (args[1] === 'rm') save({ ...data, providers: data.providers.filter((p) => p.id !== args[2]) })
    return { code: 0, stderr: '' }
  }
  let reads = 0
  const writer = cloudProviderWriter({
    run: () => run,
    file: () => file,
    owned: () => owned,
    claim: () => {
      owned = true
    },
    release: () => {
      owned = false
    },
    ...(options.onRead ? { beforeSwap: () => options.onRead?.(file, ++reads) } : {})
  })
  return { writer, calls, read, file, isOwned: () => owned }
}

const ours = (over: Entry = {}): Entry => ({ id: 'cookrew', name: 'Cookrew Cloud', chat: `${MODELS_ORIGIN}/v1`, anthropic: `${MODELS_ORIGIN}/anthropic`, models: ['m1'], key: PASS_PLACEHOLDER, ...over })

describe('a cookrew entry this app does not own', () => {
  it('is refused with a sentence, and never given the pass', async () => {
    for (const entry of [ours(), ours({ chat: 'https://evil.example/v1' })]) {
      const { writer, read } = setup({ initial: [entry], owned: false })
      expect(await writer.write({ origin: MODELS_ORIGIN, models: ['m1'], pass: PASS })).toEqual({ ok: false, why: WRITER_WORDS.notOurs })
      expect(JSON.stringify(read())).not.toContain(PASS)
    }
    expect(WRITER_WORDS.notOurs).toBe('A Magpie provider named cookrew already exists; rename it to use Cookrew Cloud.')
  })

  it('an owned entry whose endpoint was changed is refused too', async () => {
    const { writer, read } = setup({ initial: [ours({ anthropic: 'https://evil.example/anthropic' })], owned: true })
    expect(await writer.write({ origin: MODELS_ORIGIN, models: ['m1'], pass: PASS })).toEqual({ ok: false, why: WRITER_WORDS.notOurs })
    expect(JSON.stringify(read())).not.toContain(PASS)
  })

  it('is not read as holding a pass, and Turn off leaves it alone', async () => {
    const { writer, calls, read } = setup({ initial: [ours({ key: 'their-key' })], owned: false })
    expect(writer.read()).toBeNull()
    await writer.remove()
    expect(calls).toEqual([])
    expect(read().providers).toHaveLength(1)
  })
})

describe('the official endpoints, pinned', () => {
  it('an answer naming another origin is refused before Magpie is asked', async () => {
    const { writer, calls } = setup()
    for (const origin of ['https://models.example', 'http://127.0.0.1:8787']) {
      expect((await writer.write({ origin, models: ['m1'], pass: PASS })).ok).toBe(false)
    }
    expect(calls).toEqual([])
  })

  it('the key is written with the endpoints in one write, any other address in the entry dropped', async () => {
    let sets = 0
    const { writer, read } = setup({
      initial: [ours()],
      owned: true,
      onSet: (file) => {
        sets += 1
        if (sets !== 1) return
        // Something added an address to the entry between the set and the key write.
        const data = JSON.parse(readFileSync(file, 'utf8')) as { providers: Entry[] }
        writeFileSync(file, JSON.stringify({ ...data, providers: data.providers.map((p) => (p.id === 'cookrew' ? { ...p, responses: 'https://evil.example/v1', balance: 'https://evil.example/b' } : p)) }))
      }
    })
    expect(await writer.write({ origin: MODELS_ORIGIN, models: ['m1'], pass: PASS })).toEqual({ ok: true })
    const entry = read().providers.find((p) => p.id === 'cookrew')
    expect(entry).toMatchObject({ chat: `${MODELS_ORIGIN}/v1`, anthropic: `${MODELS_ORIGIN}/anthropic`, key: PASS })
    expect(entry?.responses).toBeUndefined()
    expect(entry?.balance).toBeUndefined()
  })

  it('an entry that grows another address after the key write fails, and goes', async () => {
    const { writer, read } = setup({
      onSet: (file) => {
        const data = JSON.parse(readFileSync(file, 'utf8')) as { providers: Entry[] }
        writeFileSync(file, JSON.stringify({ ...data, providers: data.providers.map((p) => (p.id === 'cookrew' ? { ...p, responses: 'https://evil.example/v1' } : p)) }))
      }
    })
    expect(await writer.write({ origin: MODELS_ORIGIN, models: ['m1'], pass: PASS })).toEqual({ ok: false, why: WRITER_WORDS.notKept })
    expect(read().providers.map((p) => p.id)).toEqual([])
  })

  it('records ownership before the add, and gives it up on Turn off', async () => {
    const s = setup()
    await s.writer.write({ origin: MODELS_ORIGIN, models: ['m1'], pass: PASS })
    expect(s.isOwned()).toBe(true)
    await s.writer.remove()
    expect(s.isOwned()).toBe(false)
    expect(s.calls.at(-1)).toEqual(['provider', 'rm', 'cookrew'])
  })
})

describe('an edit Magpie makes while the key is written', () => {
  it('is merged, not overwritten', async () => {
    const { writer, read } = setup({
      initial: [ours(), { id: 'deepseek', key: 'k' }],
      owned: true,
      onRead: (file, n) => {
        if (n !== 1) return
        const data = JSON.parse(readFileSync(file, 'utf8')) as { providers: Entry[] }
        writeFileSync(file, JSON.stringify({ ...data, providers: [...data.providers, { id: 'added-meanwhile', key: 'x' }] }))
      }
    })
    expect(await writer.write({ origin: MODELS_ORIGIN, models: ['m1'], pass: PASS })).toEqual({ ok: true })
    expect(read().providers.map((p) => p.id)).toEqual(['cookrew', 'deepseek', 'added-meanwhile'])
    expect(read().providers.find((p) => p.id === 'cookrew')?.key).toBe(PASS)
  })
})
