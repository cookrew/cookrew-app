import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { checkWindowsFolder, isGoBinary, peArch } from '../scripts/check-mygo-windows.mjs'

/**
 * THE WINDOWS MYGO BUILD (0.8.0, W6): electron-builder's win-unpacked with Electron taken out
 * and the MyGo app and a plain node.exe put in (scripts/mygo-graft-windows.cjs), checked by
 * scripts/check-mygo-windows.mjs. The real build and install run on windows-2022
 * (.github/workflows/native-windows.yml · package).
 */

const require = createRequire(import.meta.url)
const yaml = require('js-yaml') as { load(text: string): unknown }
const { graftWindows, mygoFiles } = require('../scripts/mygo-graft-windows.cjs') as {
  graftWindows: (dir: string, mygo: { dir: string; files: string[] }, node: { exe: string; license: string }, arch: string, version: string) => void
  mygoFiles: (dir: string) => string[]
}
const { graftMyGoWindows } = require('../scripts/mygo-graft-windows.cjs') as { graftMyGoWindows: (context: unknown) => Promise<void> }
const runtime = require('../scripts/node-runtime.cjs') as { SHA256: Record<string, string>; NODE_EXE_SHA256: Record<string, string> }

/** A PE header for x64 (0x8664) or arm64 (0xaa64), then what follows. */
const pe = (machine: number, rest = ''): Buffer => {
  const h = Buffer.alloc(0x100)
  h.write('MZ', 0, 'latin1')
  h.writeUInt32LE(0x80, 0x3c)
  h.write('PE\0\0', 0x80, 'latin1')
  h.writeUInt16LE(machine, 0x84)
  return Buffer.concat([h, Buffer.from(rest, 'latin1')])
}
const X64 = 0x8664
const ARM64 = 0xaa64
const GO = '\xff Go buildinf:'

const put = (file: string, data: string | Buffer = ''): void => {
  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(file, data)
}

let dir = ''
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'mygo-win-'))
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

/** Every file under dir, by its path in it. */
const filesIn = (dir: string): string[] =>
  (readdirSync(dir, { recursive: true, withFileTypes: true }))
    .filter((e) => e.isFile())
    .map((e) => path.relative(dir, path.join(e.parentPath, e.name)).split(path.sep).join('/'))
    .sort()

/** What electron-builder packs for --win with asar off. */
function packed(version = '0.8.0'): string {
  const out = path.join(dir, 'win-unpacked')
  for (const f of ['Cookrew.exe', 'resources.pak', 'chrome_100_percent.pak', 'icudtl.dat', 'ffmpeg.dll', 'libEGL.dll', 'v8_context_snapshot.bin', 'LICENSES.chromium.html']) put(path.join(out, f), 'electron')
  put(path.join(out, 'locales', 'en-US.pak'), 'electron')
  put(path.join(out, 'resources', 'app', 'out', 'daemon', 'index.js'), '// cookrewd')
  put(path.join(out, 'resources', 'app', 'package.json'), JSON.stringify({ name: 'cookrew', version }))
  const pty = path.join(out, 'resources', 'app', 'node_modules', 'node-pty')
  put(path.join(pty, 'build', 'Release', 'pty.node'), pe(X64))
  put(path.join(pty, 'bin', 'win32-x64-130', 'node-pty.node'), 'electron-rebuild copy')
  put(path.join(pty, 'prebuilds', 'darwin-arm64', 'pty.node'), 'mac')
  put(path.join(pty, 'prebuilds', 'win32-x64', 'pty.node'), pe(X64))
  put(path.join(pty, 'prebuilds', 'win32-arm64', 'pty.node'), pe(ARM64))
  for (const f of ['conpty.node', 'winpty.dll', 'winpty-agent.exe']) put(path.join(pty, 'build', 'Release', f), pe(X64))
  put(path.join(pty, 'prebuilds', 'win32-x64', 'conpty', 'conpty.dll'), pe(X64))
  // What npm's package and a rebuild leave beside what the loader reads.
  for (const f of ['src/unixTerminal.ts', 'deps/winpty/README.md', 'third_party/conpty/OpenConsole.exe', 'lib/unixTerminal.test.js', 'build/Release/conpty.iobj', 'build/Makefile']) put(path.join(pty, f), 'not loaded')
  for (const f of ['package.json', 'LICENSE', 'lib/index.js', 'lib/worker/conoutSocketWorker.js']) put(path.join(pty, f), 'kept')
  put(path.join(out, 'resources', 'app', 'node_modules', 'node-addon-api', 'napi.h'), 'a header')
  put(path.join(out, 'resources', 'cli', 'cookrew.cmd'), '@echo off')
  return out
}

