// A start purged the regenerable half of EVERY browser card's profile, to find nearly always
// nothing: 614 cards, 1,174 directories listed cold, 0.4 s before the machine answered. A profile
// grows that half only while its Chrome runs, so a profile about to get a Chrome is written down
// (browser-ran.ts), and a start looks at the ones written down. What a start asks of the disk is
// counted here, by the listing.
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it, vi } from 'vitest'
import {
  RAN_DIR,
  WHOLE_SWEEP_EVERY_MS,
  WHOLE_SWEEP_STAMP,
  noteProfileRan,
  planPurge,
  purgeDone,
  purgeProfilesThatRan
} from '../src/main/browser-ran'

/** The directories the code under test listed. */
const disk = vi.hoisted(() => ({ listed: [] as string[] }))

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>()
  return {
    ...actual,
    readdirSync: ((...args: unknown[]) => {
      disk.listed.push(String(args[0]))
      return (actual.readdirSync as (...a: unknown[]) => unknown)(...args)
    }) as typeof actual.readdirSync
  }
})

const DAY = 24 * 60 * 60 * 1000
const T0 = Date.UTC(2026, 11, 26, 6, 0, 0)

/** A machine's browser storage: `cards` profiles, each with site state and nothing regenerable. */
function machine(cards: number): { ranDir: string; profileRoot: string; ids: string[] } {
  const base = mkdtempSync(path.join(tmpdir(), 'cookrew-ran-'))
  const profileRoot = path.join(base, 'interactive-browser')
  const ids = Array.from({ length: cards }, (_, n) => `card-${n}`)
  for (const id of ids) {
    mkdirSync(path.join(profileRoot, id, 'Default'), { recursive: true })
    writeFileSync(path.join(profileRoot, id, 'Default', 'Cookies'), 'kept')
  }
  return { ranDir: path.join(base, RAN_DIR), profileRoot, ids }
}

/** What a Chrome leaves in a profile while it runs: a shader cache at the top, a web cache under Default. */
function ranChrome(profileRoot: string, id: string): void {
  for (const rel of ['GrShaderCache/data_0', 'Default/Cache/Cache_Data/f_000001']) {
    const full = path.join(profileRoot, id, rel)
    mkdirSync(path.dirname(full), { recursive: true })
    writeFileSync(full, 'x'.repeat(100))
  }
}

/** The profile a listed directory is, or is under: the first name below the profiles' root, by the platform's own separator. */
const profileOf = (root: string, dir: string, paths: path.PlatformPath = path): string => paths.relative(root, dir).split(paths.sep)[0]

/** One start's purge, with the directories it listed. */
function start(box: { ranDir: string; profileRoot: string }, owned: readonly string[], now: number): { freed: number; looked: number; whole: boolean; listed: string[] } {
  disk.listed.length = 0
  const result = purgeProfilesThatRan({ ranDir: box.ranDir, profileRoot: box.profileRoot, owned, now })
  return { ...result, listed: [...disk.listed] }
}

describe('noteProfileRan: a profile about to get a Chrome is written down', () => {
  it('makes the directory and an empty file named after the card', () => {
    const box = machine(1)
    expect(noteProfileRan(box.ranDir, 'card-0')).toBe(true)
    expect(readdirSync(box.ranDir)).toEqual(['card-0'])
    expect(readFileSync(path.join(box.ranDir, 'card-0'), 'utf8')).toBe('')
    // Written twice is written once.
    expect(noteProfileRan(box.ranDir, 'card-0')).toBe(true)
    expect(readdirSync(box.ranDir)).toEqual(['card-0'])
  })

  it('writes nothing for an id that is no plain file name', () => {
    const box = machine(1)
    for (const id of ['', '.', '..', '../card-0', 'a/b', WHOLE_SWEEP_STAMP, '.hidden', 'x'.repeat(200), 'card 0']) {
      expect(noteProfileRan(box.ranDir, id)).toBe(false)
    }
    expect(existsSync(box.ranDir)).toBe(false)
  })

  it('says a mark it could not write and does not throw', () => {
    const box = machine(1)
    // A file where the directory should be.
    writeFileSync(box.ranDir, 'in the way')
    const said: string[] = []
    expect(noteProfileRan(box.ranDir, 'card-0', (message) => void said.push(message))).toBe(false)
    expect(said).toHaveLength(1)
  })
})

