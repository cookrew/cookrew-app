---
version: alpha
name: Porcelain Deck
description: "A calm, decision-first iOS style: warm porcelain canvas, a bookish serif that asks the questions, neutral SF Pro that explains them, a soft grey assistant bubble, and a physical deck of white hairline cards stacked two or three deep. Every pending choice resolves with the same pair of pills — outlined 'Not now', solid black 'Yes'. One small terracotta dot is the only warm accent."
colors:
  primary: "#111111"
  accent: "#D9714E"
  light:
    canvas: "#F7F5F0"
    surface: "#FFFFFF"
    bubble: "#ECEAE5"
    well: "#EFEDE8"
    hairline: "#DAD7D0"
    hairline-soft: "#E6E3DD"
    ink: "#111111"
    text: "#2B2A27"
    secondary: "#6E6C67"
    tertiary: "#A3A09A"
    chip-butter: "#F6E1A8"
    chip-butter-ink: "#7A5A12"
    chip-sage: "#DCE5D4"
    chip-sage-ink: "#3F5A38"
    chip-mist: "#E1E2EC"
    chip-mist-ink: "#454A6B"
  dark:
    canvas: "#161513"
    surface: "#211F1C"
    bubble: "#2B2926"
    well: "#2E2C29"
    hairline: "#3A3733"
    hairline-soft: "#302D2A"
    ink: "#F4F2ED"
    text: "#E2DFD8"
    secondary: "#9D9992"
    tertiary: "#6C6964"
    chip-butter: "#4A3E1E"
    chip-butter-ink: "#F1D58A"
    chip-sage: "#2F3A2B"
    chip-sage-ink: "#BFD3B5"
    chip-mist: "#2E3040"
    chip-mist-ink: "#C5C8E0"
typography:
  display: { fontFamily: New York, fontSize: 36px, fontWeight: 500, lineHeight: 1.08, letterSpacing: -0.9px }
  figure: { fontFamily: New York, fontSize: 52px, fontWeight: 400, lineHeight: 1.0, letterSpacing: -1.2px }
  question: { fontFamily: New York, fontSize: 25px, fontWeight: 500, lineHeight: 1.15, letterSpacing: -0.4px }
  row-title: { fontFamily: New York, fontSize: 17.5px, fontWeight: 500, lineHeight: 1.25, letterSpacing: -0.1px }
  section: { fontFamily: SF Pro, fontSize: 13px, fontWeight: 600, lineHeight: 1.2, letterSpacing: 0.2px }
  bubble: { fontFamily: SF Pro, fontSize: 16.5px, fontWeight: 400, lineHeight: 1.4 }
  rationale: { fontFamily: SF Pro, fontSize: 17px, fontWeight: 400, lineHeight: 1.35 }
  pill: { fontFamily: SF Pro, fontSize: 17px, fontWeight: 500, lineHeight: 1.0 }
  body: { fontFamily: SF Pro, fontSize: 15px, fontWeight: 400, lineHeight: 1.4 }
  meta: { fontFamily: SF Pro, fontSize: 14px, fontWeight: 400, lineHeight: 1.3 }
  tag: { fontFamily: SF Pro, fontSize: 12px, fontWeight: 500, lineHeight: 1.0 }
  tab: { fontFamily: SF Pro, fontSize: 11.5px, fontWeight: 500, lineHeight: 1.0 }
rounded:
  chip: 5px
  bubble: 22px
  card: 26px
  tab-capsule: 9999px
  pill: 9999px
  glyph: 9999px
spacing:
  margin: 20px
  card-padding: 22px
  card-gap: 14px
  deck-offset: 9px
  deck-inset: 14px
  section-gap: 30px
  pill-height: 52px
  tab-height: 64px
---

# Design System: Porcelain Deck (iOS)

All dimensions are iOS points (front matter writes `px`; 1px = 1pt). Reference device: iPhone 17 Pro, 402pt wide.

## 1. Visual Theme & Atmosphere

Porcelain Deck feels like a quiet desk with a short stack of index cards on it. The canvas is a warm porcelain off-white (`#F7F5F0`) from edge to edge — never pure white, never grey. On top of it sit only two kinds of object: the **soft grey assistant bubble** (`#ECEAE5`, no border) where the aide speaks in plain sans, and **white cards** (`#FFFFFF`) with a 0.5pt hairline (`#DAD7D0`) and a shadow so soft it reads as lift rather than depth.

