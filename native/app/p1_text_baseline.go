package app

import (
	"math"

	"github.com/egoist/mygo/ui"
)

// Where a line of text's baseline falls in its line box, as Chrome and as MyGo
// put it (P1). Both centre the font's box in the line box; the two disagree
// because they centre **other metrics and snap differently**:
//
//   - Chrome rounds the font's metrics to whole pixels first (Inter at 12px:
//     ascent 12, descent 3 — at 13px 13/3, at 24px 23/6) and floors the
//     half-leading: baseline = floor((lh − A − D) / 2) + A.
//   - MyGo centres Core Text's fractional metrics (11.625 and 2.895 at 12px)
//     and rounds the baseline up to the pixel row when it paints.
//
// The glyphs themselves are painted identically — set both at the same baseline
// and their ink differs by 0.002px — so the whole difference is the row the
// baseline lands on: 1px low in MyGo at the line heights the renderer uses
// (12px/18, 12px/1.4 = 16.8, 12px/20, 11px/16.5 …) and equal at 15/17/19. That
// is why views had taken to lifting paragraphs by hand (72 places, each its
// own). This file is the one answer: p1TextLift is the exact sub-pixel shift
// that puts a line on Chrome's baseline.
//
// MyGo rounds the line's baseline up (13.365 paints on row 14 at 12px/18) and a
// Translate moves it by exactly what it is given (measured to 0.001px), so the
// lift is whole pixels — but it is one rule for every view rather than a guess
// per paragraph.
//
// What this file is NOT for: line height rounding. A paragraph at
// FixedLineHeight(16.8) advances 16.8 per line in both — measured over ten
// wrapped lines, both end on the same row (43 60 77 94 110 127 144 161 178 194
// against 43 60 77 93 110 127 144 161 177 194); they differ only in which line
// absorbs the 0.8, at most 1px, and it comes back. Rounding FixedLineHeight to
// 17 would add 0.2 a line and lose that. A block that needs a pixel more than
// the text inside it (a panel whose box sits high) wants the pixel on the box —
// not on the line height, and not in p1TextLift.
//
// Oracle: parity/oracle/p1-baseline.mjs shoots Chrome's rows for
// parity/p1-baseline-cases.json; p1_baseline_oracle_test.go scans that picture
// beside MyGo's, row by row.

// p1ChromeMetrics is the ascent and descent Chrome lays Inter at, size DIPs
// tall: the font's hhea metrics rounded to whole pixels, as Blink does.
func p1ChromeMetrics(size float32) (ascent, descent float64) {
	return math.Round(float64(size) * 0.96875), math.Round(float64(size) * 0.24121)
}

// p1MygoMetrics is what MyGo centres: Core Text's fractional metrics.
func p1MygoMetrics(size float32) (ascent, descent float64) {
	return float64(size) * 0.96875, float64(size) * 0.24121
}

// p1ChromeBaseline is where Chrome puts a line's baseline in a line box of
// lineHeight DIPs: the half-leading floored, then the ascent.
func p1ChromeBaseline(size, lineHeight float32) float64 {
	a, d := p1ChromeMetrics(size)
	return math.Floor((float64(lineHeight)-a-d)/2) + a
}

// p1MygoBaseline is where MyGo paints a line's baseline: its centred fractional
// baseline rounded up to the pixel row it draws on (measured: a 12px line at 18
// has its baseline at 13.365 and its glyphs on row 14).
func p1MygoBaseline(size, lineHeight float32) float64 {
	a, d := p1MygoMetrics(size)
	return math.Ceil((float64(lineHeight)-a-d)/2 + a)
}

// p1TextLift is how far to translate a line of size at line-height lineHeight so
// its baseline stands where Chrome's does: 0 at 12px/15 and 12px/17, −1 at
// 12px/16, 12px/16.8 (1.4), 12px/18 and 12px/20 — the whole of the "body text
// sits a pixel low" that each view was lifting by hand.
func p1TextLift(size, lineHeight float32) float32 {
	return float32(p1ChromeBaseline(size, lineHeight) - p1MygoBaseline(size, lineHeight))
}

// p1BodyLift applies p1TextLift to a text: body copy (12px Inter in the
// renderer's .cr-* sheets) drawn on Chrome's baseline, in place of the per-view
// +1 lifts.
func p1BodyLift(e ui.Element, size, lineHeight float32) ui.Element {
	return e.Translate(0, p1TextLift(size, lineHeight))
}

// p1Body is a paragraph of body text as Chrome lays it: size, line-height in
// DIPs, wrapped at w, its first baseline on Chrome's row (and the lines after it
// one line-height apart, as both stack them).
func p1Body(c *ui.Context, text string, size, lineHeight float32, col ui.Color, w float32) ui.Element {
	return p1BodyLift(ui.Text(c, text).Font(Sans).FontSize(size).FixedLineHeight(lineHeight).TextColor(col).Wrap().Width(w), size, lineHeight).Label(text)
}
