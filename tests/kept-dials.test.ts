// A card's model and effort are read off its session file, from the end back through wider
// windows; a start read every card's file for them in the loop's first turn (124 ms of the first
// fleet build, 2026-12-26). A file that stands as it was says what it said, so the readings are
// kept between starts (kept-dials.ts). What a start opens is counted here, by the file.
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it, vi } from 'vitest'
import { TuningCache, fleetTuning, type TuningCacheOptions, type TuningSubject } from '../src/main/agent-tuning'
import { claudeProjectDir } from '../src/main/claude-fork'
import { KEPT_DIALS_READERS, KEPT_DIALS_VERSION, keptDialsText, parseKeptDials, readKeptDials, writeKeptDials, type KeptDial } from '../src/main/kept-dials'
import type { AgentTuning } from '../src/shared/agent-tuning'

/** The files the code under test opened to read a part of, and the bytes it read of them. */
const disk = vi.hoisted(() => ({ opened: [] as string[], read: 0 }))

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>()
  return {
    ...actual,
    openSync: ((...args: unknown[]) => {
      disk.opened.push(String(args[0]))
      return (actual.openSync as (...a: unknown[]) => unknown)(...args)
    }) as typeof actual.openSync,
    readSync: ((...args: unknown[]) => {
      const read = (actual.readSync as (...a: unknown[]) => number)(...args)
      disk.read += read
      return read
    }) as typeof actual.readSync
  }
})

const CWD = '/tmp/cookrew-kept-dials-fixture'
const session = (n: number): string => `11111111-2222-4333-8444-${String(n).padStart(12, '0')}`

/** One assistant record in the shape Claude writes it. */
const reply = (model: string, effort: string): string =>
  JSON.stringify({ type: 'assistant', effort, timestamp: '2026-12-26T03:00:00.000Z', message: { type: 'message', role: 'assistant', model, content: [] } })

/** A record that states no dial, `bytes` long. */
const padding = (bytes: number): string => JSON.stringify({ type: 'user', pad: 'x'.repeat(bytes) })

interface World {
  keptFile: string
  projectsDir: string
  fileOf: (n: number) => string
  subject: (n: number) => TuningSubject
  /** A cache as a start makes one: nothing in memory, the kept readings in its file. */
  start: (extra?: TuningCacheOptions) => TuningCache
  /** Ask a cache about these cards; the session files it opened for it, and the bytes it read of them. */
  ask: (cache: TuningCache, cards: number[]) => { dials: Array<AgentTuning | null>; opened: string[]; read: number }
}

function world(cards: Record<number, string[]>): World {
  const root = mkdtempSync(path.join(tmpdir(), 'cookrew-kept-dials-'))
  const projectsDir = path.join(root, 'projects')
  const dir = claudeProjectDir(CWD, projectsDir)
  mkdirSync(dir, { recursive: true })
  const fileOf = (n: number): string => path.join(dir, `${session(n)}.jsonl`)
  for (const [n, lines] of Object.entries(cards)) writeFileSync(fileOf(Number(n)), `${lines.join('\n')}\n`)
  const keptFile = path.join(root, 'dials.json')
  const subject = (n: number): TuningSubject => ({ id: `card-${n}`, command: 'claude', cwd: CWD, sessionRef: session(n) })
  return {
    keptFile,
    projectsDir,
    fileOf,
    subject,
    start: (extra = {}) => new TuningCache({ keptFile, saveMs: 60_000, ...extra }),
    ask: (cache, asked) => {
      disk.opened = []
      disk.read = 0
      const dials = asked.map((n) => cache.of(subject(n), { projectsDir }))
      return { dials, opened: disk.opened.map((file) => path.basename(file)), read: disk.read }
    }
  }
}

const three = (): World =>
  world({
    1: [reply('claude-opus-5', 'max')],
    2: [reply('claude-sonnet-5', 'high')],
    3: [padding(200)] // states no dial: a reading too, and the widest read to learn
  })

/** A run that read the cards' dials and kept them. */
async function keptBy(w: World, cards: number[], extra?: TuningCacheOptions): Promise<Array<AgentTuning | null>> {
  const cache = w.start(extra)
  const { dials } = w.ask(cache, cards)
  await cache.save()
  return dials
}

