import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { checkArchiveSize, checkLinuxFolder, elfArch, glibcNeeded, isGoBinary, LINUX_ARCHIVE_BUDGET_MIB, LINUX_GLIBC_FLOOR, TEMPLATE_BASE } from '../scripts/check-mygo-linux.mjs'
import { cookrewKind, mygoProblems, unpackCookrew } from '../sandbox/template/cookrew-folder.mjs'
import { expectExecutable, HAS_POSIX_MODES } from './support/file-mode'

/**
 * THE LINUX MYGO BUILD (dist-linux-mygo.mjs): electron-builder's linux-unpacked with
 * Electron taken out and the MyGo app and a plain node put in (mygo-graft-linux.cjs),
 * checked (check-mygo-linux.mjs), and the folder a sandbox template installs at
 * /opt/cookrew (sandbox/template/start.sh runs it).
 *
 * Packaging for Linux happens on Linux (and these folders are built here on the Mac
 * too); the windows-2022 leg runs only the parts that read no file modes.
 */

const require = createRequire(import.meta.url)
const yaml = require('js-yaml') as { load(text: string): unknown }
const { graftLinux, mygoFiles } = require('../scripts/mygo-graft-linux.cjs') as {
  graftLinux: (appOutDir: string, mygo: { dir: string; files: string[] }, node: string) => void
  mygoFiles: (dir: string) => string[]
}
const runtime = require('../scripts/node-runtime.cjs') as {
  SHA256: Record<string, string>
  OWN_SHA256: Record<string, string>
  sourceOf: (arch: string, platform?: string) => { want: string; from: string; dir: string }
  nodeFor: (arch: string, platform?: string) => string
}

/** An ELF header for x86-64 (0x3e) or AArch64 (0xb7), then what follows. */
const elf = (machine: number, rest = ''): Buffer => {
  const h = Buffer.alloc(64)
  h.write('\x7fELF', 0, 'latin1')
  h[4] = 2 // 64-bit
  h[5] = 1 // little-endian
  h.writeUInt16LE(2, 16) // ET_EXEC
  h.writeUInt16LE(machine, 18)
  return Buffer.concat([h, Buffer.from(rest, 'latin1')])
}
const X64 = 0x3e
const ARM64 = 0xb7
const GO = '\xff Go buildinf:'

const put = (file: string, data: string | Buffer = '', mode?: number): void => {
  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(file, data)
  if (mode !== undefined) chmodSync(file, mode)
}

let dir = ''
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'mygo-linux-'))
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

/** Every file under dir, by its path in it. */
const filesIn = (dir: string): string[] =>
  (readdirSync(dir, { recursive: true, withFileTypes: true }))
    .filter((e) => e.isFile())
    .map((e) => path.relative(dir, path.join(e.parentPath, e.name)).split(path.sep).join('/'))
    .sort()

/** What electron-builder packs for `--linux dir` with asar off. */
function packed(): string {
  const out = path.join(dir, 'linux-unpacked')
  for (const f of ['cookrew', 'chrome-sandbox', 'chrome_crashpad_handler', 'resources.pak', 'libffmpeg.so', 'icudtl.dat', 'LICENSES.chromium.html']) put(path.join(out, f), 'electron')
  put(path.join(out, 'locales', 'en-US.pak'), 'electron')
  put(path.join(out, 'resources', 'app', 'out', 'daemon', 'index.js'), '// cookrewd')
  put(path.join(out, 'resources', 'app', 'package.json'), '{}')
  const pty = path.join(out, 'resources', 'app', 'node_modules', 'node-pty')
  put(path.join(pty, 'build', 'Release', 'pty.node'), elf(X64))
  put(path.join(pty, 'bin', 'linux-x64-130', 'node-pty.node'), 'electron-rebuild copy')
  put(path.join(pty, 'prebuilds', 'darwin-arm64', 'pty.node'), 'mac')
  put(path.join(pty, 'prebuilds', 'win32-x64', 'pty.node'), 'windows')
  // What npm's package and a rebuild leave beside what the loader reads.
  for (const f of ['src/unixTerminal.ts', 'deps/winpty/README.md', 'third_party/conpty/OpenConsole.exe', 'lib/unixTerminal.test.js', 'build/Release/conpty.iobj', 'build/Makefile']) put(path.join(pty, f), 'not loaded')
  for (const f of ['package.json', 'LICENSE', 'lib/index.js', 'lib/worker/conoutSocketWorker.js']) put(path.join(pty, f), 'kept')
  put(path.join(out, 'resources', 'app', 'node_modules', 'node-addon-api', 'napi.h'), 'a header')
  put(path.join(out, 'resources', 'cli', 'cookrew'), '#!/bin/sh')
  put(path.join(out, 'resources', 'orch-line.mjs'), '')
  return out
}

