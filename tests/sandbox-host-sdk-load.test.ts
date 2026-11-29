import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * THE E2B SDK LOADS IN ELECTRON'S OWN NODE (found on Solis 2026-11-29). `e2b`
 * has no `exports` map, so a bare `import('e2b')` lands on its CommonJS main,
 * which `require`s the ES-only `chalk` and throws under Electron 33 (Node 20).
 * The loader must name the ES build, and that build must load there.
 */
const ROOT = path.join(__dirname, '..')
const electron = (() => {
  const mac = path.join(ROOT, 'node_modules/electron/dist/Electron.app/Contents/MacOS/Electron')
  const linux = path.join(ROOT, 'node_modules/electron/dist/electron')
  return existsSync(mac) ? mac : existsSync(linux) ? linux : null
})()

describe('the sandbox host loads the E2B SDK', () => {
  it('names the ES build, not the bare package', () => {
    const source = readFileSync(path.join(ROOT, 'src/main/sandbox-host/sdk.ts'), 'utf8')
    expect(source).toMatch(/import\('e2b\/dist\/index\.mjs'\)/)
    expect(source).not.toMatch(/import\('e2b'\)/)
  })

  it.skipIf(electron === null)('and that build loads under Electron’s Node', () => {
    const out = execFileSync(electron as string, ['-e', "import('e2b/dist/index.mjs').then((m) => process.stdout.write(typeof m.Sandbox.create))"], {
      cwd: ROOT,
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
      encoding: 'utf8',
      timeout: 30000
    })
    expect(out).toBe('function')
  })
})