The signature move is **the deck**: pending decisions are a physical stack. The top card is full width; one or two cards peek beneath it, each inset 14pt per side and offset 9pt lower, showing only their hairline bottom edge. A `1 of 3` counter sits top-right in tertiary grey. You clear the deck one card at a time — it is the product's emotional promise: *only a few things need you.*

Voice is split by typeface. **Questions and headlines are serif** (New York, medium weight, tight negative tracking) — bookish, human, considered. **Explanations, data and chrome are SF Pro** in neutral greys. Black (`#111111`) is used as ink and as the one solid action pill; the rest of the palette is warm greys. A single **terracotta dot** (`#D9714E`) lives in the aide's line-glyph avatar and may mark exactly one "now" element per screen.

**Key Characteristics:**
- Warm porcelain canvas `#F7F5F0`; white `#FFFFFF` cards with 0.5pt `#DAD7D0` hairline + shadow `black 4% / r18 / y6`
- Serif (New York 500) for every question, headline and big figure; SF Pro for everything that explains
- Grey assistant bubble `#ECEAE5`, 22pt radius, no border, no tail
- Stacked deck: 2–3 cards deep, each lower card inset 14pt/side and offset 9pt down, only its edge visible
- Paired actions: outlined pill (white, hairline, ink label) + solid black pill (`#111111`, white label), equal widths, 52pt tall
- Tiny pastel source chips (16pt rounded square, 5pt radius) with a line glyph — butter, sage, mist
- Line-glyph avatar: 56pt white circle, hairline ring, wavy black stroke over a terracotta dot
- Floating white tab capsule with hairline + soft shadow; selected tab sits in a porcelain well
- Generous 20–24pt padding; nothing is dense; 1–2 accents per screen at most

## 2. Color Palette & Roles

### Ink & action
- **Ink** `#111111`: serif headlines, card questions, the solid primary pill fill, ring/line chart strokes, selected tab glyph.
- **Text** `#2B2A27`: bubble copy, row values.
- **Secondary** `#6E6C67`: rationale copy on cards, row details, units.
- **Tertiary** `#A3A09A`: counters (`1 of 3`), timestamps, axis labels, unselected tab labels.

### Surfaces
- **Canvas** `#F7F5F0` — the only background.
- **Surface** `#FFFFFF` — cards, outlined pills, tab capsule, avatar circle.
- **Bubble** `#ECEAE5` — the assistant's voice; also the reasoning block on a detail screen.
- **Well** `#EFEDE8` — selected tab, ring track, inactive bars.
- **Hairline** `#DAD7D0` (0.5pt) — card borders, pill outlines, row separators (`#E6E3DD`).

### Accent discipline
- **Terracotta** `#D9714E`: the avatar dot, plus at most one "today/now" marker (current weekday bar dot, live point on a chart). Never a button fill, never body text.
- **Pastel chips** (content colour only): butter `#F6E1A8`/`#7A5A12` for suppliers, sage `#DCE5D4`/`#3F5A38` for staffing, mist `#E1E2EC`/`#454A6B` for pricing. Used only as the 16–28pt category chip or a status tag background.
- Status tags: Approved = sage, Snoozed = butter, Auto = mist. Never saturated green/red.

Contrast: Ink on Canvas 17.9:1; Secondary on Surface 5.3:1; Tertiary is metadata only (never interactive labels).

## 3. Typography & Hierarchy

