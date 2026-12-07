import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { bundledResources, liveUserDataOf } from '../src/main/daemon/isolation'

// W1 (native/WINDOWS.md): the daemon knows the Windows layout as its own bundle,
// and which userData is the live app's there. The Mac's answers do not change.
// Answers come in this host's separator (the windows-2022 leg runs these too).
const sep = (p: string): string => p.split('/').join(path.sep)
describe('cookrewd on Windows: its bundle and the live userData', () => {
  it('knows the Windows layout as a bundle on win32 only', () => {
    const entry = 'C:/Program Files/Cookrew/resources/app/out/daemon/index.js'
    expect(bundledResources(entry, 'win32')).toBe(sep('C:/Program Files/Cookrew/resources'))
    expect(bundledResources('C:/x/Cookrew/RESOURCES/app.asar/out/daemon/index.js', 'win32')).toBe(sep('C:/x/Cookrew/RESOURCES'))
    expect(bundledResources(entry, 'darwin')).toBeNull()
    // A checkout is no bundle anywhere.
    expect(bundledResources('C:/src/cookrew/out/daemon/index.js', 'win32')).toBeNull()
  })

  it('still knows Cookrew.app on every platform', () => {
    const mac = '/Applications/Cookrew.app/Contents/Resources/app/out/daemon/index.js'
    expect(bundledResources(mac, 'darwin')).toBe('/Applications/Cookrew.app/Contents/Resources')
    expect(bundledResources(mac, 'win32')).toBe('/Applications/Cookrew.app/Contents/Resources')
    expect(bundledResources(mac)).toBe('/Applications/Cookrew.app/Contents/Resources')
  })

  it('names the live userData as Electron kept it', () => {
    expect(liveUserDataOf('win32', 'C:\\Users\\ana', { APPDATA: 'C:\\Users\\ana\\AppData\\Roaming' })).toBe('C:\\Users\\ana\\AppData\\Roaming\\Cookrew')
    expect(liveUserDataOf('win32', 'C:\\Users\\ana', {})).toBe('C:\\Users\\ana\\AppData\\Roaming\\Cookrew')
    expect(liveUserDataOf('darwin', '/Users/ana', {})).toBe(path.join('/Users/ana', 'Library', 'Application Support', 'cookrew'))
  })
})
