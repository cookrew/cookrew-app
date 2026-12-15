---
version: alpha
name: Pixel Bloom
description: "A playful social chat style: every screen sits on a procedural checkerboard pixel-dither wallpaper that blooms from bubblegum pink at the top to mint at the bottom. Huge black lowercase rounded headlines are set directly on the mosaic; all conversation lives inside one dark slate, super-rounded card with translucent grey bubbles and italic grey narration lines. Black capsule for the one primary action, tiny grey microcopy underneath."
colors:
  primary: "#0E1114"
  bloom-pink: "#FFA8D8"
  bloom-mint: "#9FF3E6"
  light:
    wallpaper-top: "#FFA8D8"
    wallpaper-bottom: "#9FF3E6"
    card: "#1E2A33"
    card-raised: "#26343F"
    bubble: "#FFFFFF24"
    bubble-strong: "#3A4752"
    tile: "#FFFFFF"
    ink: "#0E1114"
    ink-secondary: "#3D4650"
    on-card: "#F2F5F7"
    on-card-secondary: "#A7B3BC"
    on-card-tertiary: "#6E7C87"
    hairline-on-card: "#FFFFFF1A"
  dark:
    wallpaper-top: "#B9578F"
    wallpaper-bottom: "#3C9C8F"
    card: "#141C22"
    card-raised: "#1C262E"
    bubble: "#FFFFFF1F"
    bubble-strong: "#2D3943"
    tile: "#1E2A33"
    ink: "#F6F7F8"
    ink-secondary: "#C3CBD1"
    on-card: "#F2F5F7"
    on-card-secondary: "#A7B3BC"
    on-card-tertiary: "#6E7C87"
    hairline-on-card: "#FFFFFF14"
typography:
  display: { fontFamily: SF Pro Rounded, fontSize: 64px, fontWeight: 900, lineHeight: 0.92, letterSpacing: -2.4px }
  screen-title: { fontFamily: SF Pro Rounded, fontSize: 40px, fontWeight: 900, lineHeight: 0.95, letterSpacing: -1.4px }
  stat-numeral: { fontFamily: SF Pro Rounded, fontSize: 52px, fontWeight: 900, lineHeight: 1.0, letterSpacing: -2px }
  card-title: { fontFamily: SF Pro Rounded, fontSize: 19px, fontWeight: 700, lineHeight: 1.2 }
  row-title: { fontFamily: SF Pro Rounded, fontSize: 17px, fontWeight: 700, lineHeight: 1.2 }
  bubble: { fontFamily: SF Pro, fontSize: 16px, fontWeight: 400, lineHeight: 1.35 }
  narration: { fontFamily: SF Pro, fontSize: 15px, fontWeight: 400, italic: true, lineHeight: 1.35 }
  preview: { fontFamily: SF Pro, fontSize: 14.5px, fontWeight: 400, lineHeight: 1.3 }
  pill-label: { fontFamily: SF Pro Rounded, fontSize: 17px, fontWeight: 700, lineHeight: 1.0 }
  meta: { fontFamily: SF Pro Rounded, fontSize: 13px, fontWeight: 600, lineHeight: 1.2 }
  micro: { fontFamily: SF Pro, fontSize: 11px, fontWeight: 400, lineHeight: 1.2 }
rounded:
  pixel: 0px
  swatch: 9px
  bubble: 22px
  tile: 26px
  card: 36px
  full: 9999px
spacing:
  pixel-cell: 22px
  screen-margin: 16px
  card-padding: 18px
  bubble-gap: 10px
  row-height: 68px
  section-gap: 22px
---

# Design System: Pixel Bloom (iOS)

All dimensions are iOS points. Reference device: 402pt-wide iPhone 17 Pro. The style is product-agnostic; example copy is illustrative only.

## 1. Visual Theme & Atmosphere

Pixel Bloom is a toy-like, confident social style built from two layers. The **back layer** is a procedural pixel-dither wallpaper: a grid of 22pt square cells, pure bubblegum pink (`#FFA8D8`) at the top of the screen and pure mint (`#9FF3E6`) at the bottom. Between them the colours trade places on a **checkerboard lattice** — only every other cell is eligible to flip, and the chance that it flips follows the vertical position, with a pinch of seeded randomness so a few squares "drop out" early or late. The result reads like a low-resolution gradient, a mosaic that blooms rather than blends. No blur, no smooth gradient, no anti-aliased edges: hard squares only.