describe('the kept file', () => {
  const dial = (n: number, tuning: AgentTuning | null): KeptDial => ({ file: `/sessions/${n}.jsonl`, size: 100 + n, mtimeMs: 1_798_000_000_000.5 + n, ino: 9_000 + n, tuning })
  const some = new Map<string, KeptDial>([
    ['a', dial(1, { model: 'claude-opus-5', effort: 'max', at: 5 })],
    ['b', dial(2, { model: 'gpt-5', effort: null, at: null })],
    ['c', dial(3, null)]
  ])

  it('says the readings back', () => {
    expect(parseKeptDials(keptDialsText(some))).toEqual(some)
  })

  it('is not read under other readers, of another version, or broken', () => {
    const text = keptDialsText(some)
    expect(parseKeptDials(text, `${KEPT_DIALS_READERS}-changed`).size).toBe(0)
    expect(parseKeptDials(keptDialsText(some, 'an-older-build')).size).toBe(0)
    expect(parseKeptDials(text.replace(`"v":${KEPT_DIALS_VERSION}`, `"v":${KEPT_DIALS_VERSION + 1}`)).size).toBe(0)
    expect(parseKeptDials(text.slice(0, text.length / 2)).size).toBe(0)
    expect(parseKeptDials('null').size).toBe(0)
    expect(parseKeptDials(JSON.stringify({ v: KEPT_DIALS_VERSION, readers: KEPT_DIALS_READERS, dials: [] })).size).toBe(0)
  })

  it('keeps nothing of an entry that is not a reading', () => {
    const good = dial(1, { model: 'm', effort: 'high', at: 1 })
    const dials = {
      good,
      'no-file': { ...good, file: '' },
      'no-inode': { file: good.file, size: 1, mtimeMs: 1, tuning: null },
      'size-in-words': { ...good, size: 'big' },
      'model-a-number': { ...good, tuning: { model: 5, effort: null, at: null } },
      'no-tuning': { file: good.file, size: 1, mtimeMs: 1, ino: 1 },
      'a-string': 'reading'
    }
    const text = JSON.stringify({ v: KEPT_DIALS_VERSION, readers: KEPT_DIALS_READERS, dials })
    expect([...parseKeptDials(text).keys()]).toEqual(['good'])
  })
})

describe('the write', () => {
  const some = new Map<string, KeptDial>([['a', { file: '/sessions/a.jsonl', size: 1, mtimeMs: 2, ino: 3, tuning: { model: 'm', effort: null, at: null } }]])

  it('makes the folder, puts the file there whole and private, and leaves nothing beside it', async () => {
    const dir = path.join(mkdtempSync(path.join(tmpdir(), 'cookrew-kept-dials-write-')), 'home')
    const file = path.join(dir, 'dials.json')
    await writeKeptDials(file, keptDialsText(new Map()))
    await writeKeptDials(file, keptDialsText(some))
    expect(readKeptDials(file)).toEqual(some)
    expect(readdirSync(dir)).toEqual(['dials.json'])
    if (process.platform !== 'win32') expect(statSync(file).mode & 0o777).toBe(0o600)
  })

  it('that cannot land says so, and leaves nothing beside the name', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'cookrew-kept-dials-write-'))
    const file = path.join(dir, 'dials.json')
    mkdirSync(file) // a folder has the name: the write cannot take it
    await expect(writeKeptDials(file, keptDialsText(some))).rejects.toBeInstanceOf(Error)
    expect(readdirSync(dir)).toEqual(['dials.json'])
    expect(readKeptDials(file).size).toBe(0)
  })
})

