import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * A MEMBER'S VIEW OF A ROOM (room-chat/MemberRoomView.tsx) is opened from the
 * devices stop and mounted in .zv-root beside the stop's own layers: it must
 * stand over them. At z-index 20 it was drawn under the overview (41), and OPEN
 * on Shared with you showed nothing but the dock stepping aside.
 */

const css = (file: string): string => readFileSync(path.join(__dirname, '..', 'src/renderer/src', file), 'utf8')
/** The selector's z-index, from whichever of its blocks sets one (a sheet may say it in several). */
const zOf = (sheet: string, selector: string): number => {
  const found = [...sheet.matchAll(new RegExp(`(?:^|\\n)${selector.replace('.', '\\.')} \\{([^}]*)\\}`, 'g'))]
    .map((block) => /z-index:\s*(\d+)/.exec(block[1])?.[1])
    .find((z) => z !== undefined)
  expect(found, `${selector} has a z-index`).toBeDefined()
  return Number(found)
}

describe('the member’s view stands over the devices stop', () => {
  it('over the overview, Shared with you and the errors', () => {
    const view = zOf(css('room-chat/room-chat.css'), '.cr-room-view')
    const zoom = css('zoom/zoom.css')
    expect(view).toBeGreaterThan(zOf(zoom, '.zv-overview'))
    expect(view).toBeGreaterThan(zOf(css('room-chat/room-chat.css'), '.cr-room-shelf'))
    expect(view).toBeGreaterThan(zOf(zoom, '.zv-error'))
  })

  it('its CHAT is a column of the view, on paper, and its head has the full view’s tokens', () => {
    const sheet = css('room-chat/room-chat.css')
    const chat = sheet.slice(sheet.indexOf('.cr-room-view-chat.lod-overlay {'))
    const block = chat.slice(0, chat.indexOf('}'))
    // Not the canvas overlay's fixed box (styles.css · .lod-overlay), which took a card's insets.
    expect(block).toMatch(/position:\s*relative/)
    expect(block).toMatch(/inset:\s*auto/)
    // The head's words use --fv-* (full-views.css), set only under .zv-fullview but here.
    expect(sheet).toMatch(/\.cr-room-view \{[^}]*--fv-serif:/)
    expect(sheet).toMatch(/\.cr-room-view \.zv-fv-head > \.cr-look-corner \{[^}]*position:\s*static/)
    // The paper mapping of the phosphor tokens comes with the view, not with the lazy TerminalOverlay.
    expect(css('room-chat/MemberRoomView.tsx')).toContain("import '../transcript-paper.css'")
  })
})
