import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { TransparencyLog, verifyChain } from '../registry/src/log'
import { SEEDS, seedPresets } from '../registry/src/seed'
import { RegistryStore } from '../registry/src/store'
import { publicKeyFromId, verifyManifest } from '../src/main/preset-publish'

// THE SEED PRESETS OF A DEVELOPMENT REGISTRY. They were a flag of the registry itself; they are a
// command of their own (`npm run registry:seed`), because publishing brings the desktop's harness
// code and the registry is deployed as one file with a size limit. What a seed is has not changed:
// a preset published for real. Everything here is written under a temp dir.

const ROOT = fileURLToPath(new URL('..', import.meta.url))

let base = ''
beforeEach(() => {
  base = mkdtempSync(path.join(tmpdir(), 'registry-seed-'))
})
afterEach(() => rmSync(base, { recursive: true, force: true }))

describe('the seed presets', () => {
  it('are published for real: listed, signed by their author’s key, and in the log’s chain', () => {
    const data = path.join(base, 'data')
    const store = new RegistryStore(data)
    const log = new TransparencyLog(data)

    expect(seedPresets(store, log, () => 1)).toBe(3)

    const listed = store.list()
    expect(listed.map((preset) => preset.name).sort()).toEqual(SEEDS.map((seed) => seed.name).sort())
    for (const preset of listed) {
      const manifest = store.getManifest(preset.id)
      if (manifest === null) throw new Error(`${preset.name}: listed and not kept`)
      expect(verifyManifest(manifest, publicKeyFromId(manifest.author.keyId))).toBe(true)
      // The author's folder never leaves: a seed is scrubbed like anybody's preset.
      expect(JSON.stringify(manifest)).not.toContain('/Users/author')
    }
    const records = log.all()
    expect(records.map((record) => record.kind)).toEqual(['publish', 'publish', 'publish'])
    expect(verifyChain(records)).toBeNull()
  })

  it('keep the gate the third one was made to exercise', () => {
    const data = path.join(base, 'data')
    const store = new RegistryStore(data)
    seedPresets(store, new TransparencyLog(data), () => 1)
    const gates = Object.fromEntries(store.list().map((preset) => [preset.name, store.visibilityOf(preset.id)]))
    expect(gates).toEqual({ 'Deep Research': 'public', 'Ship Crew': 'public', 'Pro Toolkit': 'identified' })
  })
})

/** registry:seed is a POSIX shell line, as registry:build is; the registry is built and run from Linux and macOS. */
describe.skipIf(process.platform === 'win32')('npm run registry:seed', () => {
  /** The script's own line, with the two paths of this run in it. */
  const command = (data: string): string => {
    const scripts = (JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8')) as { scripts: Record<string, string> }).scripts
    const esbuild = path.join(path.dirname(createRequire(import.meta.url).resolve('esbuild/package.json')), 'bin', 'esbuild')
    const out = path.join(base, 'registry-seed.mjs')
    const line = scripts['registry:seed']
    expect(line.startsWith('esbuild ')).toBe(true)
    expect(line.split('/tmp/registry-seed.mjs')).toHaveLength(3)
    return `${line.replace(/^esbuild /, `"${esbuild}" `).replaceAll('/tmp/registry-seed.mjs', `"${out}"`)} --data "${data}"`
  }
  const run = (data: string): { code: number; said: string } => {
    try {
      return { code: 0, said: execFileSync('/bin/sh', ['-c', command(data)], { cwd: ROOT, stdio: 'pipe', encoding: 'utf8' }) }
    } catch (error) {
      const failed = error as { status?: number; stderr?: string }
      return { code: failed.status ?? -1, said: failed.stderr ?? '' }
    }
  }

  it('seeds an empty data dir, and refuses one that holds a preset', () => {
    const data = path.join(base, 'data')
    const first = run(data)
    expect(first.code).toBe(0)
    expect(first.said).toContain('seeded 3 presets')
    expect(new RegistryStore(data).list()).toHaveLength(3)

    const again = run(data)
    expect(again.code).toBe(1)
    expect(again.said).toContain('already holds 3 preset(s)')
    expect(new RegistryStore(data).list()).toHaveLength(3)
  }, 60_000)
})
