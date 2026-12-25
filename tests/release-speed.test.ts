import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const yaml = createRequire(import.meta.url)('js-yaml') as { load(text: string): unknown }

type Step = { id?: string; uses?: string; run?: string; if?: string; with?: Record<string, string>; env?: Record<string, string> }
type Job = { needs?: string | string[]; if?: string; 'runs-on'?: string; strategy?: { matrix: { include: { os: string }[] } }; steps: Step[] }
type Workflow = { jobs: Record<string, Job> }
const workflow = (name: string) => yaml.load(readFileSync(`.github/workflows/${name}.yml`, 'utf8')) as Workflow
const { build } = workflow('release').jobs
const { check } = workflow('ci').jobs
const actionPath = './.github/actions/restore-installed-deps'

it('builds after the tag’s checks and its one draft, and nothing else (release-gate.test.ts)', () => {
  expect(build.needs).toEqual(['verify', 'draft'])
  expect(build.if).toContain("!startsWith(github.ref, 'refs/tags/') && needs.verify.result == 'skipped'")
})

it('builds the Mac on arm64, and on Intel only when Ship runs a release again that got no arm64 Mac', () => {
  const on = (attempt: number, os: string, by = 'github-actions[bot]'): string => {
    const expression = /^\$\{\{ (.*) \}\}$/.exec(build['runs-on'] ?? '')?.[1] ?? ''
    return new Function('github', 'matrix', `return ${expression}`)({ run_attempt: attempt, triggering_actor: by }, { os }) as string
  }
  expect(build.strategy?.matrix.include.map((one) => one.os)).toEqual(['macos-latest', 'windows-2022'])
  expect([1, 2, 4].map((attempt) => on(attempt, 'macos-latest'))).toEqual(['macos-latest', 'macos-26-intel', 'macos-26-intel'])
  // By hand it may follow a red arm64 check, which an Intel Mac cannot run: it is asked again, not passed over.
  expect([1, 2, 4].map((attempt) => on(attempt, 'macos-latest', 'a-person'))).toEqual(['macos-latest', 'macos-latest', 'macos-latest'])
  expect([1, 2].map((attempt) => on(attempt, 'windows-2022'))).toEqual(['windows-2022', 'windows-2022'])
})

