// POI's palette is closed (owner 2026-12-07): one paper family, one ink family, one accent and one
// monitor field. This fails on any colour literal outside it, and holds the terminal's ANSI set to
// 4.5:1 against the navy.
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { POI_COLORS, POI_TERMINAL } from '../src/renderer/src/skins/poi-machine'
import { contrast } from '../src/renderer/src/skins/skin-look'

const hexes = (file: string): string[] =>
  [...readFileSync(file, 'utf8').matchAll(/#[0-9a-fA-F]{6}\b/g)].map((m) => m[0].toLowerCase())

describe('POI uses only its palette', () => {
  it('has no colour literal outside the palette in the web theme or the native one', () => {
    for (const file of ['src/renderer/src/skins/poi-machine.ts', 'native/app/skin_poi.go']) {
      const outside = [...new Set(hexes(file).filter((c) => !POI_COLORS.has(c)))]
      expect(outside, file).toEqual([])
    }
  })

  it('keeps every terminal colour readable on the monitor', () => {
    const on = POI_TERMINAL.background as string
    for (const [name, color] of Object.entries(POI_TERMINAL)) {
      if (['background', 'cursorAccent', 'selectionBackground'].includes(name) || typeof color !== 'string' || !color.startsWith('#')) continue
      expect(contrast(color, on), name).toBeGreaterThanOrEqual(4.5)
    }
    expect(contrast(POI_TERMINAL.selectionForeground as string, POI_TERMINAL.selectionBackground as string)).toBeGreaterThanOrEqual(4.5)
  })
})
