// A SEE-THROUGH TERMINAL STILL NEEDS AN OPAQUE COPY (Glass, 2026-12-06).
// On Glass xterm draws with `rgba(0, 0, 0, 0)` so the sheet's material shows
// through its cells. But two surfaces copy the terminal's ground into plain
// DOM — the phone's scrolling history (live-sheet.ts: the spacer under the
// copy, and the history rows over the live screen) and the repaint curtain
// (live-curtain.ts via TerminalOverlay) — and a transparent copy shows the
// raw page through it. They take the theme's real ground; this holds that it
// is opaque, that the sheet paints with it, and that inverse cells keep
// readable ink rather than transparent-on-transparent.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SHEET_REFRESH_MS, cellStyle, installLiveSheet, type SheetTerminal } from '../src/renderer/src/live-sheet'
import { liveTerminalTheme, terminalTheme } from '../src/renderer/src/terminal-theme'
import { SKIN_IDS, type SkinId } from '../src/shared/skins'

// ── the harness (live-sheet-resize.test.ts's, trimmed) ─────────────────────

type Handler = (e?: unknown) => void

function fakeElement() {
  const handlers = new Map<string, Handler>()
  const classes = new Set<string>()
  const el = {
    className: '',
    type: '',
    textContent: '',
    innerHTML: '',
    scrollTop: 0,
    scrollHeight: 2000,
    clientHeight: 600,
    style: { setProperty: () => undefined } as Record<string, unknown>,
    classList: {
      add: (c: string) => classes.add(c),
      remove: (c: string) => classes.delete(c),
      toggle: (c: string, on?: boolean) => ((on ?? !classes.has(c)) ? classes.add(c) : classes.delete(c)),
      contains: (c: string) => classes.has(c)
    },
    setAttribute: () => undefined,
    append: () => undefined,
    appendChild: () => undefined,
    remove: () => undefined,
    insertAdjacentHTML: () => undefined,
    scrollTo: () => undefined,
    addEventListener: (type: string, fn: Handler) => handlers.set(type, fn),
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 400, height: 600 }),
    querySelector: () => null as unknown,
    fire: (type: string) => handlers.get(type)?.()
  }
  return el
}

/** One inverse cell on a default ground — the selected row Claude Code draws. */
const inverseCell = {
  isInverse: () => true,
  isInvisible: () => false,
  isFgRGB: () => false,
  isFgPalette: () => false,
  isBgRGB: () => false,
  isBgPalette: () => false,
  isBold: () => false,
  isItalic: () => false,
  isDim: () => false,
  isUnderline: () => false,
  isStrikethrough: () => false,
  getFgColor: () => 0,
  getBgColor: () => 0,
  getWidth: () => 1,
  getChars: () => 'x'
}

function fakeTerm() {
  const screen = fakeElement()
  screen.getBoundingClientRect = () => ({ left: 0, top: 0, width: 49 * 8, height: 600 })
  const element = fakeElement()
  element.querySelector = () => screen
  const term = {
    cols: 49,
    rows: 30,
    element,
    options: { theme: { background: 'rgba(0, 0, 0, 0)', foreground: '#eef1f6' }, scrollback: 5000 },
    buffer: { active: { type: 'normal', baseY: 300, viewportY: 300, getLine: () => ({ getCell: (x: number) => (x === 0 ? inverseCell : undefined) }) } },
    onWriteParsed: () => ({ dispose: () => undefined }),
    onResize: () => ({ dispose: () => undefined }),
    focus: () => undefined
  }
  return term as unknown as SheetTerminal
}

let made: ReturnType<typeof fakeElement>[] = []

