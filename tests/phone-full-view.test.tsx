// THE PHONE'S FULL VIEW, TOP AND BOTTOM (owner, 2026-11-02: "the first row, the
// second row and the bottom bar as recommended; the middle stays" —
// docs/phone-full-view-2026-11-02.html).
//
//   row 1: the bar names where you are (‹ workspace · N agents, since
//          2026-11-29); the device and workspace steps fold into its ‹. The
//          agent's own head stands on its card and pages with it.
//   row 2: the troop, faces stacked, in the same row as CHAT ✎+ ⊕+.
//   box:   words + Send on the first row, chips that shorten instead of
//          wrapping, a placeholder without the name, and the agent's keys
//          folded behind ⌨ unless the agent is waiting on you.
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { rowSpot } from '../src/renderer/src/pets/pet-dock'

const css = (path: string): string => readFileSync(path, 'utf8')

describe('row 2: the troop stands in the head row, left of the tools', () => {
  const row = { left: 8, top: 57, width: 396, height: 40, toolsLeft: 280 }
  const troop = { width: 130, height: 28 }
  const phone = { width: 412, height: 772 }

  it('the crew starts at the row when it has it to itself, centred on it', () => {
    const at = rowSpot('right', row, troop, phone)
    expect(at.left).toBe(row.left)
    expect(at.top).toBe(row.top + (row.height - troop.height) / 2)
  })

  it('beside the browsers and notes, the crew ends 8 px before the tools', () => {
    expect(rowSpot('right', row, troop, phone, true).left + troop.width).toBe(row.toolsLeft - 8)
  })

  it('the browsers and notes start at the row', () => {
    expect(rowSpot('left', row, troop, phone).left).toBe(row.left)
  })

  it('a crew wider than the room left keeps to the row, never off its left edge', () => {
    expect(rowSpot('right', row, { width: 400, height: 28 }, phone, true).left).toBe(row.left)
  })
})

describe('row 1: the route folds on a phone, in an agent full view only', () => {
  const route = readFileSync('src/renderer/src/HeaderRoute.tsx', 'utf8')
  const header = css('src/renderer/src/header.css')

  it('offers a way back and a place for the full view to say who it is', () => {
    expect(route).toContain('cr-route-back')
    expect(route).toContain('setFullRouteSlot')
  })

  it('hides the device and workspace steps only at phone width', () => {
    const phone = header.slice(header.lastIndexOf('@media (max-width: 700px)'))
    expect(phone).toMatch(/\.cr-route\.has-full \.cr-route-device/)
    expect(header).toMatch(/\.cr-route-back,\s*\.cr-route-full\s*\{\s*display: none;/)
  })

  it('the round ‹ steps aside in an agent\'s full view, and since 2026-11-29 in a browser\'s or a note\'s', () => {
    const full = css('src/renderer/src/zoom/full-views.css')
    expect(full).toMatch(/body:is\(\.cr-full-agent, \.cr-full-item\) \.zv-root\[data-full='true'\] \.zv-controls/)
    const route = readFileSync('src/renderer/src/HeaderRoute.tsx', 'utf8')
    expect(route).toContain('const card = full !== null')
  })

  // Owner, 2026-11-29: the agent's head stands on its card (where the agents
  // row was) and travels with it when the full view is paged; the bar says
  // where you are, the workspace, rather than repeating who.
  it('keeps the head\'s face and name on the card, and names the workspace in the bar', () => {
    const full = css('src/renderer/src/zoom/full-views.css')
    expect(full).not.toMatch(/\.zv-fullview\.agent \.zv-fv-who\s*\{\s*display:\s*none/)
    expect(full).not.toMatch(/\.zv-fullview\.agent \.zv-fv-ink,\s*\.zv-fullview\.agent \.zv-fv-who/)
    const stage = readFileSync('src/renderer/src/stage/StageView.tsx', 'utf8')
    expect(stage).toMatch(/createPortal\(<WorkspaceRoute /)
  })
})

describe('the box on a phone', () => {
  const draw = async (over: Record<string, unknown> = {}): Promise<string> => {
    const store = new Map<string, string>()
    const g = globalThis as Record<string, unknown>
    g.localStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) }
    g.window = g.window ?? globalThis
    const { renderToStaticMarkup } = await import('react-dom/server')
    const { createElement } = await import('react')
    const { GlobalPrompt } = await import('../src/renderer/src/prompt/GlobalPrompt')
    const agents = [{ id: 'l', name: 'Lark', remote: false }]
    return renderToStaticMarkup(createElement(GlobalPrompt, { fullAgentId: 'l', agents, harnesses: ['Claude Code'], nodes: [], ...over }))
  }

  // 2026-11-04 (prompt words): the placeholder says who the words go to.
  it('says who the words go to in the placeholder', async () => {
    const html = await draw()
    expect(html).toContain('placeholder="Reply to Lark…"')
    expect(html).not.toContain('placeholder="Prompt Lark')
  }, 20_000)

  // 2026-11-03, later: the keys fold behind the ^ with attach and 🔊; ⌨ is gone.
  it('folds the agent\'s keys with the other tools, behind the one ^', async () => {
    const html = await draw()
    expect(html).not.toContain('aria-label="Agent keys"')
    expect(html).toMatch(/aria-label="More tools"/)
    // The ^ after the keys in the markup (the wide row's order); a phone draws it first (tray-tools.test.tsx).
    expect(html.lastIndexOf('term-key')).toBeLessThan(html.indexOf('cr-prompt-more'))
  })

  it('puts Send on the first row and caps the chips so the second never wraps', () => {
    const box = css('src/renderer/src/prompt/global-prompt.css')
    const phone = box.slice(box.indexOf('@media (max-width: 700px)'))
    expect(phone).toMatch(/> button\[type='submit'\]\s*\{[^}]*order: -1/)
    expect(phone).toMatch(/\.cr-prompt-to\s*\{[^}]*max-width: 38%/)
    // The model takes what the name leaves, up to its own width: grown from 0, it never wraps the row.
    expect(phone).toMatch(/\.cr-tune-menu\s*\{[^}]*flex: 1 1 0;[^}]*max-width: max-content/)
    // No ⌨ fold of its own any more: the ^ takes the keys away with the rest.
    expect(phone).not.toContain('keys-folded')
  })
})