describe('planPurge: which profiles a start looks at', () => {
  it('is every owned profile when the book is new', () => {
    const box = machine(3)
    expect(planPurge(box.ranDir, box.ids, T0)).toEqual({ whole: true, ids: box.ids, marks: [] })
  })

  it('is the owned profiles that ran, once every profile was looked at', () => {
    const box = machine(5)
    purgeDone(box.ranDir, planPurge(box.ranDir, box.ids, T0), T0)
    expect(planPurge(box.ranDir, box.ids, T0 + 1000)).toEqual({ whole: false, ids: [], marks: [] })
    noteProfileRan(box.ranDir, 'card-3')
    noteProfileRan(box.ranDir, 'card-1')
    noteProfileRan(box.ranDir, 'a-card-that-was-removed')
    const plan = planPurge(box.ranDir, box.ids, T0 + 2000)
    expect(plan.whole).toBe(false)
    expect(plan.ids).toEqual(['card-1', 'card-3'])
    expect([...plan.marks].sort()).toEqual(['a-card-that-was-removed', 'card-1', 'card-3'])
  })

  it('names an owned profile once however often it is owned', () => {
    const box = machine(2)
    expect(planPurge(box.ranDir, ['card-0', 'card-1', 'card-0'], T0).ids).toEqual(['card-0', 'card-1'])
  })

  it('is every owned profile again a week after the last whole look, and not a day before', () => {
    const box = machine(3)
    purgeDone(box.ranDir, planPurge(box.ranDir, box.ids, T0), T0)
    expect(planPurge(box.ranDir, box.ids, T0 + WHOLE_SWEEP_EVERY_MS - DAY).whole).toBe(false)
    expect(planPurge(box.ranDir, box.ids, T0 + WHOLE_SWEEP_EVERY_MS).whole).toBe(true)
  })

  it('takes a stamp from the future, or one that says no time, for no stamp', () => {
    const box = machine(2)
    purgeDone(box.ranDir, planPurge(box.ranDir, box.ids, T0), T0)
    expect(planPurge(box.ranDir, box.ids, T0 - DAY).whole).toBe(true)
    writeFileSync(path.join(box.ranDir, WHOLE_SWEEP_STAMP), 'not a time')
    expect(planPurge(box.ranDir, box.ids, T0 + 1000).whole).toBe(true)
  })
})

describe('purgeDone: the book forgets what was purged', () => {
  it('removes the marks the plan read and keeps one written since', () => {
    const box = machine(3)
    purgeDone(box.ranDir, planPurge(box.ranDir, box.ids, T0), T0)
    noteProfileRan(box.ranDir, 'card-0')
    const plan = planPurge(box.ranDir, box.ids, T0 + 1000)
    noteProfileRan(box.ranDir, 'card-2')
    purgeDone(box.ranDir, plan, T0 + 1000)
    expect(readdirSync(box.ranDir).sort()).toEqual([WHOLE_SWEEP_STAMP, 'card-2'])
  })

  it('stamps a whole look with its time, and leaves the stamp alone after a look at some', () => {
    const box = machine(2)
    purgeDone(box.ranDir, planPurge(box.ranDir, box.ids, T0), T0)
    expect(readFileSync(path.join(box.ranDir, WHOLE_SWEEP_STAMP), 'utf8')).toBe(String(T0))
    purgeDone(box.ranDir, planPurge(box.ranDir, box.ids, T0 + DAY), T0 + DAY)
    expect(readFileSync(path.join(box.ranDir, WHOLE_SWEEP_STAMP), 'utf8')).toBe(String(T0))
  })
})

