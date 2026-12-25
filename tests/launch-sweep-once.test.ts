// The launch sweep (index.ts · refreshLaunchBlocks) asks of every card of a
// workspace what would stop it starting. Each card resolved its own folder and
// every workspace's again and walked the PATH for its program: 170 cards held
// the daemon's thread for 131 ms, 85 ms of it in realpath. Run as one stretch
// (one-stretch.ts), the sweep asks the disk about a folder or a program once.
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmdirSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { ClaudeCardPrep } from '../src/main/claude-card-prep'
import { launchBlock } from '../src/main/launch-check'
import { inOneStretch } from '../src/main/one-stretch'
import type { LaunchFailure } from '../src/shared/launch-failure'

/** How often the code under test went to the disk, by the call it made. */
const disk = vi.hoisted(() => ({ realpath: 0, stat: 0, access: 0 }))

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>()
  const through = <R>(count: keyof typeof disk, call: (...args: never[]) => R) => {
    return (...args: never[]): R => {
      disk[count] += 1
      return call(...args)
    }
  }
  return {
    ...actual,
    realpathSync: through('realpath', actual.realpathSync as (...args: never[]) => string),
    statSync: through('stat', actual.statSync as (...args: never[]) => unknown),
    accessSync: through('access', actual.accessSync as (...args: never[]) => void)
  }
})

interface Card {
  name: string
  cwd: string
  command: string
}

const CLAUDE = 'claude --permission-mode bypassPermissions'

/** A home with three workspace folders and a PATH of five folders, `claude` in the fourth. */
function fleet() {
  const home = realpathSync(mkdtempSync(path.join(tmpdir(), 'launch-sweep-')))
  writeFileSync(path.join(home, '.claude.json'), JSON.stringify({}))
  const bins = [0, 1, 2, 3, 4].map((n) => path.join(home, `bin${n}`))
  for (const bin of bins) mkdirSync(bin)
  writeFileSync(path.join(bins[3], 'claude'), '#!/bin/sh\n')
  chmodSync(path.join(bins[3], 'claude'), 0o755)
  const workspaces = ['one', 'two', 'three'].map((name) => path.join(home, name))
  for (const dir of workspaces) mkdirSync(path.join(dir, 'packages', 'web'), { recursive: true })
  const prep = new ClaudeCardPrep({ home, env: {}, exists: () => false })
  const searchPath = bins.join(path.delimiter)
  /** What the sweep asks of one card: its folder and program first, then Claude's trust in the folder. */
  const blockOf = (card: Card): LaunchFailure | null =>
    launchBlock({ cwd: card.cwd, command: card.command, path: searchPath, checkCommand: true, installLine: () => null }) ??
    prep.folderBlock(card.cwd, workspaces, card.name)
  return { home, bins, workspaces, blockOf }
}

const cardsIn = (folders: readonly string[], count: number): Card[] =>
  Array.from({ length: count }, (_, n) => ({ name: `Agent ${n}`, cwd: folders[n % folders.length], command: CLAUDE }))

/** The disk asks `run` made. */
function asksOf(run: () => void): typeof disk {
  const before = { ...disk }
  run()
  return { realpath: disk.realpath - before.realpath, stat: disk.stat - before.stat, access: disk.access - before.access }
}

