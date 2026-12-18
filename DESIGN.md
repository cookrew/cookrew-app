---
version: alpha
name: Sorbet Tilt
description: "A warm, friendly reading-app style: cream canvas, sorbet-gradient cards (peach, butter, lilac) that always sit on a second card rotated a few degrees behind them, illustrated book covers with a black level badge on the corner, heavy rounded headlines, and ink-black rounded-rectangle actions. Story text is the only serif."
colors:
  primary: "#1B1B1D"
  accent: "#8B63D9"
  light:
    canvas: "#FDF4E7"
    surface: "#FFFDF9"
    well: "#F5E9D8"
    hairline: "#EADFCF"
    ink: "#1B1B1D"
    text: "#2E2B28"
    secondary: "#756D64"
    tertiary: "#A69C90"
    peach-a: "#F7B48C"
    peach-b: "#F2A070"
    butter-a: "#FFEDB0"
    butter-b: "#FFD27C"
    lilac-a: "#E6D3FC"
    lilac-b: "#D2B3F6"
    pink-a: "#FBC4DA"
    pink-b: "#F7A6C6"
    mint-a: "#CDEBD8"
    mint-b: "#A9DBC0"
  dark:
    canvas: "#1A1613"
    surface: "#26211C"
    well: "#312A24"
    hairline: "#3D352D"
    ink: "#FBF3E8"
    text: "#EBE2D6"
    secondary: "#A99E91"
    tertiary: "#766C61"
    peach-a: "#C98459"
    peach-b: "#B26A41"
    butter-a: "#C9A64F"
    butter-b: "#B0862F"
    lilac-a: "#8F74C4"
    lilac-b: "#7557AE"
    pink-a: "#C27A99"
    pink-b: "#A85D80"
    mint-a: "#6FA98A"
    mint-b: "#4F8A6C"
typography:
  display: { fontFamily: SF Pro Rounded, fontSize: 29px, fontWeight: 800, lineHeight: 1.15, letterSpacing: -0.4px }
  figure: { fontFamily: SF Pro Rounded, fontSize: 58px, fontWeight: 800, lineHeight: 1.0, letterSpacing: -1.5px }
  card-title: { fontFamily: SF Pro Rounded, fontSize: 25px, fontWeight: 700, lineHeight: 1.15 }
  section: { fontFamily: SF Pro Rounded, fontSize: 20px, fontWeight: 700, lineHeight: 1.2 }
  row-title: { fontFamily: SF Pro Rounded, fontSize: 16px, fontWeight: 700, lineHeight: 1.25 }
  reading: { fontFamily: New York, fontSize: 21px, fontWeight: 400, lineHeight: 1.5 }
  body: { fontFamily: SF Pro Rounded, fontSize: 16px, fontWeight: 500, lineHeight: 1.35 }
  button: { fontFamily: SF Pro Rounded, fontSize: 18px, fontWeight: 700, lineHeight: 1.0 }
  meta: { fontFamily: SF Pro Rounded, fontSize: 13px, fontWeight: 600, lineHeight: 1.3 }
  badge: { fontFamily: SF Pro Rounded, fontSize: 11px, fontWeight: 700, lineHeight: 1.0 }
rounded:
  cover: 10px
  button: 17px
  chip-button: 13px
  panel: 20px
  card: 22px
  tilt-card: 26px
  tab-bar: 23px
  pill: 9999px
spacing:
  margin: 20px
  tilt-margin: 22px
  card-padding: 20px
  card-gap: 12px
  section-gap: 34px
  tilt-angle: -4deg
  ghost-drop: 5px
  button-height: 56px
  tab-height: 60px
---

# Design System: Sorbet Tilt (iOS)

All dimensions are iOS points (front matter writes `px`; 1px = 1pt). Reference device: iPhone 17 Pro, 402pt wide. Light mode is the designed mode.

## 1. Visual Theme & Atmosphere

Sorbet Tilt feels like a paperback left on a sunny café table. The canvas is a warm cream (`#FDF4E7`) from edge to edge. On it sit a few generous, soft-cornered cards filled with sorbet gradients — peach, butter, lilac — and nothing has a hard drop shadow.

The signature move is **the tilt**: every hero card rests on a second, flat-coloured card of the same size rotated about −4° behind it, so two pastel corners poke out top-right and bottom-left. The pair always uses two different sorbets (peach on pink, lilac on butter, butter on peach). It makes a static screen feel like a hand-dealt stack of flashcards.

Type is heavy, rounded and friendly; headlines are centred on onboarding and left-aligned everywhere else. Ink black (`#1B1B1D`) carries all text and every primary action. Colour never appears on a button — it lives in card fills, book covers and flags. Story text is the single exception to the rounded voice: it is set in a serif so the reader feels like a book.

**Key Characteristics:**
- Cream canvas `#FDF4E7`; no white backgrounds, no grey
- Tilted pair: gradient card (26pt radius) over a ghost card rotated −2.5° to −4.5°, dropped 5pt
- Illustrated book covers (flat gradient + simple geometric motif) with a black `B1` capsule overlapping the top-right corner
- Ink-black rounded-rectangle buttons with white heavy labels; secondary action is plain bold text
- Tapped word = lilac highlight in the text + a white definition card with a small diamond pointer
- Floating cream tab bar; selected tab expands into a black rounded pill with its label