The **front layer** is one dark slate card (`#1E2A33`, 36pt continuous radius) that holds all conversation and lists. Inside it, white text, translucent grey bubbles (`white @ 14%`), small circular avatars, and italic grey narration lines create a cinematic, story-like chat. The contrast between the candy wallpaper and the moody card *is* the brand.

Headlines are set straight on the mosaic in **black, lowercase, SF Pro Rounded Black**, tightly tracked and leaded, like a sticker slapped on a poster. Below the card there is often a line of tiny grey microcopy (11pt) — a disclaimer, a privacy note — which keeps the voice honest and human.

**Key Characteristics:**
- Pixel-dither wallpaper on every screen, pink top → mint bottom, 22pt hard-edged checkerboard cells
- Huge lowercase black rounded headlines placed directly on the dither (no backdrop behind them)
- One dark slate super-rounded card (36pt) per screen carrying the content
- Translucent grey bubbles (22pt radius) with white text; narration lines in italic grey without a bubble
- Small circular avatars (28–40pt) with a 2pt dark ring; group avatars are mini pixel swatches
- A single black capsule (`#0E1114`) for the primary action; never pink/mint filled buttons
- White rounded tiles (26pt) used only for numeric summaries on the stats screen
- Microcopy at 11pt in `#3D4650` or `#6E7C87`, centred, one line

## 2. Color Palette & Roles

### Wallpaper (brand)
- **Bloom Pink** `#FFA8D8` — top of the mosaic.
- **Bloom Mint** `#9FF3E6` — bottom of the mosaic and lower cells.
- Pink and mint are *wallpaper and data colours only*. They are never used for text, and never as a button fill. Inside the dark card they appear only as data (heatmap cells, unread capsules, contributor bars, pixel swatches).

### Card (content surface)
- **Slate Card** `#1E2A33` — the main card.
- **Card Raised** `#26343F` — input fields, file blocks, segmented tracks inside the card.
- **Bubble** `#FFFFFF` @ 14% — standard message bubble; **Bubble Strong** `#3A4752` for "my" messages.
- **Hairline on card** `#FFFFFF` @ 10% — row separators, inset from the avatar.

### Text
- **Ink** `#0E1114` — headlines and anything on the wallpaper or white tiles. Never pure grey on the dither (contrast fails on pink).
- **Ink Secondary** `#3D4650` — subtitles and microcopy on the wallpaper.
- **On Card** `#F2F5F7` — bubble text, row titles.
- **On Card Secondary** `#A7B3BC` — previews, narration italics, timestamps.
- **On Card Tertiary** `#6E7C87` — micro metadata, placeholder text.

### Accent discipline
The only "loud" colour pair is pink/mint, and it already lives in the wallpaper. The primary action is **black**. Unread counts are **mint capsules with Ink text**; the current/selected item gets a **pink 2pt ring** or pink capsule. Never introduce a third hue (no blue links, no green success, no red badges — destructive text is On Card in a plain sentence).

## 3. Typography & Hierarchy

Family: **SF Pro Rounded** for headlines, names, numbers, pills; **SF Pro** (default) for bubble prose and narration; no serif, no mono.

| Role | Size | Weight | Colour | Notes |
|---|---|---|---|---|
| Display | 64pt | Black 900 | Ink | lowercase, −2.4pt tracking, 0.92 line height, 2 lines max, on wallpaper |
| Screen Title | 40pt | Black 900 | Ink | lowercase, −1.4pt tracking |
| Stat Numeral | 52pt | Black 900 | Ink | on white tile, lowercase unit under it |
| Card Title | 19pt | Bold | On Card | thread header name |
| Row Title | 17pt | Bold | On Card | list rows |
| Bubble | 16pt | Regular | On Card | 1.35 line height |
| Narration | 15pt | Regular *italic* | On Card Secondary | no bubble, sits in the flow |
| Preview | 14.5pt | Regular | On Card Secondary | 1 line, truncated by design |
| Pill Label | 17pt | Bold Rounded | White on black | lowercase |
| Meta | 13pt | Semibold Rounded | Secondary | times, counts; tabular digits |
| Micro | 11pt | Regular | Ink Secondary / Tertiary | disclaimers |