// What an Intel Mac could not start is said in the release's notes, not only in a green job's log.
it.skipIf(process.platform === 'win32')('writes into the release\'s notes that nothing started the arm64 app, and takes it out once something did', () => {
  const check = build.steps.findIndex((step) => step.id === 'bundle')
  const say = build.steps.findIndex((step) => step.run?.includes('--notes'))
  expect(build.steps[check].run).toContain('scripts/check-mygo-bundle.mjs')
  expect(say).toBeGreaterThan(check)
  expect(build.steps[say].env?.UNSTARTED).toBe('${{ steps.bundle.outputs.unstarted }}')
  const dir = mkdtempSync(resolve(tmpdir(), 'cookrew-notes-'))
  try {
    const body = resolve(dir, 'body')
    // A `gh` that knows one release: view prints its notes, edit takes the last argument as them.
    writeFileSync(resolve(dir, 'gh'), `#!/bin/sh\nif [ "$2" = view ]; then cat "${body}"; else for last; do :; done; printf '%s' "$last" > "${body}"; fi\n`, { mode: 0o755 })
    const after = (notes: string, unstarted: string): string => {
      writeFileSync(body, notes)
      execFileSync('bash', ['-e', '-c', build.steps[say].run ?? ''], { env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, UNSTARTED: unstarted, GITHUB_REF_NAME: 'v0.0.1', GITHUB_REPOSITORY: 'a/b' } })
      return readFileSync(body, 'utf8').trim()
    }
    const line = 'Nothing has started the arm64 Mac app of this build: it was made on an Intel Mac.'
    expect(after('', line)).toBe(line)
    expect(after(line, line)).toBe(line)
    expect(after(`Fixed a thing.\n${line}`, '')).toBe('Fixed a thing.')
    expect(after('Fixed a thing.', line)).toBe(`Fixed a thing.\n${line}`)
    expect(after('', '')).toBe('')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

it('restores only exact installed trees, with CI alone saving after a real install on pushes to main', () => {
  const composite = yaml.load(readFileSync(`${actionPath}/action.yml`, 'utf8')) as { runs: { steps: Step[] } }
  const [key, restore, smoke] = composite.runs.steps
  expect(key.run).toBe('node scripts/ci-installed-deps-key.mjs')
  expect(restore.uses).toMatch(/^actions\/cache\/restore@/)
  expect(restore.with?.['restore-keys']).toBeUndefined()
  expect(restore.with?.path).toBe('node_modules')
  expect(smoke.if).toBe("steps.restore.outputs.cache-hit == 'true'")
  expect(smoke.run).toContain('node scripts/check-installed-deps.mjs')
  for (const job of [check, build]) {
    const deps = job.steps.find((step) => step.uses === actionPath)
    const install = job.steps.findIndex((step) => step.run === 'npm ci')
    expect(deps?.id).toBe('deps')
    expect(job.steps[install]?.if).toBe("steps.deps.outputs.cache-hit != 'true'")
    expect(job.steps.indexOf(deps!)).toBeLessThan(install)
    const saves = job.steps.filter((step) => step.uses?.startsWith('actions/cache/save@'))
    if (job === check) {
      expect(saves).toHaveLength(1)
      expect(saves[0]).toMatchObject({
        if: "matrix.shard == 1 && github.event_name == 'push' && github.ref == 'refs/heads/main' && steps.deps.outputs.restored != 'true'",
        with: { key: '${{ steps.deps.outputs.key }}', path: restore.with?.path }
      })
      expect(job.steps[install + 1]?.run).toBe('node scripts/check-installed-deps.mjs')
      expect(job.steps.indexOf(saves[0])).toBe(install + 2)
    } else expect(saves).toHaveLength(0)
  }
})

it('uploads already-compressed installers without compressing them again', () => {
  const archive = build.steps.find((step) => step.uses?.startsWith('actions/upload-artifact@'))
  expect(archive?.with?.['compression-level']).toBe(0)
  expect(archive?.with?.['if-no-files-found']).toBe('error')
})

it('builds both macOS helpers on cache hits and still requires them before packaging', () => {
  for (const helper of ['cr-listen', 'cr-disclaim']) {
    const compile = build.steps.findIndex((step) => step.run?.includes(`node scripts/build-${helper}.mjs`))
    const require = build.steps.findIndex((step) => step.run === `test -x resources/${helper}/${helper}`)
    expect(compile).toBeGreaterThanOrEqual(0)
    expect(build.steps[compile].if).toContain('cache-hit')
    expect(require).toBeGreaterThan(compile)
    expect(require).toBeLessThan(build.steps.findIndex((step) => step.id === 'signing'))
  }
})

describe('installed dependency key', () => {
  const script = resolve('scripts/ci-installed-deps-key.mjs')
  const manifest = { name: 'cookrew', version: '1.2.3', dependencies: { alpha: '1.0.0' }, scripts: { postinstall: 'node scripts/build-cr-listen.mjs' } }
  const lock = { ...manifest, lockfileVersion: 3, packages: { '': { ...manifest }, 'node_modules/alpha': { version: '1.0.0' } } }

  it('ignores an app version bump but invalidates on dependency, install input, and image changes', () => {
    const cwd = mkdtempSync(resolve(tmpdir(), 'cookrew-ci-key-'))
    try {
      const manifestPath = resolve(cwd, 'package.json')
      const lockPath = resolve(cwd, 'package-lock.json')
      const put = (path: string, value: object) => writeFileSync(path, JSON.stringify(value))
      // Child-process env keys are case-insensitive on Windows. Strip GitHub's
      // originals before supplying fixtures so ImageOs cannot mask ImageOS.
      const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => (
        !['imageos', 'imageversion', 'github_output'].includes(name.toLowerCase())
      )))
      const key = (image = 'image-a', imageVersion = '20261123.1') => execFileSync(process.execPath, [script], {
        cwd, encoding: 'utf8', env: { ...env, ImageOS: image, ImageVersion: imageVersion }
      }).trim()
      const scripts = resolve(cwd, 'scripts')
      mkdirSync(scripts)
      const postinstall = resolve(scripts, 'build-cr-listen.mjs')
      writeFileSync(postinstall, '// initial install script\n')
      put(manifestPath, manifest)
      put(lockPath, lock)
      const original = key()
      expect(original).toMatch(/^key=.+[a-f0-9]{64}$/)
      put(manifestPath, { ...manifest, version: '1.2.4' })
      put(lockPath, { ...lock, version: '1.2.4', packages: { ...lock.packages, '': { ...manifest, version: '1.2.4' } } })
      expect(key()).toBe(original)
      expect(key('image-b')).not.toBe(original)
      expect(key('image-a', '20261123.2')).not.toBe(original)
      put(manifestPath, { ...manifest, dependencies: { alpha: '2.0.0' } })
      expect(key()).not.toBe(original)
      put(manifestPath, manifest)
      writeFileSync(postinstall, '// changed install script\n')
      expect(key()).not.toBe(original)
      writeFileSync(postinstall, '// initial install script\n')
      writeFileSync(resolve(cwd, '.npmrc'), 'legacy-peer-deps=true\n')
      expect(key()).not.toBe(original)
    } finally {
      rmSync(cwd, { recursive: true, force: true })
    }
  })
})
