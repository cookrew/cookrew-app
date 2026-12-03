import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

/**
 * THE BUNDLE DECLARES WHAT THE APP CLAIMS. The Mac bundle's Info.plist is
 * electron-builder's (electron-builder.yml · protocols: cookrew only); the graft
 * keeps it. The MyGo app claims every scheme in native/mygo.json at launch
 * (native/url_schemes.go), and macOS refuses a scheme the bundle does not declare:
 * 0.7.0–0.7.3 logged "could not take cookrew-machine://: … does not declare the URL
 * scheme" at every start. The side copy declares none.
 *
 * The real graft over fake bundles: plutil is the Mac's, so this runs there.
 */

const require = createRequire(import.meta.url)
const { graft } = require('../scripts/mygo-graft.cjs') as {
  graft: (app: string, mygoApp: string, version: string, identifier: string) => void
}
const MANIFEST_SCHEMES = (JSON.parse(readFileSync(path.join(__dirname, '..', 'native', 'mygo.json'), 'utf8')) as { urlSchemes: string[] }).urlSchemes
const VERSION = '0.7.4'

const plistOf = (file: string, value: Record<string, unknown>): void => {
  writeFileSync(file, JSON.stringify(value))
  execFileSync('/usr/bin/plutil', ['-convert', 'xml1', file])
}

const urlTypes = (file: string): Array<{ CFBundleURLName?: string; CFBundleURLSchemes?: string[] }> => {
  try {
    return JSON.parse(execFileSync('/usr/bin/plutil', ['-extract', 'CFBundleURLTypes', 'json', '-o', '-', file], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }))
  } catch {
    return []
  }
}

const declared = (file: string): string[] => urlTypes(file).flatMap((t) => t.CFBundleURLSchemes ?? [])

describe.runIf(process.platform === 'darwin')('mygo-graft: the URL schemes', () => {
  let dir = ''
  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'graft-schemes-'))
  })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  /** What electron-builder packs (its Info.plist, Electron as the executable) and what `mygo build` makes. */
  const packed = (identifier: string, exe = 'Cookrew'): { app: string; mygo: string; info: string } => {
    const app = path.join(dir, `${exe}.app`)
    for (const sub of ['MacOS', 'Resources']) mkdirSync(path.join(app, 'Contents', sub), { recursive: true })
    writeFileSync(path.join(app, 'Contents', 'MacOS', exe), 'electron')
    const info = path.join(app, 'Contents', 'Info.plist')
    plistOf(info, {
      CFBundleExecutable: exe,
      CFBundleIdentifier: identifier,
      CFBundleShortVersionString: VERSION,
      NSPrincipalClass: 'AtomApplication',
      CFBundleURLTypes: [{ CFBundleTypeRole: 'Editor', CFBundleURLName: 'Cookrew', CFBundleURLSchemes: ['cookrew'] }]
    })
    const mygo = path.join(dir, 'mygo', 'Cookrew.app')
    for (const sub of ['MacOS', 'Resources']) mkdirSync(path.join(mygo, 'Contents', sub), { recursive: true })
    writeFileSync(path.join(mygo, 'Contents', 'MacOS', 'Cookrew'), 'mygo')
    writeFileSync(path.join(mygo, 'Contents', 'Resources', 'libghostty-vt.dylib'), 'vt')
    plistOf(path.join(mygo, 'Contents', 'Info.plist'), { CFBundleExecutable: 'Cookrew', CFBundleShortVersionString: VERSION })
    return { app, mygo, info }
  }

  it('declares every scheme the app claims (mygo.json), keeping electron-builder\'s own entry', () => {
    expect(MANIFEST_SCHEMES).toEqual(['cookrew', 'cookrew-machine'])
    const { app, mygo, info } = packed('dev.cookrew.app')
    graft(app, mygo, VERSION, 'dev.cookrew.app')
    expect(declared(info).sort()).toEqual([...MANIFEST_SCHEMES].sort())
    // electron-builder's entry is untouched; each added scheme is one more entry, named as MyGo names them.
    expect(urlTypes(info)[0]).toEqual({ CFBundleTypeRole: 'Editor', CFBundleURLName: 'Cookrew', CFBundleURLSchemes: ['cookrew'] })
    expect(urlTypes(info).slice(1)).toEqual([{ CFBundleURLName: 'dev.cookrew.app', CFBundleURLSchemes: ['cookrew-machine'] }])
    // The rest of the graft as before.
    expect(readFileSync(path.join(app, 'Contents', 'MacOS', 'Cookrew'), 'utf8')).toBe('mygo')
    expect(readFileSync(path.join(app, 'Contents', 'Resources', 'libghostty-vt.dylib'), 'utf8')).toBe('vt')
    expect(execFileSync('/usr/bin/plutil', ['-extract', 'NSPrincipalClass', 'raw', info], { encoding: 'utf8' }).trim()).toBe('NSApplication')
  })

  it('declares nothing twice, whatever electron-builder already had', () => {
    const { app, mygo, info } = packed('dev.cookrew.app')
    plistOf(info, {
      CFBundleExecutable: 'Cookrew',
      CFBundleShortVersionString: VERSION,
      CFBundleURLTypes: [{ CFBundleURLName: 'Cookrew', CFBundleURLSchemes: ['Cookrew', 'cookrew-machine'] }]
    })
    graft(app, mygo, VERSION, 'dev.cookrew.app')
    expect(urlTypes(info)).toEqual([{ CFBundleURLName: 'Cookrew', CFBundleURLSchemes: ['Cookrew', 'cookrew-machine'] }])
  })

  it('declares none on the side copy, which must not take the app in use\'s links', () => {
    const { app, mygo, info } = packed('dev.cookrew.app.side', 'Cookrew MyGo')
    graft(app, mygo, VERSION, 'dev.cookrew.app.side')
    expect(declared(info)).toEqual([])
  })
})