describe('a start', () => {
  it('with nothing kept opens every card’s session file', () => {
    const w = three()
    const { dials, opened } = w.ask(w.start(), [1, 2, 3])
    expect(dials).toEqual([
      { model: 'claude-opus-5', effort: 'max', at: Date.parse('2026-12-26T03:00:00.000Z') },
      { model: 'claude-sonnet-5', effort: 'high', at: Date.parse('2026-12-26T03:00:00.000Z') },
      null
    ])
    expect([...new Set(opened)].sort()).toEqual([1, 2, 3].map((n) => `${session(n)}.jsonl`))
  })

  it('with the dials kept opens no session file, and says the same', async () => {
    const w = three()
    const before = await keptBy(w, [1, 2, 3])
    const { dials, opened } = w.ask(w.start(), [1, 2, 3])
    expect(opened).toEqual([])
    expect(dials).toEqual(before)
    // Asked again in the same run: still none.
    const cache = w.start()
    w.ask(cache, [1, 2, 3])
    expect(w.ask(cache, [1, 2, 3]).opened).toEqual([])
  })

  it('reads a session file that grew from where it was, and no other', async () => {
    const w = three()
    await keptBy(w, [1, 2, 3])
    appendFileSync(w.fileOf(2), `${reply('claude-haiku-5', 'low')}\n`)
    const { dials, opened } = w.ask(w.start(), [1, 2, 3])
    expect(opened).toEqual([`${session(2)}.jsonl`])
    expect(dials[1]).toMatchObject({ model: 'claude-haiku-5', effort: 'low' })
    expect(dials[0]).toMatchObject({ model: 'claude-opus-5' })
  })

  it('keeps the reading of a file that grew by records stating no dial', async () => {
    const w = three()
    await keptBy(w, [1])
    appendFileSync(w.fileOf(1), `${padding(500)}\n`)
    expect(w.ask(w.start(), [1]).dials[0]).toMatchObject({ model: 'claude-opus-5', effort: 'max' })
  })

  it('reads of a file that grew what it gained, not its length again', async () => {
    // Stated once, 200 KB back: a cold read looks through every window for it.
    const w = world({ 1: [reply('claude-opus-5', 'max'), padding(200_000)] })
    const cold = w.ask(w.start(), [1])
    expect(cold.dials[0]).toMatchObject({ model: 'claude-opus-5', effort: 'max' })
    expect(cold.read).toBeGreaterThan(200_000)
    await keptBy(w, [1])
    appendFileSync(w.fileOf(1), `${padding(100)}\n`)
    const warm = w.ask(w.start(), [1])
    expect(warm.dials[0]).toMatchObject({ model: 'claude-opus-5', effort: 'max' })
    expect(warm.read).toBeLessThan(70_000)
  })

  it('reads again a file as long as it was, written at another time', async () => {
    const w = world({ 1: [reply('claude-opus-5', 'max')] })
    await keptBy(w, [1])
    const before = statSync(w.fileOf(1))
    // Written over in place: the same file, the same length, other words.
    writeFileSync(w.fileOf(1), `${reply('claude-opus-6', 'low')}\n`)
    utimesSync(w.fileOf(1), before.atime, new Date(before.mtimeMs + 5_000))
    const after = statSync(w.fileOf(1))
    expect([after.ino, after.size]).toEqual([before.ino, before.size])
    const { dials, opened } = w.ask(w.start(), [1])
    expect(opened).toEqual([`${session(1)}.jsonl`])
    expect(dials[0]).toMatchObject({ model: 'claude-opus-6', effort: 'low' })
  })

  it('reads cold another file that took the name', async () => {
    // The stating record first, then more than a warm read looks back over: only a cold read reaches it.
    const w = world({ 1: [reply('claude-opus-5', 'max'), padding(70_000)] })
    await keptBy(w, [1])
    const next = `${w.fileOf(1)}.next`
    writeFileSync(next, `${[reply('claude-sonnet-5', 'high'), padding(100_000)].join('\n')}\n`)
    renameSync(next, w.fileOf(1))
    expect(w.ask(w.start(), [1]).dials[0]).toMatchObject({ model: 'claude-sonnet-5', effort: 'high' })
  })

  it('reads every file again when the dials were kept under other readers', async () => {
    const w = three()
    await keptBy(w, [1, 2, 3], { readers: 'an-older-build' })
    const { opened } = w.ask(w.start(), [1, 2, 3])
    expect([...new Set(opened)].sort()).toEqual([1, 2, 3].map((n) => `${session(n)}.jsonl`))
  })

  it('keeps on what the last run kept of a card nobody asked about yet', async () => {
    const w = three()
    await keptBy(w, [1, 2, 3])
    const cache = w.start()
    appendFileSync(w.fileOf(1), `${reply('claude-haiku-5', 'low')}\n`)
    w.ask(cache, [1]) // one card changed: the file is written with the other two as they were
    await cache.save()
    expect([...parseKeptDials(readFileSync(w.keptFile, 'utf8')).keys()].sort()).toEqual(['card-1', 'card-2', 'card-3'])
    const { dials, opened } = w.ask(w.start(), [1, 2, 3])
    expect(opened).toEqual([])
    expect(dials[0]).toMatchObject({ model: 'claude-haiku-5' })
  })

  it('does not keep a card that was forgotten', async () => {
    const w = three()
    await keptBy(w, [1, 2, 3])
    const cache = w.start()
    w.ask(cache, [1])
    cache.forget('card-1') // asked about this run
    cache.forget('card-2') // not yet
    await cache.save()
    expect([...parseKeptDials(readFileSync(w.keptFile, 'utf8')).keys()]).toEqual(['card-3'])
  })

  it('does not keep on the reading of a card that is no more', async () => {
    const w = three()
    await keptBy(w, [1, 2, 3])
    const kept = (): string[] => [...parseKeptDials(readFileSync(w.keptFile, 'utf8')).keys()].sort()
    expect(kept()).toEqual(['card-1', 'card-2', 'card-3'])
    disk.opened = []
    // Every card there is, asked about at once: the second has none any more.
    const rows = fleetTuning([1, 2, 3].map(w.subject), w.start({ saveMs: 5 }), (id) => id !== 'card-2', { projectsDir: w.projectsDir })
    expect(Object.keys(rows)).toEqual(['card-1'])
    expect(disk.opened).toEqual([])
    await vi.waitFor(() => expect(kept()).toEqual(['card-1', 'card-3']), { timeout: 5_000 })
  })

  it('keeps the dials by itself a moment after one was read', async () => {
    const w = three()
    w.ask(w.start({ saveMs: 5 }), [1, 2, 3])
    await vi.waitFor(() => expect(existsSync(w.keptFile)).toBe(true), { timeout: 5_000 })
    expect(parseKeptDials(readFileSync(w.keptFile, 'utf8')).size).toBe(3)
    expect(w.ask(w.start(), [1, 2, 3]).opened).toEqual([])
  })

  it('keeps a reading that changed a moment after, and a file that only grew later', async () => {
    const w = three()
    await keptBy(w, [1, 2, 3])
    const keptOf = (card: string): KeptDial | undefined => parseKeptDials(readFileSync(w.keptFile, 'utf8')).get(card)
    const rested = keptOf('card-1')
    const cache = w.start({ saveMs: 5, grownSaveMs: 3_600_000 })
    // The file grew and says the same: its stat is another, and waits.
    appendFileSync(w.fileOf(1), `${padding(100)}\n`)
    expect(w.ask(cache, [1]).dials[0]).toMatchObject({ model: 'claude-opus-5' })
    await new Promise((resolve) => setTimeout(resolve, 60))
    expect(keptOf('card-1')).toEqual(rested)
    // It says another model: kept a moment after, and the stat that waited with it.
    appendFileSync(w.fileOf(1), `${reply('claude-haiku-5', 'low')}\n`)
    expect(w.ask(cache, [1]).dials[0]).toMatchObject({ model: 'claude-haiku-5' })
    await vi.waitFor(() => expect(keptOf('card-1')?.tuning).toMatchObject({ model: 'claude-haiku-5' }), { timeout: 5_000 })
    expect(keptOf('card-1')?.size).toBe(statSync(w.fileOf(1)).size)
  })

  it('keeps nothing where no file is named', async () => {
    const w = three()
    const cache = new TuningCache()
    w.ask(cache, [1, 2, 3])
    await cache.save()
    expect(existsSync(w.keptFile)).toBe(false)
  })
})

describe('the daemon', () => {
  it('keeps the dials in its home', () => {
    const index = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'main', 'index.ts'), 'utf8')
    expect(index).toContain('new TuningCache({ keptFile: path.join(cookrewHome(), KEPT_DIALS_FILE) })')
  })
})
