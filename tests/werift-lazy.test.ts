// werift, and the X.509 library under it, took 30 ms of every start of the daemon to load
// (2026-12-26), for calls a start does not answer. It is loaded by the first offer now
// (src/main/werift-lazy.ts). One static import of its values anywhere in the daemon loads it at
// the start again, so that is what is held here: in the sources, and in a bundle made as the
// daemon's is.
import { build } from 'esbuild'
import { mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { describe, expect, it } from 'vitest'
import { werift } from '../src/main/werift-lazy'

const root = path.join(__dirname, '..')

/** Every TypeScript source under a directory. */
function sourcesUnder(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const file = path.join(dir, name)
    if (statSync(file).isDirectory()) return sourcesUnder(file)
    return name.endsWith('.ts') && !name.endsWith('.d.ts') ? [file] : []
  })
}

/** The address of a bundle of `entry` made as the daemon's is, with a werift that says when its module ran. */
async function bundled(entry: string): Promise<string> {
  const result = await build({
    stdin: { contents: entry, resolveDir: root, loader: 'ts' },
    bundle: true,
    write: false,
    platform: 'node',
    format: 'esm',
    target: 'node20',
    minifyWhitespace: true,
    minifySyntax: true,
    logLevel: 'silent',
    plugins: [
      {
        name: 'werift-that-tells',
        setup(b) {
          b.onResolve({ filter: /^werift$/ }, () => ({ path: 'werift', namespace: 'tells' }))
          b.onLoad({ filter: /.*/, namespace: 'tells' }, () => ({
            contents:
              'globalThis.__weriftRan = (globalThis.__weriftRan ?? 0) + 1\n' +
              'export class RTCPeerConnection {}\nexport class Message {}\nexport const classes = {}\nexport const methods = {}\n',
            loader: 'js'
          }))
        }
      }
    ]
  })
  const file = path.join(mkdtempSync(path.join(tmpdir(), 'cookrew-werift~1-lazy-')), 'bundle.mjs')
  writeFileSync(file, result.outputFiles[0].text)
  return importable(file)
}

/**
 * The address a bundle in the temp directory is imported by. Node writes the tilde of a file URL as %7E, and the
 * test runner's loader takes that for the name and finds no file. A Windows runner's temp directory is a short
 * name with a tilde (RUNNER~1), so both bundle tests failed on every Windows run. The folder made above has a
 * tilde in its name: this is held on every platform.
 */
const importable = (file: string): string => pathToFileURL(file).href.replace(/%7E/gi, '~')

const ran = (): number => (globalThis as { __weriftRan?: number }).__weriftRan ?? 0

describe('werift is loaded by the first call that needs it', () => {
  it('no source of the daemon imports its values where a start would load them', () => {
    const offenders = sourcesUnder(path.join(root, 'src')).flatMap((file) => {
      const text = readFileSync(file, 'utf8')
      const lines = text.split('\n').filter((line) => /from\s+['"]werift['"]|require\(\s*['"]werift['"]\s*\)/.test(line))
      return lines.filter((line) => !/^\s*import type\s/.test(line)).map((line) => `${path.relative(root, file)}: ${line.trim()}`)
    })
    expect(offenders).toEqual([])
    // The two that use it ask the one loader.
    for (const user of ['src/main/rtc-peer.ts', 'src/main/rtc-turn-release.ts']) {
      expect(readFileSync(path.join(root, user), 'utf8'), user).toMatch(/await werift\(\)/)
    }
  })

  it('a bundle of the peer does not run werift as it loads, and runs it once when a call asks', async () => {
    const before = ran()
    const address = await bundled("export { createRtcHost } from './src/main/rtc-peer'\nexport { releaseTurnAllocations } from './src/main/rtc-turn-release'\nexport { werift } from './src/main/werift-lazy'\n")
    const loaded = (await import(address)) as { createRtcHost: unknown; werift: () => Promise<{ RTCPeerConnection: unknown }> }
    expect(typeof loaded.createRtcHost).toBe('function')
    expect(ran()).toBe(before)
    const first = await loaded.werift()
    expect(typeof first.RTCPeerConnection).toBe('function')
    expect(ran()).toBe(before + 1)
    await loaded.werift()
    expect(ran()).toBe(before + 1)
  }, 60_000)

  it('the same bundle with one static import of its values runs it as it loads: what the first test guards against', async () => {
    const before = ran()
    const address = await bundled("import { RTCPeerConnection } from 'werift'\nexport const peer = RTCPeerConnection\nexport { createRtcHost } from './src/main/rtc-peer'\n")
    await import(address)
    expect(ran()).toBe(before + 1)
  }, 60_000)

  it('gives the real library, and the same loading to everyone', async () => {
    const loading = werift()
    expect(werift()).toBe(loading)
    const lib = await loading
    expect(typeof lib.RTCPeerConnection).toBe('function')
    expect(typeof lib.Message).toBe('function')
    expect(lib.methods.REFRESH).toBeDefined()
    expect(lib.classes.REQUEST).toBeDefined()
  })
})