/** What `go tool mygo build -platform linux/amd64` writes. */
function mygoBuild(files = ['cookrew', 'cookrew.desktop', 'icon.png', 'libghostty-vt.so']): { dir: string; files: string[] } {
  const out = path.join(dir, 'mygo', 'linux-amd64')
  put(path.join(out, 'cookrew'), elf(X64, GO))
  put(path.join(out, 'cookrew.desktop'), '[Desktop Entry]')
  put(path.join(out, 'icon.png'), 'png')
  put(path.join(out, 'libghostty-vt.so'), elf(X64))
  put(path.join(out, 'cookrew_0.7.7_amd64.deb'), 'not shipped')
  put(path.join(out, '.mygo-files'), files.join('\n') + '\n')
  return { dir: out, files: mygoFiles(out) }
}

const node = (): string => {
  const file = path.join(dir, 'node')
  put(file, elf(X64, 'node'))
  return file
}

describe.skipIf(!HAS_POSIX_MODES)('mygo-graft-linux: the folder', () => {
  it('leaves only the MyGo app, its node and resources/ — no Electron', () => {
    const out = packed()
    graftLinux(out, mygoBuild(), node())
    expect(readdirSync(out).sort()).toEqual(['cookrew', 'cookrew.desktop', 'cookrewd', 'icon.png', 'libghostty-vt.so', 'resources'])
    expect(readFileSync(path.join(out, 'cookrew')).includes(Buffer.from(GO, 'latin1'))).toBe(true)
    expect(readFileSync(path.join(out, 'cookrewd'), 'latin1')).toContain('node')
    expectExecutable(path.join(out, 'cookrew'))
    expectExecutable(path.join(out, 'cookrewd'))
    // What the daemon reads at process.resourcesPath stays where it was.
    expect(existsSync(path.join(out, 'resources', 'cli', 'cookrew'))).toBe(true)
    expect(existsSync(path.join(out, 'resources', 'orch-line.mjs'))).toBe(true)
    // node-pty: its loader, and one copy of this system's native file.
    expect(filesIn(path.join(out, 'resources', 'app', 'node_modules'))).toEqual(
      ['LICENSE', 'build/Release/pty.node', 'lib/index.js', 'lib/worker/conoutSocketWorker.js', 'package.json'].map((f) => `node-pty/${f}`)
    )
  })

  it('refuses an asar pack: a plain node reads none', () => {
    const out = packed()
    rmSync(path.join(out, 'resources', 'app'), { recursive: true })
    put(path.join(out, 'resources', 'app.asar'), 'asar')
    expect(() => graftLinux(out, mygoBuild(), node())).toThrow(/-c\.linux\.asar=false/)
    // Nothing was taken out before the refusal.
    expect(existsSync(path.join(out, 'chrome-sandbox'))).toBe(true)
  })

  it('refuses to graft twice', () => {
    const out = packed()
    graftLinux(out, mygoBuild(), node())
    expect(() => graftLinux(out, mygoBuild(), node())).toThrow(/grafted twice/)
  })

  it("takes MyGo's own list of its files, and refuses one that would clash", () => {
    expect(mygoBuild().files).not.toContain('cookrew_0.7.7_amd64.deb')
    expect(() => mygoBuild(['cookrew.desktop'])).toThrow(/made no cookrew/)
    expect(() => mygoBuild(['cookrew', 'resources'])).toThrow(/keeps for itself/)
    expect(() => mygoBuild(['cookrew', 'cookrewd'])).toThrow(/keeps for itself/)
  })
})

