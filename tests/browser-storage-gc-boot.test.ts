// The boot purges the regenerable half of every browser card's profile before the daemon answers
// anything (index.ts). browser-scope.ts has since made the installation-scope names of a profile
// LINKS to one shared copy, and the purge, asking name by name whether each was there, measured
// that one copy through every link of every profile and then removed nothing: 560 profiles listed
// 39,200 directories and stat'ed 31,920 files at every boot. What a profile costs the disk is
// counted here, by the call.
import { existsSync, lstatSync, mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { SHARED_INSTALLATION_DIRS, shareInstallationDirs } from '../src/main/browser-scope'
import { REGENERABLE_PROFILE_DIRS, purgeRegenerableProfileData } from '../src/main/browser-storage-gc'

/** Where the code under test went to the disk: the directories it listed, and how often it asked. */
const disk = vi.hoisted(() => ({ listed: [] as string[], stat: 0, exists: 0 }))

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>()
  return {
    ...actual,
    readdirSync: ((...args: unknown[]) => {
      disk.listed.push(String(args[0]))
      return (actual.readdirSync as (...a: unknown[]) => unknown)(...args)
    }) as typeof actual.readdirSync,
    statSync: ((...args: unknown[]) => {
      disk.stat += 1
      return (actual.statSync as (...a: unknown[]) => unknown)(...args)
    }) as typeof actual.statSync,
    existsSync: ((...args: unknown[]) => {
      disk.exists += 1
      return (actual.existsSync as (...a: unknown[]) => unknown)(...args)
    }) as typeof actual.existsSync
  }
})

/** Runs the purge and answers what it freed with what it asked of the disk, and nothing else's asks. */
function purged(profiles: readonly string[]): { freed: number; listed: string[]; stat: number; exists: number } {
  disk.listed.length = 0
  disk.stat = 0
  disk.exists = 0
  const freed = profiles.reduce((sum, profile) => sum + purgeRegenerableProfileData(profile), 0)
  return { freed, listed: [...disk.listed], stat: disk.stat, exists: disk.exists }
}

function tree(base: string, rels: readonly string[]): void {
  for (const rel of rels) {
    const full = path.join(base, rel)
    mkdirSync(path.dirname(full), { recursive: true })
    writeFileSync(full, 'x'.repeat(64))
  }
}

/** A machine's browser storage: one shared copy of the installation, and profiles linked to it. */
function machine(cards: number): { shared: string; profiles: string[] } {
  const base = mkdtempSync(path.join(tmpdir(), 'cookrew-bgc-boot-'))
  const shared = path.join(base, 'browser-shared')
  tree(shared, SHARED_INSTALLATION_DIRS.flatMap((name) => [`${name}/1.0/a.bin`, `${name}/1.0/_metadata/b.json`]))
  const profiles = Array.from({ length: cards }, (_, n) => path.join(base, 'interactive-browser', `card-${n}`))
  for (const profile of profiles) {
    mkdirSync(profile, { recursive: true })
    shareInstallationDirs(profile, shared)
  }
  return { shared, profiles }
}

describe('purgeRegenerableProfileData — what the boot pays for a browser card', () => {
  it('lists a profile once and never measures the shared copy through its links', () => {
    const { shared, profiles } = machine(1)
    tree(profiles[0], ['Default/Cookies'])

    const { freed, listed, stat, exists } = purged(profiles)

    expect(freed).toBe(0)
    expect(listed).toEqual([profiles[0], path.join(profiles[0], 'Default')])
    expect(stat).toBe(0)
    expect(exists).toBe(0)
    for (const name of SHARED_INSTALLATION_DIRS) {
      expect(lstatSync(path.join(profiles[0], name)).isSymbolicLink()).toBe(true)
      expect(existsSync(path.join(shared, name, '1.0', 'a.bin'))).toBe(true)
    }
  })

  it('costs one listing a profile, however many profiles share the copy and however many names there are', () => {
    const { profiles } = machine(40)

    const { freed, listed, stat, exists } = purged(profiles)

    expect(freed).toBe(0)
    expect(listed).toEqual(profiles)
    expect(stat).toBe(0)
    expect(exists).toBe(0)
  })

  it('still measures and removes a real directory beside the links', () => {
    const { shared, profiles } = machine(1)
    tree(profiles[0], ['Default/Service Worker/x.js', 'GrShaderCache/data', 'Default/Cookies'])

    const { freed } = purged(profiles)

    expect(freed).toBe(128)
    expect(existsSync(path.join(profiles[0], 'Default', 'Service Worker'))).toBe(false)
    expect(existsSync(path.join(profiles[0], 'GrShaderCache'))).toBe(false)
    expect(existsSync(path.join(profiles[0], 'Default', 'Cookies'))).toBe(true)
    expect(existsSync(path.join(shared, SHARED_INSTALLATION_DIRS[0], '1.0', 'a.bin'))).toBe(true)
  })

  it('removes nothing through a parent that is a link', () => {
    const base = mkdtempSync(path.join(tmpdir(), 'cookrew-bgc-boot-'))
    const elsewhere = path.join(base, 'elsewhere')
    tree(elsewhere, ['Cache/data', 'Service Worker/x.js'])
    const profile = path.join(base, 'profile')
    mkdirSync(profile)
    symlinkSync(elsewhere, path.join(profile, 'Default'), 'dir')

    const { freed, listed } = purged([profile])

    expect(freed).toBe(0)
    expect(listed).toEqual([profile])
    expect(existsSync(path.join(elsewhere, 'Cache', 'data'))).toBe(true)
    expect(existsSync(path.join(elsewhere, 'Service Worker', 'x.js'))).toBe(true)
  })

  it('a profile that is not there costs one listing that fails, and frees nothing', () => {
    const gone = path.join(mkdtempSync(path.join(tmpdir(), 'cookrew-bgc-boot-')), 'nope')

    const { freed, listed, exists } = purged([gone])

    expect(freed).toBe(0)
    expect(listed).toEqual([gone])
    expect(exists).toBe(0)
  })

  it('names nothing deeper than one directory, which is as deep as a profile is listed', () => {
    for (const rel of REGENERABLE_PROFILE_DIRS) {
      expect(rel.split('/').length).toBeLessThanOrEqual(2)
    }
  })
})
