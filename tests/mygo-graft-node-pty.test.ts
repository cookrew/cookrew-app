// ONE NODE-PTY, WHICHEVER RUNNER BUILT THE MAC APP. The runner compiles it for its own arch
// only, so an Intel-built arm64 app carried a pty.node that no arm64 runner had ever loaded.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

const { pruneApp } = createRequire(import.meta.url)('../scripts/mygo-graft.cjs') as { pruneApp: (app: string, arch: string) => void }

describe('mygo-graft: node-pty', () => {
  const made: string[] = []
  afterEach(() => made.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })))
  /** Resources/app as electron-builder packs it, with these copies of the native files. */
  const packed = (...dirs: string[]): string => {
    const app = mkdtempSync(path.join(tmpdir(), 'graft-pty-'))
    made.push(app)
    for (const dir of dirs) {
      const at = path.join(app, 'node_modules', 'node-pty', dir)
      mkdirSync(at, { recursive: true })
      for (const file of ['pty.node', 'spawn-helper']) writeFileSync(path.join(at, file), dir, { mode: 0o644 })
    }
    return app
  }
  const at = (app: string, ...rest: string[]): string => path.join(app, 'node_modules', 'node-pty', ...rest)

  it.each(['arm64', 'x64'])('is npm’s prebuild of the %s app, not what the runner compiled', (arch) => {
    const app = packed('build/Release', 'prebuilds/darwin-arm64', 'prebuilds/darwin-x64')
    pruneApp(app, arch)
    expect(existsSync(at(app, 'build'))).toBe(false)
    expect(readFileSync(at(app, 'prebuilds', `darwin-${arch}`, 'pty.node'), 'utf8')).toBe(`prebuilds/darwin-${arch}`)
    expect(existsSync(at(app, 'prebuilds', `darwin-${arch === 'x64' ? 'arm64' : 'x64'}`))).toBe(false)
    if (process.platform !== 'win32') expect(statSync(at(app, 'prebuilds', `darwin-${arch}`, 'spawn-helper')).mode & 0o111).not.toBe(0)
  })

  it('is the compiled one when npm ships none', () => {
    const app = packed('build/Release')
    pruneApp(app, 'arm64')
    expect(existsSync(at(app, 'build', 'Release', 'pty.node'))).toBe(true)
  })
})