describe('check-mygo-linux', () => {
  it('reads the arch an ELF file is for', () => {
    expect(elfArch(elf(X64))).toBe('x64')
    expect(elfArch(elf(ARM64))).toBe('arm64')
    expect(elfArch(elf(0x28))).toBe('other')
    expect(elfArch(Buffer.from('#!/bin/sh\nexec electron "$@"\n'))).toBeNull()
    expect(isGoBinary(elf(X64, GO))).toBe(true)
    expect(isGoBinary(elf(X64, 'Electron'))).toBe(false)
  })

  it.skipIf(!HAS_POSIX_MODES)('passes the grafted folder, and names what breaks it', () => {
    const out = packed()
    graftLinux(out, mygoBuild(), node())
    const failed = (): string[] => checkLinuxFolder(out, { arch: 'x64' }).filter((r) => !r.ok).map((r) => r.what)
    expect(failed()).toEqual([])
    put(path.join(out, 'chrome-sandbox'), 'electron')
    expect(failed()).toEqual(['no Electron in the folder'])
    rmSync(path.join(out, 'chrome-sandbox'))
    put(path.join(out, 'cookrew'), elf(ARM64, GO), 0o755)
    expect(failed()).toEqual(['cookrew is an ELF executable for x64'])
    put(path.join(out, 'cookrew'), elf(X64, 'Electron'), 0o755)
    expect(failed()).toEqual(['cookrew is the MyGo app (a Go executable), not Electron'])
    put(path.join(out, 'cookrew'), elf(X64, GO), 0o755)
    rmSync(path.join(out, 'resources', 'app', 'out'), { recursive: true })
    expect(failed()).toEqual(['resources/app holds out/daemon/index.js'])
  })

  it.skipIf(!HAS_POSIX_MODES)('asks cookrewd what it is, where it can run', () => {
    const out = packed()
    graftLinux(out, mygoBuild(), node())
    const electron = checkLinuxFolder(out, { arch: 'x64', run: (_bin, args) => (args[0] === '-p' ? JSON.stringify({ node: 'v42.0.0', electron: '42.11.18' }) : '') })
    expect(electron.filter((r) => !r.ok).map((r) => r.what)).toEqual([expect.stringMatching(/^cookrewd is node v\d+/)])
  })

  // 12-07: v0.7.14's archive was built on ubuntu-latest = Ubuntu 26.04 (glibc 2.42); its
  // node-pty asked for GLIBC_2.42, so on the template's ubuntu:24.04 (2.39) cookrewd died
  // at start. The check loaded node-pty on the runner itself, where it worked.
  it('reads the newest glibc a native file asks for', () => {
    expect(glibcNeeded(elf(X64, '\0GLIBC_2.2.5\0GLIBC_2.34\0GLIBC_2.42\0GLIBC_2.4\0'))).toBe('2.42')
    expect(glibcNeeded(elf(X64, '\0GLIBC_2.17\0'))).toBe('2.17')
    expect(glibcNeeded(elf(X64, 'no versions here'))).toBeNull()
  })

  it.skipIf(!HAS_POSIX_MODES)('refuses a native file that needs a newer glibc than the sandbox template has', () => {
    const out = packed()
    graftLinux(out, mygoBuild(), node())
    const failed = (): string[] => checkLinuxFolder(out, { arch: 'x64' }).filter((r) => !r.ok).map((r) => r.what)
    const pty = path.join(out, 'resources', 'app', 'node_modules', 'node-pty', 'build', 'Release', 'pty.node')
    put(pty, elf(X64, '\0GLIBC_2.34\0GLIBC_2.39\0'))
    expect(failed()).toEqual([])
    put(pty, elf(X64, '\0GLIBC_2.34\0GLIBC_2.42\0'))
    expect(failed()).toEqual([`every native file runs on glibc ${LINUX_GLIBC_FLOOR} (${TEMPLATE_BASE}, the sandbox template)`])
    const why = checkLinuxFolder(out, { arch: 'x64' }).find((r) => !r.ok)?.why ?? ''
    expect(why).toContain('pty.node needs 2.42')
  })

  it('builds on the template\'s Ubuntu, and the floor follows the template\'s base', () => {
    const build = readFileSync(path.join(__dirname, '..', 'sandbox', 'template', 'build.mjs'), 'utf8')
    expect(build).toContain(`.fromImage('${TEMPLATE_BASE}')`)
    const { jobs } = yaml.load(readFileSync(path.join(__dirname, '..', '.github', 'workflows', 'release.yml'), 'utf8')) as { jobs: Record<string, { 'runs-on'?: string }> }
    expect(jobs.linux['runs-on']).toBe(`ubuntu-${TEMPLATE_BASE.split(':')[1]}`)
  })

  it('holds the archive to its budget', () => {
    expect(checkArchiveSize(LINUX_ARCHIVE_BUDGET_MIB * 1024 * 1024).ok).toBe(true)
    expect(checkArchiveSize(LINUX_ARCHIVE_BUDGET_MIB * 1024 * 1024 + 1).ok).toBe(false)
  })
})

