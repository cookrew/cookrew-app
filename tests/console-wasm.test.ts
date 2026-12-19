// scripts/console-wasm.mjs: a MyGo web build made into console.cookrew.dev's files.
// Fed a stand-in build (a valid Wasm header and 9 MiB after it), it must split the
// module into content-named parts a static host accepts, pin every script, keep the
// policy's one addition to Wasm, and say the version it was given.
import { spawnSync } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

const SCRIPT = path.resolve('scripts/console-wasm.mjs')
const MiB = 1024 * 1024
let dirs: string[] = []
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

function standIn(): { input: string; module: Buffer } {
  const input = mkdtempSync(path.join(tmpdir(), 'console-wasm-in-'))
  dirs.push(input)
  const module = Buffer.concat([Buffer.from('0061736d01000000', 'hex'), randomBytes(9 * MiB)])
  writeFileSync(path.join(input, 'cookrew.0123456789ab.wasm'), module)
  writeFileSync(path.join(input, 'wasm_exec.js'), 'globalThis.Go = class {}\n')
  writeFileSync(
    path.join(input, 'index.html'),
    `<!doctype html><html><head><link rel="icon" href="icon.png" /></head><body>
    <script src="wasm_exec.js"></script>
    <script>
      const go = new Go()
      WebAssembly.instantiateStreaming(fetch("cookrew.0123456789ab.wasm"), go.importObject).then((r) => go.run(r.instance))
    </script>
  </body></html>`
  )
  return { input, module }
}

function build(input: string, env: Record<string, string> = {}) {
  const out = path.join(mkdtempSync(path.join(tmpdir(), 'console-wasm-out-')), 'console')
  dirs.push(path.dirname(out))
  const run = spawnSync('node', [SCRIPT, input, out], {
    encoding: 'utf8',
    env: { PATH: process.env.PATH ?? '', COOKREW_CONSOLE_VERSION: '0.7.2', ...env }
  })
  return { out, run }
}

describe('the Wasm console deploy', () => {
  it('splits the module into content-named parts the host accepts, in order', () => {
    const { input, module } = standIn()
    const { out, run } = build(input)
    expect(run.status, run.stderr).toBe(0)
    const parts = readdirSync(path.join(out, 'assets/wasm')).sort()
    expect(parts.length).toBe(2)
    const html = readFileSync(path.join(out, 'index.html'), 'utf8')
    const boot = readFileSync(path.join(out, /src="\/(assets\/console-boot\.[0-9a-f]{64}\.js)"/.exec(html)![1]), 'utf8')
    const urls: string[] = JSON.parse(/const urls = (\[[^\]]*\])/.exec(boot)![1])
    const bytes = urls.map((u) => readFileSync(path.join(out, u)))
    for (const [i, b] of bytes.entries()) {
      expect(b.length).toBeLessThanOrEqual(25 * MiB)
      expect(urls[i]).toContain(createHash('sha256').update(b).digest('hex'))
    }
    expect(Buffer.concat(bytes).equals(module)).toBe(true)
    expect(readdirSync(out).some((f) => f.endsWith('.wasm'))).toBe(false)
  })

  it('is the console, pinned, with the version it was given', () => {
    const { input } = standIn()
    const { out, run } = build(input, {
      COOKREW_API_ORIGIN: 'https://api.example.dev',
      COOKREW_AUTH_ORIGIN: 'https://auth.example.dev',
      COOKREW_RELAY_ORIGINS: 'https://relay-a.example.dev'
    })
    expect(run.status, run.stderr).toBe(0)
    const html = readFileSync(path.join(out, 'index.html'), 'utf8')
    expect(html).toContain('<meta name="cookrew-mode" content="console" />')
    expect(html).toContain('content="https://api.example.dev"')
    expect(html).toContain('content="https://auth.example.dev"')
    expect(html).toContain('content="https://relay-a.example.dev"')
    expect(html).not.toMatch(/<script>/)
    const scripts = [...html.matchAll(/<script [^>]*>/g)].map(([tag]) => tag)
    // wasm_exec and the boot; the replica bundle is not on the first load, but named and pinned for later.
    expect(scripts.length).toBe(2)
    for (const tag of scripts) expect(tag).toMatch(/integrity="sha384-/)
    expect(scripts.join('')).not.toContain('replica')
    expect(html).toMatch(/<meta name="cookrew-replica" content="\/assets\/replica\.[0-9a-f]+\.js" data-integrity="sha384-[A-Za-z0-9+/=]+" \/>/)
    const build_ = /name="cookrew-build" content="([^"]+)"/.exec(html)![1]
    expect(JSON.parse(readFileSync(path.join(out, 'version.json'), 'utf8'))).toEqual({ version: '0.7.2', build: build_ })
    const headers = readFileSync(path.join(out, '_headers'), 'utf8')
    expect(headers).toContain("script-src 'self' 'wasm-unsafe-eval';")
    expect(headers).not.toContain("'unsafe-eval'")
    expect(headers).toMatch(/\/assets\/\*\n  Cache-Control: public, max-age=31536000, immutable/)
    for (const p of ['/sw.js', '/version.json', '/', '/index.html']) expect(headers).toContain(`\n${p}\n  Cache-Control: no-cache`)
    const sw = readFileSync(path.join(out, 'sw.js'), 'utf8')
    expect(sw).toContain('self.skipWaiting()')
    expect(sw).toContain("startsWith('/assets/wasm/')) return")
    expect(sw).toContain('0.7.2-wasm-' + build_)
  })

  it('refuses a missing version and a machine page outside a local build', () => {
    const { input } = standIn()
    expect(build(input, { COOKREW_CONSOLE_VERSION: '' }).run.status).not.toBe(0)
    expect(build(input, { COOKREW_CONSOLE_PAGE: 'machine' }).run.status).not.toBe(0)
  })
})