beforeEach(() => {
  vi.useFakeTimers()
  made = []
  vi.stubGlobal('document', {
    createElement: () => {
      const el = fakeElement()
      made.push(el)
      return el
    }
  })
  vi.stubGlobal('getComputedStyle', () => ({ fontSize: '13px', fontFamily: 'mono', letterSpacing: '0', fontWeight: '400' }))
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

// ── the ground ─────────────────────────────────────────────────────────────

const opaque = (color: string | undefined): boolean => color != null && !/rgba?\([^)]*,\s*(0?\.\d+|0)\s*\)$/.test(color)

describe('a see-through terminal still names an opaque ground', () => {
  it.each([true, false])('Glass at night=%s: transparent cells, an opaque copy ground', (night) => {
    const live = liveTerminalTheme('glass', night)
    expect(live.transparent).toBe(true)
    expect(live.theme.background).toBe('rgba(0, 0, 0, 0)')
    expect(live.ground).toMatch(/^#[0-9a-f]{6}$/i)
    expect(opaque(live.ground)).toBe(true)
  })

  it.each(SKIN_IDS)('%s: the copy ground is the theme’s own background', (id: SkinId) => {
    for (const night of [false, true]) {
      const live = liveTerminalTheme(id, night)
      expect(live.ground, `${id}/${night}`).toBe(terminalTheme(id, night).background)
      expect(live.transparent, `${id}/${night}`).toBe(id === 'glass')
    }
  })
})

// ── the phone's history ────────────────────────────────────────────────────

describe('the phone’s scrolling history on Glass', () => {
  const GROUND = '#171a1f'

  function sheetOnGlass() {
    const term = fakeTerm()
    const api = installLiveSheet(term, fakeElement() as unknown as HTMLElement, {
      live: () => true,
      wantHistory: () => undefined,
      ground: () => GROUND
    })
    const [sheet, hist, spacer, snap] = made // sheet, hist, spacer, snap, down
    return { term, api, sheet, hist, spacer, snap }
  }

  it('a finger down paints the copy, the spacer and the history on the opaque ground', () => {
    const { api, sheet, hist, spacer, snap } = sheetOnGlass()
    vi.advanceTimersByTime(SHEET_REFRESH_MS)
    expect(hist.style.background).toBe(GROUND)
    sheet.fire('touchstart')
    expect(sheet.classList.contains('armed')).toBe(true)
    expect(spacer.style.background).toBe(GROUND)
    expect(snap.style.background).toBe(GROUND)
    api.dispose()
  })

  it('back at the bottom the spacer is clear again, so the glass shows through', () => {
    const { api, sheet, spacer } = sheetOnGlass()
    vi.advanceTimersByTime(SHEET_REFRESH_MS)
    sheet.fire('touchstart')
    sheet.fire('touchend')
    vi.advanceTimersByTime(200)
    expect(spacer.style.background).toBe('')
    api.dispose()
  })

  it('an inverse cell keeps readable ink, never transparent-on-transparent', () => {
    const style = cellStyle(inverseCell as never, [], { background: 'rgba(0, 0, 0, 0)', foreground: '#eef1f6' })
    expect(style).not.toMatch(/color:rgba?\(0,\s*0,\s*0,\s*0\)/)
    expect(style).toMatch(/color:#[0-9a-f]{6}|color:rgba\(/)
  })
})

// ── the curtain, as the overlay wires it ───────────────────────────────────

describe('the repaint curtain takes the opaque ground', () => {
  it('TerminalOverlay asks liveTerminalTheme for it, for the curtain and the sheet', async () => {
    const { readFileSync } = await import('node:fs')
    const overlay = readFileSync(new URL('../src/renderer/src/TerminalOverlay.tsx', import.meta.url), 'utf8')
    const curtain = overlay.slice(overlay.indexOf('const curtain = createCurtain('))
    expect(curtain.slice(0, 400)).toMatch(/liveTerminalTheme\(/)
    expect(curtain.slice(0, 400)).not.toMatch(/term\.options\.theme\?\.background/)
    const sheet = overlay.slice(overlay.indexOf('installLiveSheet(term, container'))
    expect(sheet.slice(0, 600)).toMatch(/ground:/)
  })
})