/** What `go tool mygo build -platform windows/amd64` writes. */
function mygoBuild(files = ['Cookrew.exe', 'ghostty-vt.dll', 'icon.png']): { dir: string; files: string[] } {
  const out = path.join(dir, 'mygo', 'windows-amd64')
  put(path.join(out, 'Cookrew.exe'), pe(X64, GO))
  put(path.join(out, 'ghostty-vt.dll'), pe(X64))
  put(path.join(out, 'icon.png'), 'png')
  put(path.join(out, '.mygo-files'), files.join('\r\n') + '\r\n')
  return { dir: out, files: mygoFiles(out) }
}

/** A stand-in node.exe and its license (the pinned bytes are checked separately below). */
const node = (): { exe: string; license: string } => {
  put(path.join(dir, 'node', 'node.exe'), pe(X64, 'node'))
  put(path.join(dir, 'node', 'LICENSE'), 'Node.js is licensed')
  return { exe: path.join(dir, 'node', 'node.exe'), license: path.join(dir, 'node', 'LICENSE') }
}

describe('mygo-graft-windows: the folder', () => {
  it('leaves only the MyGo app, node.exe as cookrewd.exe, its license and resources — no Electron', () => {
    const out = packed()
    graftWindows(out, mygoBuild(), node(), 'x64', '0.8.0')
    expect(readdirSync(out).sort()).toEqual(['Cookrew.exe', 'LICENSE.node.txt', 'cookrewd.exe', 'ghostty-vt.dll', 'icon.png', 'resources'])
    expect(isGoBinary(readFileSync(path.join(out, 'Cookrew.exe')))).toBe(true)
    expect(readFileSync(path.join(out, 'cookrewd.exe'), 'latin1')).toContain('node')
    expect(existsSync(path.join(out, 'resources', 'cli', 'cookrew.cmd'))).toBe(true)
    expect(filesIn(path.join(out, 'resources', 'app', 'node_modules'))).toEqual(
      ['LICENSE', 'build/Release/conpty.node', 'build/Release/pty.node', 'build/Release/winpty-agent.exe', 'build/Release/winpty.dll', 'lib/index.js', 'lib/worker/conoutSocketWorker.js', 'package.json'].map((f) => `node-pty/${f}`)
    )
  })

  it('without a build of node-pty, keeps this system\'s prebuild and no debug symbols', () => {
    const out = packed()
    const pty = path.join(out, 'resources', 'app', 'node_modules', 'node-pty')
    rmSync(path.join(pty, 'build'), { recursive: true })
    put(path.join(pty, 'prebuilds', 'win32-x64', 'pty.pdb'), 'symbols')
    graftWindows(out, mygoBuild(), node(), 'x64', '0.8.0')
    expect(filesIn(path.join(pty, 'prebuilds'))).toEqual(['win32-x64/conpty/conpty.dll', 'win32-x64/pty.node'])
  })

  it('refuses an asar pack, a folder of another version, and a second graft', () => {
    const asar = packed()
    rmSync(path.join(asar, 'resources', 'app'), { recursive: true })
    put(path.join(asar, 'resources', 'app.asar'), 'asar')
    expect(() => graftWindows(asar, mygoBuild(), node(), 'x64', '0.8.0')).toThrow(/-c\.win\.asar=false/)
    expect(existsSync(path.join(asar, 'resources.pak'))).toBe(true)
    rmSync(path.join(dir, 'win-unpacked'), { recursive: true })
    const old = packed('0.7.24')
    expect(() => graftWindows(old, mygoBuild(), node(), 'x64', '0.8.0')).toThrow(/cookrew@0\.7\.24.*cookrew@0\.8\.0/)
    rmSync(path.join(dir, 'win-unpacked'), { recursive: true })
    const twice = packed()
    graftWindows(twice, mygoBuild(), node(), 'x64', '0.8.0')
    expect(() => graftWindows(twice, mygoBuild(), node(), 'x64', '0.8.0')).toThrow(/grafted twice/)
  })

  it("takes MyGo's own list of its files, and refuses one that would clash", () => {
    expect(() => mygoBuild(['ghostty-vt.dll'])).toThrow(/made no Cookrew\.exe/)
    expect(() => mygoBuild(['Cookrew.exe', 'cookrewd.exe'])).toThrow(/keeps for itself/)
    expect(() => mygoBuild(['Cookrew.exe', 'resources'])).toThrow(/keeps for itself/)
  })

  it('does nothing without COOKREW_MYGO_WINDOWS=1: dist:win:electron is the Electron app as before', async () => {
    const was = process.env.COOKREW_MYGO_WINDOWS
    delete process.env.COOKREW_MYGO_WINDOWS
    try {
      const out = packed()
      await graftMyGoWindows({ appOutDir: out })
      expect(existsSync(path.join(out, 'resources.pak'))).toBe(true)
      expect(existsSync(path.join(out, 'cookrewd.exe'))).toBe(false)
    } finally {
      if (was !== undefined) process.env.COOKREW_MYGO_WINDOWS = was
    }
  })
})