describe("a start's purge", () => {
  it('names the profile of a listed directory on Windows paths as on the others', () => {
    // The check below read a "/" after the profile's name, and failed on every Windows run for what the code did right.
    expect(profileOf('C:\\box\\interactive-browser', 'C:\\box\\interactive-browser\\card-7\\Default\\Cache', path.win32)).toBe('card-7')
    expect(profileOf('C:\\box\\interactive-browser', 'C:\\box\\interactive-browser\\card-31', path.win32)).toBe('card-31')
    expect(profileOf('/box/interactive-browser', '/box/interactive-browser/card-7/Default/Cache', path.posix)).toBe('card-7')
    expect(profileOf('/box/interactive-browser', '/box/interactive-browser/card-71', path.posix)).toBe('card-71')
    expect(profileOf('/box/interactive-browser', '/box/interactive-browser', path.posix)).toBe('')
  })

  it('lists every profile, and its Default, once when the book is new, and only the book after', () => {
    const box = machine(40)
    const first = start(box, box.ids, T0)
    expect(first.whole).toBe(true)
    expect(first.looked).toBe(40)
    const inProfiles = first.listed.filter((dir) => dir.startsWith(box.profileRoot))
    expect(inProfiles).toHaveLength(80)
    expect(new Set(inProfiles).size).toBe(80)
    const second = start(box, box.ids, T0 + 60_000)
    expect(second).toEqual({ freed: 0, looked: 0, whole: false, listed: [box.ranDir] })
  })

  it('looks at the profiles that got a Chrome, frees what the Chrome left, and keeps the site state', () => {
    const box = machine(40)
    start(box, box.ids, T0)
    for (const id of ['card-7', 'card-31']) {
      noteProfileRan(box.ranDir, id)
      ranChrome(box.profileRoot, id)
    }
    const next = start(box, box.ids, T0 + 60_000)
    expect(next.looked).toBe(2)
    expect(next.freed).toBe(400)
    expect(next.listed.filter((dir) => dir === path.join(box.profileRoot, 'card-7') || dir === path.join(box.profileRoot, 'card-31'))).toHaveLength(2)
    // Nothing of the other 38 profiles was listed.
    const others = next.listed.filter((dir) => dir.startsWith(box.profileRoot) && !['card-7', 'card-31'].includes(profileOf(box.profileRoot, dir)))
    expect(others).toEqual([])
    for (const id of ['card-7', 'card-31']) {
      expect(existsSync(path.join(box.profileRoot, id, 'GrShaderCache'))).toBe(false)
      expect(existsSync(path.join(box.profileRoot, id, 'Default', 'Cache'))).toBe(false)
      expect(readFileSync(path.join(box.profileRoot, id, 'Default', 'Cookies'), 'utf8')).toBe('kept')
    }
    // Forgotten: the start after looks at none.
    expect(start(box, box.ids, T0 + 120_000).looked).toBe(0)
  })

  it('a profile whose Chrome was never written down is found by the weekly look', () => {
    const box = machine(5)
    start(box, box.ids, T0)
    ranChrome(box.profileRoot, 'card-2')
    expect(start(box, box.ids, T0 + DAY).freed).toBe(0)
    const weekly = start(box, box.ids, T0 + WHOLE_SWEEP_EVERY_MS)
    expect(weekly.whole).toBe(true)
    expect(weekly.freed).toBe(200)
  })

  it('a mark for a card that is no longer owned purges nothing and is forgotten', () => {
    const box = machine(3)
    start(box, box.ids, T0)
    noteProfileRan(box.ranDir, 'card-1')
    ranChrome(box.profileRoot, 'card-1')
    const owned = ['card-0', 'card-2']
    expect(start(box, owned, T0 + 1000)).toMatchObject({ looked: 0, freed: 0 })
    expect(existsSync(path.join(box.profileRoot, 'card-1', 'GrShaderCache'))).toBe(true)
    expect(readdirSync(box.ranDir)).toEqual([WHOLE_SWEEP_STAMP])
  })
})

describe('where the mark is written', () => {
  const source = (rel: string): string => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8')

  it("in a Chrome's start, before the Chrome is spawned: a start cut short has still written it", () => {
    const chrome = source('../src/main/headless-chrome.ts')
    const start = chrome.indexOf('async start(): Promise<void> {')
    const mark = chrome.indexOf('this.opts.onProfileUse?.()', start)
    const spawned = chrome.indexOf('this.proc = spawn(launch.command', start)
    expect(start).toBeGreaterThan(-1)
    expect(mark).toBeGreaterThan(start)
    expect(spawned).toBeGreaterThan(mark)
  })

  it("and a start's purge is the book's: the daemon looks at no profile the book does not name", () => {
    const main = source('../src/main/index.ts')
    expect(main).toContain('purgeProfilesThatRan({ ranDir: browserRanDir(), profileRoot: browserProfileRoot(), owned })')
    expect(main).not.toContain('purgeRegenerableProfileData(')
    expect(main).toContain('noteProfileRan: (browserId) => void noteProfileRan(browserRanDir(), browserId)')
  })
})