| Role | Font | Size | Weight | Tracking | Use |
|---|---|---|---|---|---|
| Display | New York | 36pt | 500 | −0.9 | Screen greeting / title, 2 lines max |
| Figure | New York | 52pt | 400 | −1.2 | Stat numerals; unit in SF Pro 17 secondary |
| Question | New York | 25pt | 500 | −0.4 | The decision on a card |
| Detail Question | New York | 32pt | 500 | −0.7 | Expanded card |
| Row Title | New York | 17.5pt | 500 | −0.1 | Timeline one-liners, card titles |
| Section | SF Pro | 13pt | 600 | +0.2 | Sentence-case group heads in secondary |
| Bubble | SF Pro | 16.5pt | 400 | 0 | Assistant copy, line height 1.4 |
| Rationale | SF Pro | 17pt | 400 | 0 | Two-line card explanation in secondary |
| Pill | SF Pro | 17pt | 500 | 0 | Button labels |
| Body / Meta | SF Pro | 15 / 14pt | 400 | 0 | Details, key-value labels |
| Tag | SF Pro | 12pt | 500 | 0 | Status tags in pastel capsules |
| Tab | SF Pro | 11.5pt | 500 | 0 | Tab capsule labels |

Principles: serif asks, sans answers. Sentence case everywhere; no all-caps eyebrows. Numbers use `.monospacedDigit()` in sans rows; serif figures stay proportional.

## 4. Component & Surface Craft

- **Decision card**: white, 26pt continuous radius, 0.5pt hairline, 22pt padding. Row 1: chip + source label (SF 15 secondary) ··· `1 of 3` (SF 15 tertiary). Row 2 (12pt gap): serif question. Row 3 (6pt): rationale, 2–3 lines. Row 4 (20pt): pill pair, 12pt gap.
- **Deck edges**: up to two ghost cards behind, white, same radius and hairline, inset 14pt then 28pt, offset 9pt then 18pt.
- **Pills**: full capsule, 52pt tall. Outlined = white + 0.5pt hairline (`#CFCBC3`), Ink label. Solid = `#111111`, white label. Pressed: scale 0.98.
- **Assistant bubble**: `#ECEAE5`, 22pt radius, 18pt h / 16pt v padding, max width = content − 24pt, left aligned.
- **Avatar**: 56pt white circle, hairline, soft shadow; wavy 2pt black stroke across a 20pt terracotta dot.
- **Nav chrome**: no nav bar. A 44pt white circular icon button (hairline) top-left, avatar centred or a serif title left-aligned.
- **Tab capsule**: floating, 20pt side margins, 64pt tall, white, hairline, shadow `black 6% / r24 / y8`; 3 items; selected = `#EFEDE8` inner capsule with Ink glyph + label; others Secondary.
- **Hairline rows**: 0.5pt `#E6E3DD` separators that start at the text edge, never under the glyph.

## 5. Layout, Spacing & Rhythm

- Screen margin 20pt; card internal padding 22pt; card gap 14pt; section gap 30pt.
- Display headline starts 20pt below the top chrome; bubble 22pt below; deck 18pt below the bubble.
- Bottom content inset ≥ 110pt so nothing hides behind the tab capsule.
- Vertical rhythm on multiples of 4; never pack more than one card stack per screen.

## 6. Data, Media & Interactive States

- **Ring**: 3pt Ink stroke on a 3pt Well track, round cap, serif percentage centred.
- **Bars**: 0.5pt-outlined, hairline columns; filled bars `#111111` at 10pt width with 5pt radius; inactive `#E3E0DA`; today's bar gets a 5pt terracotta dot above.
- **Line chart**: 1.5pt Ink stroke, soft porcelain-to-clear fill (Ink 6% → 0%), dashed hairline gridlines, terracotta point on the latest value.
- **Deltas**: SF 13 medium, `+3` secondary with an up-right arrow glyph; never red/green.
- **Status tags**: 22pt capsule in pastel chip colours, 12pt 500 label.
- **Empty deck**: one white card with serif "All clear for today." and a secondary line; no ghosts beneath.
- **Selected**: Well fill; never a colour tint.

## 7. Do's & Don'ts

**Do**
- Keep the deck visible: always show at least one peeking card edge when more than one decision is pending.
- Use serif for questions, sans for answers — every time.
- Pair every decision with exactly two pills: outlined dismiss, solid black confirm.
- Keep the shadow nearly invisible; the hairline does the work.

**Don't**
- Don't use pure white or grey backgrounds; canvas is always warm porcelain.
- Don't add colour to buttons — black and white only.
- Don't use more than one terracotta element per screen besides the avatar.
- Don't use system `List`/`Form` grouped styles, big nav bars, or all-caps labels.
- Don't put borders on the assistant bubble or give it a tail.