describe('check-mygo-windows', () => {
  it('reads the arch a PE file is for', () => {
    expect(peArch(pe(X64))).toBe('x64')
    expect(peArch(pe(ARM64))).toBe('arm64')
    expect(peArch(pe(0x14c))).toBe('other')
    expect(peArch(Buffer.from('#!/bin/sh\n'))).toBeNull()
  })

  it('passes the grafted folder (but the stand-in node.exe), and names what breaks it', () => {
    const out = packed()
    graftWindows(out, mygoBuild(), node(), 'x64', '0.8.0')
    const failed = (version = '0.8.0'): string[] => checkWindowsFolder(out, { arch: 'x64', version }).filter((r) => !r.ok).map((r) => r.what)
    // The stand-in is not the pinned node.exe: that check holds the real build to its bytes.
    expect(failed()).toEqual([expect.stringMatching(/^cookrewd\.exe is node\.exe 24\.19\.0 win-x64/)])
    expect(failed('0.8.1')).toContain('resources\\app\\package.json says cookrew@0.8.1 (the app reads its version there)')
    put(path.join(out, 'resources.pak'), 'electron')
    expect(failed()).toContain('no Electron in the folder')
    put(path.join(out, 'Cookrew.exe'), pe(ARM64, GO))
    expect(failed()).toContain('Cookrew.exe is a PE for x64')
  })

  it('checks the Electron folder fails, as it should', () => {
    const results = checkWindowsFolder(packed(), { arch: 'x64', version: '0.8.0' })
    const failed = results.filter((r) => !r.ok).map((r) => r.what)
    expect(failed).toContain('no Electron in the folder')
    expect(failed).toContain('Cookrew.exe is the MyGo app (a Go executable), not Electron')
  })
})

describe('node-runtime: the Windows node', () => {
  it("pins nodejs.org's sha256 for both zips, and node.exe's own bytes", () => {
    for (const id of ['win-x64', 'win-arm64']) {
      expect(runtime.SHA256[id]).toMatch(/^[0-9a-f]{64}$/)
      expect(runtime.NODE_EXE_SHA256[id]).toMatch(/^[0-9a-f]{64}$/)
    }
  })
})

describe('package.json', () => {
  it('dist:win builds the MyGo app, and there is no Electron one (it went with the React renderer)', () => {
    const scripts = (JSON.parse(readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8')) as { scripts: Record<string, string> }).scripts
    expect(scripts['dist:win']).toBe('node scripts/dist-windows-mygo.mjs')
    expect(scripts['dist:win:electron']).toBeUndefined()
    const dist = readFileSync(path.join(__dirname, '..', 'scripts', 'dist-windows-mygo.mjs'), 'utf8')
    expect(dist).toContain("COOKREW_MYGO_WINDOWS: '1'")
    expect(dist).toContain('-c.win.asar=false')
    expect(dist).toContain('-c.nsis.include=resources/nsis/mygo-uninstall.nsh')
  })
})

describe('release.yml: the Windows download is the MyGo app', () => {
  type Step = { name?: string; if?: string; uses?: string; run?: string }
  const jobs = (yaml.load(readFileSync(path.join(__dirname, '..', '.github', 'workflows', 'release.yml'), 'utf8')) as { jobs: Record<string, { steps: Step[] }> }).jobs

  it('sets Go up on the Windows leg, builds dist:win there, and checks the folder before it uploads', () => {
    const steps = jobs.build.steps
    const go = steps.find((s) => s.uses?.startsWith('actions/setup-go'))
    expect(go?.if).toContain("runner.os == 'Windows'")
    const check = steps.findIndex((s) => s.run?.includes('scripts/check-mygo-windows.mjs release/win-unpacked'))
    expect(check).toBeGreaterThan(-1)
    expect(steps[check].if).toBe("runner.os == 'Windows'")
    expect(steps.findIndex((s) => s.uses?.startsWith('actions/upload-artifact'))).toBeGreaterThan(check)
  })
})
