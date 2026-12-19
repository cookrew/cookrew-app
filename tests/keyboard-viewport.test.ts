// A phone's keyboard must not resize the layout (owner, 2026-11-01: typing in
// LIVE on an Android phone shrank the shared pane from 27 rows to 10 and back
// on every keyboard open and close).
//
// `interactive-widget=resizes-content` shrinks the LAYOUT viewport on Chrome
// for Android (Samsung Internet included): the zoomed terminal refits and
// resizes the PTY it shares with the desktop. `resizes-visual` gives Android
// the iOS behaviour. The React renderer's remote boot set it; the machine's own
// page (the wasm build, scripts/console-wasm.mjs with COOKREW_CONSOLE_PAGE=lan)
// is built with it.

import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const build = readFileSync(path.join(__dirname, '../scripts/console-wasm.mjs'), 'utf8')

describe('the keyboard leaves the layout alone', () => {
  it('the machine’s own page asks for resizes-visual, and never resizes-content', () => {
    const viewport = /const LAN_VIEWPORT = '([^']*)'/.exec(build)?.[1] ?? ''
    expect(viewport).toContain('interactive-widget=resizes-visual')
    expect(viewport).toContain('user-scalable=no')
    expect(build).not.toContain('resizes-content')
  })
})
