// Perf 2026-12-25: what was read of session files (each file's last
// continuation marker, its prompt keys) was remembered in memory only, so the
// first idle-sleep sweep of every run read 1.3 GB again on the main thread.
// It is now kept in a file. These cases are what a kept entry must get right:
// it is taken back for the very file it was read from, and for nothing else.
import {
  appendFileSync,
  closeSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  truncateSync,
  writeFileSync,
  writeSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { claudeProjectSlug } from '../src/shared/claude-fork'
import { filePromptKeys, followContinuedIn, keepSessionScans, resetPromptKeyScans } from '../src/main/claude-fork'
import { markBefore } from '../src/main/file-mark'
import { keptScansOf, keptScansText, type KeptScans } from '../src/main/session-scans'

const CWD = '/work/repo'
const A = '413c8c39-60cf-4d5a-8fb2-961f1445bfee'
const B = '176cfe9f-a225-40c9-b6c1-fa7c6d27af16'
const C = '9703d0f7-1057-43aa-80d9-c467077ed119'

const root = mkdtempSync(path.join(tmpdir(), 'cookrew-session-scans-'))
afterAll(() => rmSync(root, { recursive: true, force: true }))

const prompt = (text: string): string =>
  JSON.stringify({ type: 'user', uuid: `u-${text}`, message: { role: 'user', content: text }, timestamp: '2026-12-25T03:00:00.000Z' })
const marker = (to: string): string => JSON.stringify({ type: 'continued-in', continuedInSessionId: to })
/** A line as long as a marker's, so that one can be written over the other in place. */
const FILLER = JSON.stringify({ type: 'assistant', pad: 'x'.repeat(marker(B).length - 29) })
const never = (): (() => void) => () => undefined

let n = 0
function project(): { projectsDir: string; file: (sid: string) => string; store: string } {
  const projectsDir = path.join(root, `p${++n}`)
  const dir = path.join(projectsDir, claudeProjectSlug(CWD))
  mkdirSync(dir, { recursive: true })
  return { projectsDir, file: (sid) => path.join(dir, `${sid}.jsonl`), store: path.join(projectsDir, 'state', 'session-scans.json') }
}

/** Write `text` over the bytes at `at`: the same file, the same size. */
function writeOver(file: string, at: number, text: string): void {
  const fd = openSync(file, 'r+')
  try {
    writeSync(fd, Buffer.from(text, 'utf8'), 0, Buffer.byteLength(text), at)
  } finally {
    closeSync(fd)
  }
}

/** The daemon starts again: nothing in memory, and what the last run kept is read. */
function restart(store: string, options: Parameters<typeof keepSessionScans>[1] = {}): { save: () => Promise<void> } {
  resetPromptKeyScans()
  return keepSessionScans(store, { schedule: never, ...options })
}

/** More lines than a mark is taken from: what is written over before them is not what an entry is checked by. */
const PAST_THE_MARK = `${FILLER}\n`.repeat(60)

/** A session file: one prompt, a filler line a marker can later be written over, 100 KB of lines, a last prompt. */
function sessionFile(file: string): { planted: number } {
  const head = `${prompt('first')}\n`
  writeFileSync(file, `${head}${FILLER}\n${`${FILLER}\n`.repeat(1200)}${prompt('last')}\n`)
  return { planted: Buffer.byteLength(head) }
}

beforeEach(() => resetPromptKeyScans())

describe('the kept file', () => {
  const scans = (): KeptScans => ({
    continued: new Map([
      ['/p/a.jsonl', { ino: 7, size: 900, found: B, mark: 'ab'.repeat(16) }],
      ['/p/b.jsonl', { ino: 8, size: 0, found: null, mark: null }]
    ]),
    prompts: new Map([['/p/c.jsonl', { ino: 9, offset: 40, keys: new Set(['fix the login', '你好']), mark: 'cd'.repeat(16) }]])
  })

  it('reads back what was written, each entry to be checked before it is believed', () => {
    const back = keptScansOf(keptScansText(scans()))
    expect([...back.continued]).toEqual([
      ['/p/a.jsonl', { ino: 7, size: 900, found: B, mark: 'ab'.repeat(16), unchecked: true }],
      ['/p/b.jsonl', { ino: 8, size: 0, found: null, mark: null, unchecked: true }]
    ])
    expect([...back.prompts]).toEqual([
      ['/p/c.jsonl', { ino: 9, offset: 40, keys: new Set(['fix the login', '你好']), mark: 'cd'.repeat(16), unchecked: true }]
    ])
  })

  it('leaves out an entry that is not what was written, and keeps the rest', () => {
    const good = { ino: 7, size: 900, found: B, mark: 'ab'.repeat(16) }
    const keys = { ino: 9, offset: 40, mark: null, keys: ['a'] }
    const text = JSON.stringify({
      version: 1,
      continued: [
        ['/ok', good],
        // The name of a session goes into a path and a command: nothing else is taken for one.
        ['/found-path', { ...good, found: '../../etc/passwd' }],
        ['/found-flag', { ...good, found: '--dangerous' }],
        ['/found-number', { ...good, found: 7 }],
        ['/size', { ...good, size: -1 }],
        ['/size-part', { ...good, size: 1.5 }],
        ['/ino', { ...good, ino: 'seven' }],
        ['/mark-short', { ...good, mark: 'ab'.repeat(15) }],
        ['/mark-upper', { ...good, mark: 'AB'.repeat(16) }],
        ['/mark-long', { ...good, mark: 'ab'.repeat(17) }],
        ['/mark-other', { ...good, mark: 'zz'.repeat(16) }],
        ['/mark-empty', { ...good, mark: '' }],
        ['/mark-missing', { ino: 7, size: 900, found: B }],
        [7, good],
        ['/three', good, good],
        'not a pair',
        ['/null', null],
        // A file system's large inode number is taken as it is.
        ['/large-ino', { ...good, ino: 2 ** 60 }]
      ],
      prompts: [
        ['/ok', keys],
        ['/keys-number', { ...keys, keys: ['a', 7] }],
        ['/keys-long', { ...keys, keys: ['k'.repeat(257)] }],
        ['/keys-none', { ino: 9, offset: 40, mark: null }],
        ['/offset', { ...keys, offset: -4 }],
        ['/mark-number', { ...keys, mark: 7 }],
        ['/mark-short', { ...keys, mark: 'ab'.repeat(15) }],
        ['/mark-missing', { ino: 9, offset: 40, keys: ['a'] }]
      ]
    })
    const back = keptScansOf(text)
    expect([...back.continued.keys()]).toEqual(['/ok', '/large-ino'])
    expect([...back.prompts.keys()]).toEqual(['/ok'])
  })

  it('a file of another version, or no file of this kind, is nothing', () => {
    const empty = { continued: new Map(), prompts: new Map() }
    expect(keptScansOf(keptScansText(scans()).replace('"version":1', '"version":2'))).toEqual(empty)
    expect(keptScansOf('{"version":1')).toEqual(empty)
    expect(keptScansOf('[]')).toEqual(empty)
    expect(keptScansOf('null')).toEqual(empty)
    expect(keptScansOf('')).toEqual(empty)
    expect(keptScansOf(JSON.stringify({ version: 1, continued: 'x', prompts: 7 }))).toEqual(empty)
  })

  it('takes back no more entries than are ever held, the newest of them', () => {
    const entry = { ino: 1, size: 1, found: null, mark: 'ab'.repeat(16) }
    const text = JSON.stringify({ version: 1, continued: Array.from({ length: 5000 }, (_, i) => [`/f${i}`, entry]), prompts: [] })
    const names = [...keptScansOf(text).continued.keys()]
    expect(names.length).toBe(4096)
    expect(names[0]).toBe('/f904')
    expect(names[4095]).toBe('/f4999')
  })
})

describe('a continuation marker kept across a restart', () => {
  it('is taken back for the same file: the file is not searched again', async () => {
    const { projectsDir, file, store } = project()
    const { planted } = sessionFile(file(A))
    writeFileSync(file(B), `${prompt('b')}\n`)
    const kept = restart(store)
    expect(followContinuedIn(CWD, A, projectsDir)).toBe(A)
    await kept.save()
    // A marker written over a line far from the end: only a search of the whole file finds it.
    writeOver(file(A), planted, marker(B))
    restart(store)
    expect(followContinuedIn(CWD, A, projectsDir)).toBe(A)
    // Asked without what was kept, the same file is searched, and the marker is there.
    resetPromptKeyScans()
    expect(followContinuedIn(CWD, A, projectsDir)).toBe(B)
  })

  it('keeps the marker it found, and what the file gained since is searched', async () => {
    const { projectsDir, file, store } = project()
    sessionFile(file(A))
    // Lines after the marker: what the entry is checked by does not reach back to it.
    appendFileSync(file(A), `${marker(B)}\n${PAST_THE_MARK}${prompt('after the marker')}\n`)
    writeFileSync(file(B), `${prompt('b')}\n`)
    writeFileSync(file(C), `${prompt('c')}\n`)
    const kept = restart(store)
    expect(followContinuedIn(CWD, A, projectsDir)).toBe(B)
    await kept.save()
    // The marker goes from the file; the kept answer stands while the file only grows.
    const text = readFileSync(file(A), 'utf8')
    writeOver(file(A), text.indexOf(marker(B)), FILLER)
    appendFileSync(file(A), `${`${FILLER}\n`.repeat(1200)}${prompt('resumed after')}\n`)
    restart(store)
    expect(followContinuedIn(CWD, A, projectsDir)).toBe(B)
    appendFileSync(file(A), `${marker(C)}\n`)
    expect(followContinuedIn(CWD, A, projectsDir)).toBe(C)
  })

  const plantedAfterSave = async (change: (file: string) => void): Promise<string> => {
    const { projectsDir, file, store } = project()
    const { planted } = sessionFile(file(A))
    writeFileSync(file(B), `${prompt('b')}\n`)
    const kept = restart(store)
    expect(followContinuedIn(CWD, A, projectsDir)).toBe(A)
    await kept.save()
    writeOver(file(A), planted, marker(B))
    change(file(A))
    restart(store)
    return followContinuedIn(CWD, A, projectsDir)
  }

  it('is not taken back once what the file holds before its end is something else', async () => {
    // One byte of the last line, in place: the same file, the same size.
    expect(await plantedAfterSave((file) => writeOver(file, statSync(file).size - 12, 'Z'))).toBe(B)
    // The last byte the mark is taken from, and the first.
    expect(await plantedAfterSave((file) => writeOver(file, statSync(file).size - 1, ' '))).toBe(B)
    expect(await plantedAfterSave((file) => writeOver(file, statSync(file).size - 4096, 'Z'))).toBe(B)
    // One byte before that is not what an entry is checked by.
    expect(await plantedAfterSave((file) => writeOver(file, statSync(file).size - 4097, 'Z'))).toBe(A)
  })

  it('is not taken back for a shorter file', async () => {
    expect(await plantedAfterSave((file) => truncateSync(file, statSync(file).size - 40))).toBe(B)
  })

  it('is not taken back for another file under the same name', async () => {
    const replaced = await plantedAfterSave((file) => {
      copyFileSync(file, `${file}.copy`)
      renameSync(`${file}.copy`, file)
    })
    expect(replaced).toBe(B)
  })

  it('what this run already read stands over what the last run left', async () => {
    const { projectsDir, file, store } = project()
    sessionFile(file(A))
    writeFileSync(file(B), `${prompt('b')}\n`)
    writeFileSync(file(C), `${prompt('c')}\n`)
    // The last run saw a marker to B; the file has since been given another, to C, where no check of an entry looks.
    appendFileSync(file(A), `${marker(B)}\n${prompt('after')}\n${PAST_THE_MARK}${prompt('tail')}\n`)
    const kept = restart(store)
    expect(followContinuedIn(CWD, A, projectsDir)).toBe(B)
    filePromptKeys(file(A))
    await kept.save()
    const text = readFileSync(file(A), 'utf8')
    writeOver(file(A), text.indexOf(marker(B)), marker(C))
    writeOver(file(A), text.indexOf(prompt('after')), prompt('later'))
    // Asked before the run is told where the kept file is: read from the file itself.
    resetPromptKeyScans()
    expect(followContinuedIn(CWD, A, projectsDir)).toBe(C)
    expect(filePromptKeys(file(A)).has('later')).toBe(true)
    keepSessionScans(store, { schedule: never })
    expect(followContinuedIn(CWD, A, projectsDir)).toBe(C)
    expect(filePromptKeys(file(A)).has('later')).toBe(true)
    expect(filePromptKeys(file(A)).has('after')).toBe(false)
  })

  it('a kept file that names anything but a session is not followed', () => {
    const { projectsDir, file, store } = project()
    writeFileSync(file(A), `${prompt('a')}\n`)
    const st = statSync(file(A))
    const fd = openSync(file(A), 'r')
    const mark = markBefore(fd, st.size)
    closeSync(fd)
    mkdirSync(path.dirname(store), { recursive: true })
    for (const found of ['../../outside', B.replace('1', 'g'), `${B}/..`]) {
      writeFileSync(store, JSON.stringify({ version: 1, continued: [[file(A), { ino: st.ino, size: st.size, found, mark }]], prompts: [] }))
      restart(store)
      expect(followContinuedIn(CWD, A, projectsDir)).toBe(A)
    }
    // The same entry with a session's name is what the last run would have left: it is believed.
    writeFileSync(file(B), `${prompt('b')}\n`)
    writeFileSync(store, JSON.stringify({ version: 1, continued: [[file(A), { ino: st.ino, size: st.size, found: B, mark }]], prompts: [] }))
    restart(store)
    expect(followContinuedIn(CWD, A, projectsDir)).toBe(B)
  })
})

describe('prompt keys kept across a restart', () => {
  const keysFile = (file: string): { at: number } => {
    const head = `${prompt('first')}\n`
    writeFileSync(file, `${head}${prompt('to be changed')}\n${`${FILLER}\n`.repeat(50)}${prompt('last')}\n`)
    return { at: Buffer.byteLength(head) }
  }
  const sorted = (keys: ReadonlySet<string>): string[] => [...keys].sort()

  it('are taken back for the same file: the file is not read again', async () => {
    const { file, store } = project()
    const { at } = keysFile(file(A))
    const kept = restart(store)
    expect(sorted(filePromptKeys(file(A)))).toEqual(['first', 'last', 'to be changed'])
    await kept.save()
    // A prompt written over another in place: only a read of the whole file sees it.
    writeOver(file(A), at, prompt('now different'))
    restart(store)
    expect(sorted(filePromptKeys(file(A)))).toEqual(['first', 'last', 'to be changed'])
    resetPromptKeyScans()
    expect(sorted(filePromptKeys(file(A)))).toEqual(['first', 'last', 'now different'])
  })

  it('what the file gained since is read, and only that', async () => {
    const { file, store } = project()
    const { at } = keysFile(file(A))
    const kept = restart(store)
    filePromptKeys(file(A))
    await kept.save()
    writeOver(file(A), at, prompt('now different'))
    appendFileSync(file(A), `${prompt('Appended   Since')}\nhalf a line`)
    const again = restart(store)
    expect(sorted(filePromptKeys(file(A)))).toEqual(['appended since', 'first', 'last', 'to be changed'])
    // What is kept now covers the appended line too.
    await again.save()
    const entry = keptScansOf(readFileSync(store, 'utf8')).prompts.get(file(A))
    expect(entry?.offset).toBe(statSync(file(A)).size - 'half a line'.length)
    expect(sorted(entry?.keys ?? new Set())).toEqual(['appended since', 'first', 'last', 'to be changed'])
    // And it is taken back by the run after: the prompt changed in place is still not read.
    restart(store)
    expect(sorted(filePromptKeys(file(A)))).toEqual(['appended since', 'first', 'last', 'to be changed'])
  })

  const changedAfterSave = async (change: (file: string) => void): Promise<string[]> => {
    const { file, store } = project()
    const { at } = keysFile(file(A))
    const kept = restart(store)
    filePromptKeys(file(A))
    await kept.save()
    writeOver(file(A), at, prompt('now different'))
    change(file(A))
    restart(store)
    return sorted(filePromptKeys(file(A)))
  }

  it('are not taken back once the bytes before their end are others, for a shorter file, or for another file', async () => {
    const read = ['first', 'last', 'now different']
    // One digit of the last line's time, in place: still a prompt, and other bytes before the end.
    expect(await changedAfterSave((file) => writeOver(file, statSync(file).size - 5, '7'))).toEqual(read)
    expect(await changedAfterSave((file) => truncateSync(file, statSync(file).size - 1))).toEqual(read)
    const replaced = await changedAfterSave((file) => {
      copyFileSync(file, `${file}.copy`)
      renameSync(`${file}.copy`, file)
    })
    expect(replaced).toEqual(read)
    // Nothing changed where the entry is checked: it is taken back.
    expect(await changedAfterSave(() => undefined)).toEqual(['first', 'last', 'to be changed'])
  })
})

describe('when the file is written', () => {
  it('once after a change, however many there were, and not for an ask that changed nothing', async () => {
    const { projectsDir, file, store } = project()
    writeFileSync(file(A), `${prompt('a')}\n`)
    writeFileSync(file(B), `${prompt('b')}\n`)
    const due: Array<() => void> = []
    resetPromptKeyScans()
    keepSessionScans(store, { schedule: (fn) => (due.push(fn), () => undefined) })
    followContinuedIn(CWD, A, projectsDir)
    followContinuedIn(CWD, B, projectsDir)
    filePromptKeys(file(A))
    expect(due.length).toBe(1)
    expect(existsSync(store)).toBe(false)
    // The time is up: the write is the scheduled one's own.
    due[0]()
    for (let waited = 0; !existsSync(store) && waited < 5000; waited += 10) await new Promise((resolve) => setTimeout(resolve, 10))
    const first = keptScansOf(readFileSync(store, 'utf8'))
    expect([...first.continued.keys()].sort()).toEqual([file(A), file(B)].sort())
    expect([...first.prompts.keys()]).toEqual([file(A)])
    // Windows keeps no such mode; its files answer to the account's own access list.
    if (process.platform !== 'win32') expect(statSync(store).mode & 0o777).toBe(0o600)

    // The same asks of unchanged files: what is kept already says it.
    const later: Array<() => void> = []
    resetPromptKeyScans()
    keepSessionScans(store, { schedule: (fn) => (later.push(fn), () => undefined) })
    followContinuedIn(CWD, A, projectsDir)
    followContinuedIn(CWD, A, projectsDir)
    filePromptKeys(file(A))
    expect(later.length).toBe(0)
    appendFileSync(file(A), `${prompt('more')}\n`)
    followContinuedIn(CWD, A, projectsDir)
    expect(later.length).toBe(1)
  })

  it('never, for a run that was not told where to keep it', async () => {
    const { projectsDir, file, store } = project()
    writeFileSync(file(A), `${prompt('a')}\n`)
    const due: Array<() => void> = []
    let cancelled = 0
    const kept = keepSessionScans(store, { schedule: (fn) => (due.push(fn), () => void (cancelled += 1)) })
    // A change waits to be written.
    followContinuedIn(CWD, A, projectsDir)
    expect(due.length).toBe(1)
    // The seam every test of the lookups uses: it also ends the keeping, the waiting change included.
    resetPromptKeyScans()
    expect(cancelled).toBe(1)
    followContinuedIn(CWD, A, projectsDir)
    filePromptKeys(file(A))
    expect(due.length).toBe(1)
    // Even were the time up after all, nothing is written.
    due[0]()
    await kept.save()
    await new Promise((resolve) => setTimeout(resolve, 60))
    expect(existsSync(store)).toBe(false)
  })

  it('what the last run left and nobody asks for is let go after ten minutes', async () => {
    const { projectsDir, file, store } = project()
    writeFileSync(file(A), `${prompt('a')}\n`)
    writeFileSync(file(B), `${prompt('b')}\n`)
    writeFileSync(file(C), `${prompt('c')}\n`)
    const kept = restart(store)
    for (const id of [A, B, C]) followContinuedIn(CWD, id, projectsDir)
    filePromptKeys(file(B))
    filePromptKeys(file(C))
    await kept.save()

    let now = 1_000_000
    const second = restart(store, { now: () => now })
    // A is asked and has grown; C is asked and is as it was; B nobody asks for.
    appendFileSync(file(A), `${prompt('more')}\n`)
    followContinuedIn(CWD, A, projectsDir)
    followContinuedIn(CWD, C, projectsDir)
    filePromptKeys(file(C))
    now += 10 * 60_000
    await second.save()
    const early = keptScansOf(readFileSync(store, 'utf8'))
    expect([...early.continued.keys()].sort()).toEqual([file(A), file(B), file(C)].sort())
    expect([...early.prompts.keys()].sort()).toEqual([file(B), file(C)].sort())

    now += 1
    appendFileSync(file(A), `${prompt('and more')}\n`)
    followContinuedIn(CWD, A, projectsDir)
    await second.save()
    const late = keptScansOf(readFileSync(store, 'utf8'))
    expect([...late.continued.keys()].sort()).toEqual([file(A), file(C)].sort())
    expect([...late.prompts.keys()]).toEqual([file(C)])
  })

  it('a write that fails is said, and the answers go on', async () => {
    const { projectsDir, file } = project()
    writeFileSync(file(A), `${prompt('a')}\n`)
    // A folder cannot be made under a file: the write cannot succeed.
    const blocker = path.join(projectsDir, 'blocker')
    writeFileSync(blocker, 'x')
    const said: unknown[][] = []
    const error = console.error
    console.error = (...args: unknown[]) => void said.push(args)
    try {
      const kept = restart(path.join(blocker, 'state', 'session-scans.json'))
      expect(followContinuedIn(CWD, A, projectsDir)).toBe(A)
      await kept.save()
    } finally {
      console.error = error
    }
    expect(said.length).toBe(1)
    expect(String(said[0][0])).toContain('Session scans could not be kept')
    expect(followContinuedIn(CWD, A, projectsDir)).toBe(A)
  })
})

describe('the first asks after a restart', () => {
  it('cost a small part of what the first asks ever cost', async () => {
    const { projectsDir, file, store } = project()
    const ids = Array.from({ length: 24 }, (_, i) => `bbbbbbbb-0000-4000-8000-0000000000${String(i).padStart(2, '0')}`)
    const line = `${JSON.stringify({ type: 'assistant', message: { content: 'the "user" said hello, 你好 '.repeat(40) } })}\n`
    const block = line.repeat(Math.ceil((2 * 1024 * 1024) / line.length))
    for (const id of ids) writeFileSync(file(id), `${prompt(`ask ${id}`)}\n${block}`)
    const askAll = (): number => {
      const t0 = performance.now()
      for (const id of ids) {
        expect(followContinuedIn(CWD, id, projectsDir)).toBe(id)
        expect(filePromptKeys(file(id)).size).toBe(1)
      }
      return performance.now() - t0
    }
    const kept = restart(store)
    const cold = askAll()
    await kept.save()
    restart(store)
    const afterRestart = askAll()
    // Measured: 48 MB read in 40 to 90 ms, against 1 ms. Five times is far inside that.
    expect(afterRestart * 5).toBeLessThan(cold)
    expect(statSync(store).size).toBeLessThan(32 * 1024)
  }, 60_000)
})
