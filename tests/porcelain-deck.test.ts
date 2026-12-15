// PORCELAIN DECK (owner 2026-12-15, the stringers.io style card at DESIGN.md):
// the skin's values live in one tokens file, and the sheet it wears keeps the
// card's discipline — black and white pills only, terracotta never a fill of a
// button, serif names, the grey bubble without an edge, and its night tokens
// over the palette's.
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import {
  PORCELAIN_ACCENT,
  PORCELAIN_COLORS,
  PORCELAIN_PALETTE,
  PORCELAIN_RADIUS,
  PORCELAIN_SPACE,
  porcelainDeckEdges
} from '../src/shared/porcelain-deck'
import { contrast, skinCss, skinTerminal } from '../src/renderer/src/skins/skin-look'
import { skinInfo } from '../src/shared/skins'

const css = skinCss('porcelain')

describe('the tokens file is the style card', () => {
  it('holds the card’s colours, radii and spacing', () => {
    const design = readFileSync('DESIGN.md', 'utf8')
    for (const hex of [PORCELAIN_ACCENT, PORCELAIN_COLORS.light.canvas, PORCELAIN_COLORS.light.bubble, PORCELAIN_COLORS.light.hairline, PORCELAIN_COLORS.dark.canvas, PORCELAIN_COLORS.dark.surface]) {
      expect(design).toContain(hex)
    }
    expect(PORCELAIN_RADIUS).toMatchObject({ chip: 5, bubble: 22, card: 26 })
    expect(PORCELAIN_SPACE).toMatchObject({ margin: 20, cardPadding: 22, deckOffset: 9, deckInset: 14, pill: 52, tab: 64 })
    expect(PORCELAIN_PALETTE.light.paper).toBe('#F7F5F0')
    expect(PORCELAIN_PALETTE.light.card).toBe('#FFFFFF')
  })

  it('reads: ink on the canvas and secondary on a card', () => {
    for (const scheme of ['light', 'dark'] as const) {
      const c = PORCELAIN_COLORS[scheme]
      expect(contrast(c.ink, c.canvas)).toBeGreaterThanOrEqual(15)
      expect(contrast(c.secondary, c.surface)).toBeGreaterThanOrEqual(4.5)
      expect(contrast(c.onSolid, c.solid)).toBeGreaterThanOrEqual(15)
    }
  })

  it('draws the next card’s edge inset and lower, as box-shadow layers', () => {
    expect(porcelainDeckEdges('light', 1)).toBe('0 23px 0 -14px #FFFFFF, 0 23.5px 0 -13.5px #DAD7D0')
  })
})

describe('the sheet keeps the card’s discipline', () => {
  it('is in the picker after Pixel Bloom, black as its theme colour', () => {
    expect(skinInfo('porcelain')).toMatchObject({ name: 'Porcelain Deck', mode: 'both', accent: '#111111' })
  })

  it('fills a button only black or white, never terracotta', () => {
    for (const [, body] of css.matchAll(/\{([^{}]*)\}/g)) {
      if (/background: #D9714E|background: #E0805E/i.test(body)) throw new Error(`terracotta fill: ${body}`)
    }
    expect(css).toMatch(/--sumi-gold: #111111;/)
    expect(css).toMatch(/--sumi-on-gold: #FFFFFF;/)
  })

  it('names in the serif and answers in sans; never all caps', () => {
    expect(css).toMatch(/--font-serif: ui-serif, 'New York'/)
    expect(css).toMatch(/\.ctx-chat-bubble \{\n {2}--fv-serif: -apple-system/)
    expect(css).toMatch(/text-transform: none !important/)
  })

  it('lays its night tokens after the palette’s night, so they win', () => {
    const paletteNight = css.indexOf("@media (prefers-color-scheme: dark) {\nhtml:root[data-scheme='auto'][data-theme='porcelain'] {\n  color-scheme")
    const ownNight = css.lastIndexOf('--sumi-gold: #F4F2ED;')
    expect(paletteNight).toBeGreaterThan(0)
    expect(ownNight).toBeGreaterThan(paletteNight)
  })

  it('gives the terminal the white card, ink words', () => {
    const day = skinTerminal('porcelain', false)
    expect(day.background).toBe('#FFFFFF')
    expect(contrast(day.foreground!, day.background!)).toBeGreaterThanOrEqual(7)
  })
})