describe('node-runtime: the Linux node', () => {
  it('pins our own build for the Macs and Linux x64, and nodejs.org\'s for Linux arm64', () => {
    for (const id of ['arm64', 'x64', 'linux-x64']) expect(runtime.OWN_SHA256[id]).toMatch(/^[0-9a-f]{64}$/)
    expect(runtime.SHA256.arm64).toBeUndefined()
    expect(runtime.SHA256['linux-arm64']).toMatch(/^[0-9a-f]{64}$/)
    expect(runtime.sourceOf('arm64', 'linux').from).toBe('https://nodejs.org/dist/v24.19.0')
    expect(() => runtime.nodeFor('x64', 'win32')).toThrow(/no pinned Node for win32-x64/)
  })

  // The first build stays in the caches of the machines that fetched it, under the first flavor's folder.
  it('takes the Apple silicon Mac\'s second build from a release and a cache folder of its own', () => {
    const second = runtime.sourceOf('arm64')
    const first = runtime.sourceOf('x64')
    expect(second.want).toBe(runtime.OWN_SHA256.arm64)
    expect(second.from).toMatch(/\/releases\/download\/node-runtime-v24\.19\.0-icu-en-zh-2$/)
    expect(path.basename(second.dir)).toBe('arm64-icu-en-zh-2')
    expect(first.from).toMatch(/\/releases\/download\/node-runtime-v24\.19\.0-icu-en-zh$/)
    expect(path.basename(first.dir)).toBe('x64-icu-en-zh')
  })

  // See postmortem/2026-12-25-daemon-killed-half-a-minute-after-its-first-start.md.
  it('does not pin the Apple silicon build that closed a worker\'s descriptors twice', () => {
    expect(Object.values(runtime.OWN_SHA256)).not.toContain('3b01dea2116688fd0cccf093785fe08e9d629aaa6ad2b13a68ea7cea07f54aa3')
  })
})

describe.runIf(process.platform !== 'linux')('dist:linux off Linux', () => {
  it('refuses: it ships node-pty as npm ci built it on this machine', () => {
    let said = ''
    try {
      execFileSync(process.execPath, [path.join(__dirname, '..', 'scripts', 'dist-linux-mygo.mjs')], { stdio: 'pipe', encoding: 'utf8' })
    } catch (error) {
      said = String((error as { stderr: string }).stderr)
    }
    expect(said).toMatch(/runs on Linux x64 only/)
  })
})

describe.skipIf(!HAS_POSIX_MODES)('sandbox template: the MyGo build', () => {
  it('tells a MyGo folder from an Electron one and a source tree', () => {
    const out = packed()
    expect(cookrewKind(out)).toBe('electron')
    graftLinux(out, mygoBuild(), node())
    expect(cookrewKind(out)).toBe('mygo')
    expect(cookrewKind(dir)).toBe('source')
    expect(mygoProblems(out)).toEqual([])
    put(path.join(out, 'locales', 'en-US.pak'))
    expect(mygoProblems(out)).toEqual([expect.stringMatching(/^no Electron in the folder/)])
  })

  it('takes the release archive: one folder at its top', () => {
    const out = packed()
    graftLinux(out, mygoBuild(), node())
    const named = path.join(dir, 'Cookrew-0.7.8-linux-x64')
    renameSync(out, named)
    const archive = path.join(dir, 'Cookrew-0.7.8-linux-x64.tar.gz')
    execFileSync('tar', ['-czf', archive, '-C', dir, 'Cookrew-0.7.8-linux-x64'])
    const into = mkdtempSync(path.join(dir, 'into-'))
    const got = unpackCookrew(archive, into)
    expect(got).toBe(path.join(into, 'Cookrew-0.7.8-linux-x64'))
    expect(cookrewKind(got)).toBe('mygo')
    expect(unpackCookrew(named, into)).toBe(named)
  })

  // Go's flag package exits on a flag it does not know: --disable-gpu is Chromium's.
  it('start.sh runs the MyGo app without Chromium\'s flags, and keeps Electron as the fallback', () => {
    const start = readFileSync(path.join(__dirname, '..', 'sandbox', 'template', 'start.sh'), 'utf8').replace(/\r\n/g, '\n')
    const branch = /if \[ -x \/opt\/cookrew\/cookrew \] && \[ -x \/opt\/cookrew\/cookrewd \]; then\n((?:\s*#.*\n)*)\s*APP=\(([^)]*)\)/.exec(start)
    expect(branch, 'the MyGo branch: cookrew with cookrewd beside it').not.toBeNull()
    expect(branch?.[2]).toBe('/opt/cookrew/cookrew')
    // Checked before the Electron ones, which keep their flag.
    expect(start.indexOf(branch?.[0] ?? '')).toBeLessThan(start.indexOf('APP=(/opt/cookrew/cookrew --disable-gpu)'))
    expect(start).toContain('APP=(/opt/cookrew/node_modules/electron/dist/electron /opt/cookrew --disable-gpu)')
  })

  // Found in a live sandbox 2026-12-20: Xvfb and Magpie held the start lock for good, so a
  // second start.sh (an app restart) only ever said "another start holds the lock".
  it('start.sh hands its lock to nothing it leaves running', () => {
    const start = readFileSync(path.join(__dirname, '..', 'sandbox', 'template', 'start.sh'), 'utf8').replace(/\r\n/g, '\n')
    expect(start).toMatch(/exec 9>"\$BOOT\/\.start\.lock"/)
    const left = start.split('\n').filter((line) => /\bsetsid\b/.test(line))
    expect(left).toHaveLength(3)
    for (const line of left) expect(line, line).toMatch(/ 9>&- &$/)
  })
})
