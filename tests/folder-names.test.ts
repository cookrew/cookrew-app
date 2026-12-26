// A FOLDER IS LISTED ONCE WHILE IT STANDS AS IT WAS (src/main/folder-names.ts).
//
// The claim is structural, not timed: how many times the folder was listed, and that no ask ever
// gets names older than the folder. Each rule has the failure it closes beside it.

import { appendFileSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { FOLDERS_KEPT, FOLDER_RELIST_MS, FOLDER_SETTLED_MS, folderNames, type FolderStamp } from '../src/main/folder-names'

const T0 = Date.parse('2026-12-26T12:00:00.000Z')
/** A stamp whose last change is long past at T0. */
const OLD: FolderStamp = { ino: 7, mtimeMs: T0 - 60_000, ctimeMs: T0 - 60_000 }

/** One folder a test changes by hand: its stamp, its names, the clock, and how often it was listed. */
function folder(names: string[] = ['a.jsonl', 'b.jsonl'], stamp: FolderStamp | null = OLD) {
  const world = { stamp, names, now: T0, listed: 0, order: [] as string[], fails: false }
  const read = folderNames({
    stamp: () => {
      world.order.push('stamp')
      return world.stamp
    },
    list: () => {
      world.order.push('list')
      world.listed += 1
      if (world.fails) throw new Error('EACCES')
      return world.names
    },
    now: () => world.now
  })
  return { world, read }
}

describe('a folder that stands as it was', () => {
  it('is listed once, and every ask gets the same names', () => {
    const { world, read } = folder()
    const first = read('/s')
    expect(first).toEqual(['a.jsonl', 'b.jsonl'])
    for (let ask = 0; ask < 50; ask += 1) expect(read('/s')).toBe(first)
    expect(world.listed).toBe(1)
  })

  it('gives names no caller can change for the next one', () => {
    const { read } = folder()
    const names = read('/s')
    expect(Object.isFrozen(names)).toBe(true)
    expect(() => (names as string[]).push('mine.jsonl')).toThrow(TypeError)
    expect(read('/s')).toEqual(['a.jsonl', 'b.jsonl'])
  })

  it('does not keep the list it was handed: its owner may change it', () => {
    const { world, read } = folder()
    read('/s')
    world.names.push('later.jsonl')
    expect(read('/s')).toEqual(['a.jsonl', 'b.jsonl'])
  })

  it('keeps each folder for itself', () => {
    const lists: Record<string, string[]> = { '/one': ['1.jsonl'], '/two': ['2.jsonl'] }
    const listed: string[] = []
    const read = folderNames({
      stamp: () => OLD,
      list: (dir) => {
        listed.push(dir)
        return lists[dir]
      },
      now: () => T0
    })
    expect(read('/one')).toEqual(['1.jsonl'])
    expect(read('/two')).toEqual(['2.jsonl'])
    expect(read('/one')).toEqual(['1.jsonl'])
    expect(read('/two')).toEqual(['2.jsonl'])
    expect(listed).toEqual(['/one', '/two'])
  })
})

describe('a folder that changed is listed again', () => {
  it.each([
    ['its modification time moved', { ...OLD, mtimeMs: OLD.mtimeMs + 1 }],
    ['its change time moved alone', { ...OLD, ctimeMs: OLD.ctimeMs + 1 }],
    ['another folder stands at its path', { ...OLD, ino: 8 }]
  ])('when %s', (_why, next) => {
    const { world, read } = folder()
    read('/s')
    world.stamp = next
    world.names = ['a.jsonl', 'b.jsonl', 'c.jsonl']
    expect(read('/s')).toEqual(['a.jsonl', 'b.jsonl', 'c.jsonl'])
    expect(world.listed).toBe(2)
    read('/s')
    expect(world.listed).toBe(2)
  })

  it('reads the stamp before the names, so a change between the two is seen by the next ask', () => {
    const { world, read } = folder()
    const read1 = folderNames({
      stamp: () => world.stamp,
      list: () => {
        world.listed += 1
        // The folder changes while it is being listed: these names may or may not hold the change.
        world.stamp = { ...OLD, mtimeMs: OLD.mtimeMs + 5, ctimeMs: OLD.ctimeMs + 5 }
        return world.names
      },
      now: () => world.now
    })
    read1('/s')
    world.names = ['a.jsonl', 'b.jsonl', 'new.jsonl']
    expect(read1('/s')).toEqual(['a.jsonl', 'b.jsonl', 'new.jsonl'])
    expect(world.listed).toBe(2)
    // And the plain order of one ask, for whoever swaps the two reads.
    read('/t')
    expect(world.order).toEqual(['stamp', 'list'])
  })
})

describe('a folder changed just now', () => {
  it('is listed on every ask until it has been quiet long enough for a later change to show', () => {
    const fresh: FolderStamp = { ino: 7, mtimeMs: T0 - 10, ctimeMs: T0 - 10 }
    const { world, read } = folder(['a.jsonl'], fresh)
    read('/s')
    read('/s')
    expect(world.listed).toBe(2)
    world.now = fresh.mtimeMs + FOLDER_SETTLED_MS
    read('/s')
    expect(world.listed).toBe(3)
    // One millisecond past the wait: this listing is kept.
    world.now = fresh.mtimeMs + FOLDER_SETTLED_MS + 1
    read('/s')
    read('/s')
    expect(world.listed).toBe(4)
  })

  it.each([
    ['its change time', { ino: 7, mtimeMs: T0 - 60_000, ctimeMs: T0 - 10 }],
    ['its modification time', { ino: 7, mtimeMs: T0 - 10, ctimeMs: T0 - 60_000 }]
  ])('counts the later of its two times: %s just now is a change just now', (_which, stamp) => {
    const { world, read } = folder(['a.jsonl'], stamp)
    read('/s')
    read('/s')
    expect(world.listed).toBe(2)
  })

  it('is not kept while its time lies ahead of the clock', () => {
    const { world, read } = folder(['a.jsonl'], { ino: 7, mtimeMs: T0 + 3_600_000, ctimeMs: T0 + 3_600_000 })
    read('/s')
    read('/s')
    expect(world.listed).toBe(2)
  })
})

describe('what is kept is not kept for ever', () => {
  it('lists again after a minute, whatever the folder says', () => {
    const { world, read } = folder()
    read('/s')
    world.now = T0 + FOLDER_RELIST_MS - 1
    read('/s')
    expect(world.listed).toBe(1)
    world.now = T0 + FOLDER_RELIST_MS
    read('/s')
    expect(world.listed).toBe(2)
    // Kept anew from that listing.
    world.now = T0 + FOLDER_RELIST_MS + 1_000
    read('/s')
    expect(world.listed).toBe(2)
  })

  it('lists again when the clock went back', () => {
    const { world, read } = folder()
    read('/s')
    world.now = T0 - 1
    read('/s')
    expect(world.listed).toBe(2)
  })

  it('never keeps again a folder caught with other names under the same stamp', () => {
    const { world, read } = folder()
    read('/s')
    // A file system that does not move a folder's time for a new name.
    world.names = ['a.jsonl', 'b.jsonl', 'unsaid.jsonl']
    world.now = T0 + FOLDER_RELIST_MS
    expect(read('/s')).toEqual(['a.jsonl', 'b.jsonl', 'unsaid.jsonl'])
    world.names = ['a.jsonl', 'b.jsonl', 'unsaid.jsonl', 'again.jsonl']
    expect(read('/s')).toEqual(['a.jsonl', 'b.jsonl', 'unsaid.jsonl', 'again.jsonl'])
    read('/s')
    expect(world.listed).toBe(4)
  })

  it('catches a name taken away under the same stamp as well as one added', () => {
    const { world, read } = folder()
    read('/s')
    world.names = ['a.jsonl']
    world.now = T0 + FOLDER_RELIST_MS
    expect(read('/s')).toEqual(['a.jsonl'])
    read('/s')
    expect(world.listed).toBe(3)
  })

  it('takes the same names in another order for the same names', () => {
    const { world, read } = folder()
    read('/s')
    world.names = ['b.jsonl', 'a.jsonl']
    world.now = T0 + FOLDER_RELIST_MS
    read('/s')
    world.now += 1
    read('/s')
    expect(world.listed).toBe(2)
  })

  it('forgets the folder kept longest when it holds more than its number', () => {
    const listed: string[] = []
    const read = folderNames({ stamp: () => OLD, list: (dir) => (listed.push(dir), [`${dir}.jsonl`]), now: () => T0, keep: 2 })
    read('/1')
    read('/2')
    read('/3')
    read('/2')
    read('/3')
    expect(listed).toEqual(['/1', '/2', '/3'])
    read('/1')
    expect(listed).toEqual(['/1', '/2', '/3', '/1'])
    expect(FOLDERS_KEPT).toBeGreaterThanOrEqual(64)
  })
})

describe('a folder that cannot be read', () => {
  it('has no names when it is not there, and is listed once it is', () => {
    const { world, read } = folder(['a.jsonl'], null)
    expect(read('/s')).toEqual([])
    expect(world.listed).toBe(0)
    world.stamp = OLD
    expect(read('/s')).toEqual(['a.jsonl'])
  })

  it('forgets its names when it goes, and does not answer them when it is back', () => {
    const { world, read } = folder()
    read('/s')
    world.stamp = null
    expect(read('/s')).toEqual([])
    world.stamp = OLD
    world.names = ['other.jsonl']
    expect(read('/s')).toEqual(['other.jsonl'])
  })

  it('has no names when listing it fails, and keeps nothing of the failure', () => {
    const { world, read } = folder()
    world.fails = true
    expect(read('/s')).toEqual([])
    world.fails = false
    expect(read('/s')).toEqual(['a.jsonl', 'b.jsonl'])
    expect(world.listed).toBe(2)
  })

  it('drops what it kept when a later listing fails', () => {
    const { world, read } = folder()
    read('/s')
    world.stamp = { ...OLD, mtimeMs: OLD.mtimeMs + 1 }
    world.fails = true
    expect(read('/s')).toEqual([])
    world.fails = false
    world.stamp = OLD
    world.names = ['back.jsonl']
    expect(read('/s')).toEqual(['back.jsonl'])
  })
})

describe('on this file system', () => {
  const sleep = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms))
  /** Longer than any clock tick a file system here keeps time by. */
  const TICK_MS = 80

  it('a new name moves the folder, and a file that grows does not', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'folder-names-'))
    try {
      writeFileSync(path.join(dir, 'a.jsonl'), 'one\n')
      let listed = 0
      const read = folderNames({ list: (d) => ((listed += 1), readdirSync(d)), settledMs: TICK_MS / 2 })
      await sleep(TICK_MS)
      expect(read(dir)).toEqual(['a.jsonl'])
      expect(read(dir)).toEqual(['a.jsonl'])
      expect(listed).toBe(1)

      // The file grows, as a session's transcript does all day: nothing to list again.
      appendFileSync(path.join(dir, 'a.jsonl'), 'two\n')
      expect(read(dir)).toEqual(['a.jsonl'])
      expect(listed).toBe(1)

      // A new session's file: the very next ask has it.
      writeFileSync(path.join(dir, 'b.jsonl'), 'one\n')
      expect([...read(dir)].sort()).toEqual(['a.jsonl', 'b.jsonl'])
      expect(listed).toBe(2)

      // And one taken away.
      await sleep(TICK_MS)
      read(dir)
      const kept = listed
      expect(read(dir).length).toBe(2)
      expect(listed).toBe(kept)
      rmSync(path.join(dir, 'a.jsonl'))
      expect(read(dir)).toEqual(['b.jsonl'])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('a folder says which one it is and when it last changed', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'folder-names-'))
    try {
      const { ino, mtimeMs, ctimeMs } = statSync(dir)
      expect(Number.isFinite(ino)).toBe(true)
      expect(mtimeMs).toBeGreaterThan(0)
      expect(ctimeMs).toBeGreaterThan(0)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
