package app

import (
	"context"
	"math"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// Files dragged onto the prompt (prompt/drop-zone.ts; GlobalPrompt.tsx ·
// useDropZone on the box, useDropOn on the folded face): a screenshot dropped
// on the open box, or on the folded face, goes into the draft of whoever the
// words go to, as the paperclip's picks do (use-prompt-attach.ts · dropFiles):
// a picture rides at the end, out of the words, another file goes in as its
// path, and a file macOS hands over only for the drag is saved first
// (pathsForDropped). Dropped on the folded face, the box opens with it.
//
// While a file hovers, the box wears the transcripts view's cue over it alone
// (global-prompt.css · .attach-drop-hint.cr-prompt-drop), and the face its own
// (prompt-face.css · .pf-dropping): the disc a size up under a gold coin with
// a dashed seal ring, DROP TO ATTACH over it.

// promptDropped attaches files dropped on the box or the folded face to the draft of to.
// A session served from elsewhere takes nothing here (PromptAgent.remote): it says why.
func (s *Store) promptDropped(to, name string, files []string) {
	if len(files) == 0 {
		return
	}
	if to != "" && s.p2ServedOf(to) != nil {
		s.promptError("Screenshots stay on this machine: " + name + " runs elsewhere.")
		return
	}
	// The console's and a phone's files are only bytes: each is saved (m17_attach.go · dropFiles).
	remote := dropsAreBytes
	s.attachInto(to, func(ctx context.Context, pr source.Prompting) ([]string, error) {
		return pathsForDropped(ctx, pr, files, remote)
	})
}

// promptDropCue is the box's cue, w×h over it (styles.css · .attach-drop-hint, global-prompt.css ·
// .cr-prompt-drop): the gold at 24% inside a 3px dashed seal-text edge that follows the box's
// round ends, and the label card in the middle, 6 12 in, centred. A drag of words alone
// (onlyWords) says it goes into the prompt; served elsewhere stops only files.
func (s *Store) promptDropCue(c *ui.Context, k Ink, w, h, radius float32, served, onlyWords bool) {
	words := "DROP TO ATTACH"
	switch {
	case onlyWords:
		words = "DROP INTO THE PROMPT"
	case served:
		words = "ATTACHMENTS STAY HERE — THIS TEAM RUNS ELSEWHERE"
	}
	ui.Box(c).Absolute().Left(0).Top(0).Size(w, h).ZIndex(20).PassThrough().HitTest(p6NoHit).Key("prompt-drop").
		Draw(func(p *ui.Painter, r ui.Rect) {
			p.Fill(r, k.Gold.Alpha(0.24), radius)
			p.StrokePath(dashedRoundRect(r, 3, radius, 6, 3), 3, k.SealText)
		}).AlignItems(ui.Center).Justify(ui.Center).Children(func() {
		ui.Row(c).Padding(6, 12).MaxWidth(w-12).Gap(0).AlignItems(ui.Center).Background(k.Card).Border(2, k.Rule).
			Shadow(3, 3, 0, 0, k.shadow(k.Rule)).PassThrough().Children(func() {
			ui.Box(c).Size(14, 14).Shrink(0).Translate(0, 0.5).Children(func() { k.CrGlyph(c, "attach", k.Ink, 14) })
			ui.Text(c, " "+words).Font(k.mono()).FontSize(12).LetterSpacing(k.track(1.68)).TextColor(k.Ink).TextAlign(ui.Center).Shrink(1).MinWidth(0)
		})
	})
}

// dashedRoundRect is a rounded rect's border of width bw as a dashed path along its middle line:
// the dashes fitted to the length, so the last meets the first, as Chrome closes a dashed border.
func dashedRoundRect(r ui.Rect, bw, radius, dash, gap float32) *ui.Path {
	half := bw / 2
	x0, y0, x1, y1 := r.X+half, r.Y+half, r.X+r.W-half, r.Y+r.H-half
	rad := max(0, min(radius-half, (x1-x0)/2, (y1-y0)/2))
	const kq = 0.5522847498 // a quarter circle as one cubic
	q := rad * kq
	path := new(ui.Path).Cap(ui.ButtCap).MoveTo(x0+rad, y0).
		LineTo(x1-rad, y0).CubeTo(x1-rad+q, y0, x1, y0+rad-q, x1, y0+rad).
		LineTo(x1, y1-rad).CubeTo(x1, y1-rad+q, x1-rad+q, y1, x1-rad, y1).
		LineTo(x0+rad, y1).CubeTo(x0+rad-q, y1, x0, y1-rad+q, x0, y1-rad).
		LineTo(x0, y0+rad).CubeTo(x0, y0+rad-q, x0+rad-q, y0, x0+rad, y0).Close()
	length := 2*(x1-x0-2*rad) + 2*(y1-y0-2*rad) + 2*math.Pi*rad
	n := float32(math.Max(1, math.Round(float64(length/(dash+gap)))))
	period := length / n
	return path.Dash(0, period*dash/(dash+gap), period*gap/(dash+gap))
}

// faceDropIn is prompt-face.css · pf-drop-in: the coin comes in from 80% and nothing over 160 ms, easing out.
var faceDropIn = ui.ElementTransition{Duration: 160 * time.Millisecond, Ease: ui.CubicBezier(0, 0, 0.58, 1), Colors: true,
	Enter: &ui.Motion{Opacity: 0, Scale: 0.8}}

// faceDropCue is the folded face's cue (prompt-face.css · .pf-face.pf-dropping .pf-drop-cue): a coin
// 3 past the 34 face, the gold mixed 88% with the card in a 2px dashed seal ring, the attach mark
// 16 in the ink on the gold; DROP TO ATTACH stands 8 over it, its right edge 6 past the coin's.
func faceDropCue(c *ui.Context, k Ink) {
	coin := ui.Box(c).Absolute().Left(-3).Top(-3).Size(40, 40).Radius(k.R(20)).Background(k.Gold.Mix(k.Card, 0.12)).
		AlignItems(ui.Center).Justify(ui.Center).PassThrough().HitTest(p6NoHit).Key("face-drop").Transition(faceDropIn)
	coin.Children(func() {
		p2DashedRing(c, 40, 2, k.Seal).Absolute().Left(0).Top(0)
		k.CrGlyph(c, "attach", k.OnGold, 16)
		// .pf-drop-words: 4 8 in, 6 round, the card in a hairline with the lift; 11px/1.2 mono at .14em.
		ui.Text(c, k.caps("DROP TO ATTACH")).Font(k.mono()).FontSize(11).LineHeight(1.2).LetterSpacing(k.track(1.54)).TextColor(k.Ink).NoWrap().
			Padding(4, 8).Radius(k.R(6)).Background(k.Card).InsetShadow(0, 0, 0, 1, k.Hair2).Shadow(0, 10, 28, 0, k.shadow(ui.RGB(40, 30, 15).Alpha(0.1))).
			Absolute().Right(-6).Bottom(40 + 8).PassThrough()
	})
}
