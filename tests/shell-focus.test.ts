// WHAT HAS A MAC'S FOCUS, ASKED OF THE MYGO APP (main/shell-focus.ts ·
// native/core/shell/focus.go): the answer held to its shape, and asked only
// where there is an app to ask on a Mac.
import { describe, expect, it } from 'vitest'
import { createShellFocusReader, macFocusOf, shellFocusReaderFor } from '../src/main/shell-focus'

describe('shell focus', () => {
  it('reads the app’s answer, and anything else as no focus', () => {
    expect(macFocusOf({ editable: true, mode: 'search', rect: { x: 1, y: 2, width: 30, height: 4 } })).toEqual({
      editable: true,
      mode: 'search',
      rect: { x: 1, y: 2, width: 30, height: 4 }
    })
    expect(macFocusOf({ editable: true, mode: 'shout', rect: { x: 1, y: 2, width: 0, height: 4 } })).toEqual({ editable: true, mode: 'text', rect: null })
    expect(macFocusOf({ editable: 'yes', rect: { x: 'a' } })).toEqual({ editable: false, mode: 'text', rect: null })
    expect(macFocusOf(null)).toBeNull()
    expect(macFocusOf('x')).toBeNull()
  })

  it('asks $shell:focus with no arguments', async () => {
    const asked: Array<[string, readonly unknown[]]> = []
    const read = createShellFocusReader(async (channel, args) => {
      asked.push([channel, args])
      return { editable: false, mode: 'text' }
    })
    expect(await read()).toEqual({ editable: false, mode: 'text', rect: null })
    expect(asked).toEqual([['$shell:focus', []]])
  })

  it('is there only for cookrewd under the native app on a Mac', () => {
    const shell = { nativeShell: true, shellAsk: async () => null }
    expect(shellFocusReaderFor(shell, 'darwin')).toBeTypeOf('function')
    expect(shellFocusReaderFor(shell, 'win32')).toBeNull()
    expect(shellFocusReaderFor({ nativeShell: false, shellAsk: async () => null }, 'darwin')).toBeNull()
    expect(shellFocusReaderFor({}, 'darwin')).toBeNull()
  })
})