describe('a launch sweep in one stretch', () => {
  it('asks the disk no more for forty cards in a folder than for one', () => {
    const { workspaces, blockOf } = fleet()
    const folders = [...workspaces, path.join(workspaces[0], 'packages', 'web')]
    const sweep = (count: number) => (): void => {
      const blocks = inOneStretch(() => cardsIn(folders, count).map(blockOf))
      expect(blocks.every((block) => block === null)).toBe(true)
    }
    const one = asksOf(sweep(folders.length))
    const forty = asksOf(sweep(folders.length * 40))
    expect(forty).toEqual(one)
    // Each folder resolved once, whether a card's or a workspace's: three of the four are both.
    expect(one.realpath).toBe(folders.length)
    // The program is found once, for all four folders its PATH is walked from.
    expect(one.access).toBe(1)
  })

  it('outside a stretch every card asks for itself, as it always did', () => {
    const { workspaces, blockOf } = fleet()
    const eight = asksOf(() => cardsIn(workspaces, 8).map(blockOf))
    const sixteen = asksOf(() => cardsIn(workspaces, 16).map(blockOf))
    expect(sixteen).toEqual({ realpath: eight.realpath * 2, stat: eight.stat * 2, access: eight.access * 2 })
    // A card's folder and the three workspaces', for each card.
    expect(eight.realpath).toBe(8 * 4)
  })

  it('says of every card what it says outside one', () => {
    const { home, workspaces, blockOf } = fleet()
    const file = path.join(workspaces[0], 'notes.txt')
    writeFileSync(file, 'x')
    const elsewhere = path.join(home, 'elsewhere')
    mkdirSync(elsewhere)
    const cards: Card[] = [
      { name: 'Fine', cwd: workspaces[0], command: CLAUDE },
      { name: 'Deep', cwd: path.join(workspaces[1], 'packages', 'web'), command: CLAUDE },
      { name: 'Gone', cwd: path.join(workspaces[2], 'gone'), command: CLAUDE },
      { name: 'File', cwd: file, command: CLAUDE },
      { name: 'No tool', cwd: workspaces[1], command: 'nothing-here --flag' },
      { name: 'Asked', cwd: elsewhere, command: CLAUDE },
      { name: 'Fine again', cwd: workspaces[0], command: CLAUDE },
      { name: 'Asked again', cwd: elsewhere, command: CLAUDE }
    ]
    const told = (blocks: readonly (LaunchFailure | null)[]) => blocks.map((block) => (block ? [block.kind, block.why, block.fix] : null))
    const alone = told(cards.map(blockOf))
    const together = told(inOneStretch(() => cards.map(blockOf)))
    expect(together).toEqual(alone)
    expect(together.map((said) => said?.[0] ?? null)).toEqual([
      null,
      null,
      'folder-missing',
      'folder-not-directory',
      'command-missing',
      'folder-untrusted',
      null,
      'folder-untrusted'
    ])
    // Each card is told by its own name, also when the folder's answer was another card's.
    expect(together[7]?.[2]).toContain('Asked again')
  })

  it('stands by what it was told until it ends: a folder made in it is seen by the next sweep', () => {
    const { workspaces, blockOf } = fleet()
    const late = path.join(workspaces[0], 'late')
    const card: Card = { name: 'Late', cwd: late, command: CLAUDE }
    const during = inOneStretch(() => {
      const before = blockOf(card)
      mkdirSync(late)
      return [before?.kind ?? null, blockOf(card)?.kind ?? null]
    })
    expect(during).toEqual(['folder-missing', 'folder-missing'])
    expect(blockOf(card)).toBeNull()
  })

  it('stands by where a folder really is, and by a program it did not find, until it ends', () => {
    const { home, bins, workspaces, blockOf } = fleet()
    const project = path.join(home, 'project')
    mkdirSync(project)
    const moved: Card = { name: 'Moved', cwd: project, command: CLAUDE }
    const tooled: Card = { name: 'Tooled', cwd: workspaces[0], command: 'later' }
    const kinds = (): (string | null)[] => [blockOf(moved)?.kind ?? null, blockOf(tooled)?.kind ?? null]
    const during = inOneStretch(() => {
      // A folder of its own that no workspace lends its trust to, and a program nowhere on the PATH.
      const before = kinds()
      rmdirSync(project)
      symlinkSync(path.join(workspaces[1], 'packages', 'web'), project)
      writeFileSync(path.join(bins[1], 'later'), '#!/bin/sh\n')
      chmodSync(path.join(bins[1], 'later'), 0o755)
      return [before, kinds()]
    })
    expect(during).toEqual([
      ['folder-untrusted', 'command-missing'],
      ['folder-untrusted', 'command-missing']
    ])
    // Over: the folder is now a way into a workspace, and the program is found.
    expect(kinds()).toEqual([null, null])
  })
})