Rules: headlines always lowercase; body copy in sentence case; numbers in Rounded with `.monospacedDigit()` in rows; never ALL CAPS eyebrows.

## 4. Component & Surface Craft

- **Slate Card**: `#1E2A33`, 36pt continuous radius, 16pt from screen edges, 18pt inner padding, soft shadow `black @ 18%, radius 24, y 12`. No border.
- **Bubble**: 22pt radius, 14pt horizontal / 11pt vertical padding, max width 78% of card. Other people: Bubble 14% white, leading avatar 30pt. Mine: Bubble Strong, trailing, no avatar.
- **Narration line**: italic 15pt grey, preceded by nothing; centred or leading-aligned, 6pt extra vertical breathing room. Used for system events ("maya pinned the problem set").
- **Avatar**: circle with a flat two-tone fill and a rounded initial; 2pt ring in card colour when overlapping. **Pixel swatch**: 40pt rounded square (9pt) filled with a 4×4 mini dither in the circle's own two colours.
- **Black Capsule**: `#0E1114`, 56pt tall, full radius, white bold rounded lowercase label + optional trailing SF Symbol. One per screen max.
- **Icon buttons in card header**: 20pt regular SF Symbols in On Card, no backgrounds.
- **Input bar**: Card Raised capsule 48pt, placeholder Tertiary, trailing glyph icons; separate 48pt circular send button filled Bloom Pink with an Ink `arrow.up` glyph — the one sanctioned pink control, mirroring the active tab circle.
- **Tab bar**: floating black capsule (64pt tall, 24pt from sides) with 4 glyphs; active glyph sits in a pink 44pt circle with Ink glyph, inactive glyphs white @ 55%.
- **White Tile** (stats only): `#FFFFFF`, 26pt radius, 16pt padding, no shadow — it floats on the dither like a sticker.

## 5. Layout, Spacing & Rhythm

- Screen margin 16pt; headline margin 24pt (headlines are optically inset).
- Headline block starts 16–24pt below the status bar; card begins 20–28pt below the headline.
- Inside card: 10pt between bubbles, 18pt around narration, 68pt list rows, hairline inset to text edge.
- Let the dither breathe: at least 16pt of wallpaper must be visible around every card edge, and ideally a strip at the bottom above the tab bar.
- Vertical rhythm: 8pt base; gaps of 8 / 12 / 16 / 22 / 28.

## 6. Data, Media & Interactive States

- **Heatmap**: a pixel grid (square cells, 3pt gaps, 4pt radius) that maps low→high from Card Raised → mint → pink. It is literally the wallpaper's vocabulary turned into data.
- **Bars**: 10pt-high capsule bars; track Card Raised, fill a pink→mint LinearGradient; value in Meta on the right.
- **Big numbers**: Stat Numeral on White Tile with a lowercase label underneath ("messages").
- **Unread**: mint capsule, Ink 12pt bold rounded digits. Muted: Card Raised capsule with Secondary digits.
- **Selected row**: Card Raised fill, 18pt radius, inset 6pt. **Pressed**: opacity 0.7.
- **Voice clip**: a bubble with a play glyph and a waveform of 2.5pt capsules, played portion in mint.
- **Empty state**: a single lowercase line on the dither ("quiet table. say hi.") over an empty card.

## 7. Do's & Don'ts

**Do**
- Draw the dither procedurally with hard-edged squares and a deterministic seed.
- Keep headlines lowercase, black, rounded, heavy, and tight.
- Keep all chat/list content inside the one dark card.
- Use italic grey narration for system events instead of pill banners.
- Show tiny microcopy below the card.

**Don't**
- Don't use a smooth pink→mint gradient as the background — it must be pixelated.
- Don't put text in pink or mint, or fill buttons with them.
- Don't add a navigation bar material, grouped Form/List backgrounds, or blue tint.
- Don't stack multiple cards of different colours; one slate card per screen (stats may add white tiles).
- Don't round the dither cells or add gaps between them.