## 2. Color Palette & Roles

### Ink & neutrals
- **Ink** `#1B1B1D`: headlines, figures, primary buttons, level badges, played waveform, "today" bar.
- **Text** `#2E2B28`: story paragraphs.
- **Secondary** `#756D64`: authors, dates, metadata.
- **Canvas** `#FDF4E7`, **Surface** `#FFFDF9` (list rows, definition card, tab bar), **Well** `#F5E9D8` (icon buttons, empty tracks), **Hairline** `#EADFCF` at 1pt.

### Sorbets (fills only)
- **Peach** `#F7B48C → #F2A070`: onboarding hero, the vocabulary hero, history bars.
- **Butter** `#FFEDB0 → #FFD27C`: inset demo panels, the audio player, streak tile.
- **Lilac** `#E6D3FC → #D2B3F6`: "keep reading" card, word highlight (`#E6D3FC`), listening tile.
- **Pink** `#FBC4DA` and **Mint** `#CDEBD8`: ghost cards and covers only.
- **Violet** `#8B63D9`: the one saturated accent, used for a chapter eyebrow. Never a fill larger than a line of text.

On a sorbet card, text is Ink at 100% (titles) or 70–78% (support copy); translucent white (55–70%) makes tracks and small chips. Ink on Canvas is roughly 15:1; Ink on Peach-B roughly 8:1.

## 3. Typography & Hierarchy

| Role | Font | Size | Weight | Tracking | Use |
|---|---|---|---|---|---|
| Display | SF Pro Rounded | 27–29pt | 800 | −0.4 | Screen titles, onboarding headline |
| Figure | SF Pro Rounded | 58pt | 800 | −1.5 | The hero number; unit beside it at 17pt 700 |
| Card Title | SF Pro Rounded | 23–25pt | 700–800 | −0.3 | Titles inside tilt cards |
| Section | SF Pro Rounded | 20pt | 700 | 0 | Shelf headings |
| Reading | New York | 21pt | 400 | 0 | Story text, 10pt extra line spacing |
| Button | SF Pro Rounded | 18pt (14pt compact) | 700 | 0 | Action labels |
| Meta | SF Pro Rounded | 12–14pt | 600 | 0 | Authors, counts, times |
| Badge | SF Pro Rounded | 11pt | 700 | 0 | Level capsule |


## 4. Component & Surface Craft

- **Tilt card**: content on a gradient `RoundedRectangle` (26–28pt continuous); behind it a same-size flat sorbet rotated −4° and offset 5pt down. Side margin 22pt so the ghost corners are not clipped. No shadow, no border.
- **Book cover**: 1:1.4, corner radius 9% of width, two-stop vertical gradient, Canvas motif in the lower half (lighthouse, sun and hills, crescent, peaks, waves), heavy rounded title top-left. Shadow `#6B4A2A 18% / r8 / y5`.
- **Level badge**: Ink capsule, 20pt tall, white 11pt bold; offset +7/−7 so it overlaps the cover corner.
- **Primary button**: 56pt tall, 17pt radius, Ink fill, white label. Compact version 38–40pt tall with 13pt radius. Secondary beside it: Well or 70% white fill, Ink label.
- **List row**: Surface, 20pt radius, 1pt hairline, 12pt padding: 46pt cover, title + meta, badge, 34pt Well circle with `plus`.
- **Definition card**: Surface, 22pt radius, shadow `#6B4A2A 14% / r20 / y10`, 16pt rotated-square pointer on the top edge, centred under the tapped word.
- **Tab bar**: floating Surface bar, 23pt radius, 7pt inner padding, soft warm shadow; selected item is a 46pt Ink pill with icon + label, others are icon only in Secondary.

## 5. Layout, Spacing & Rhythm

- Screen margin 20pt; tilt cards 22pt. Card padding 18–22pt.
- Title block sits 8pt below the safe area; the first tilt card 26pt below the chips; add 26pt after any tilt card so its ghost corner clears the next element.
- Section gap 34pt; rows and plain cards 10–12pt apart.
- One tilt card per screen above the fold (the reader's player is the tilt card there). Everything else is flat.

## 6. Data, Media & Interactive States

- **Level track**: five equal capsule segments (A1–C1), 8pt tall, 50% white track, Ink fill; the current level label goes heavy.
- **Daily bars**: 9pt-radius columns, peach gradient for past days, Ink for today, Well stub for a missed day; value printed above each bar, weekday below.
- **Deck split**: one 14pt bar in three rounded segments with 3pt gaps — Ink (known), lilac (learning), butter (new) — each with a dot, label and count underneath.
- **Waveform**: 46 capsules; played portion Ink, remainder Ink 22%.
- **Word states**: tapped = lilac background; already in deck = single underline.

## 7. Do's & Don'ts

**Do**
- Pair every hero card with a ghost of a different sorbet, and keep the angle between −2.5° and −4.5°.
- Keep buttons black; let cards and covers carry all the colour.
- Use the serif only for story text.

**Don't**
- Don't tilt the content card itself — only the ghost rotates.
- Don't stack two tilt cards in view at once.
- Don't use pure white or grey page backgrounds, or hard grey shadows.
- Don't colour a button with a sorbet or the violet accent.
