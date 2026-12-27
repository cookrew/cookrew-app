package app

import (
	"math"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// TEXT IN A BOX PINNED TO ITS LINES. Three boxes took their line count as the text's width over
// the box's: a line short wherever a word moves down whole, so the last line stood on the edge
// under it or was covered by what came next (the New device card's was the first found, F02-8).

// wrapCounts is the lines text takes drawn w wide (its wrapped height over one line's), and
// the count the width alone gives.
func wrapCounts(t *testing.T, text string, size, w float32) (drawn, byWidth float32) {
	t.Helper()
	tt := ui.NewTester(func(c *ui.Context) {
		RegisterFonts()
		ui.Column(c).Children(func() {
			ui.Text(c, text).Font(Mono).FontSize(size).Width(w)
			ui.Text(c, "one line").Font(Mono).FontSize(size).Width(w)
		})
		tw, _ := c.MeasureText(0, ui.Span{Text: text, Font: Mono, Size: size})
		byWidth = max(1, float32(math.Ceil(float64(tw/w))))
	}, int(w)+20, 3000)
	tt.Frame()
	all, ok := tt.Find(text)
	one, found := tt.Find("one line")
	if !ok || !found || one.H == 0 {
		t.Fatalf("could not measure %.40q", text)
	}
	return float32(math.Round(float64(all.H / one.H))), byWidth
}

// wordsCountedShort is a sentence the width alone counts a line short at this size and width.
func wordsCountedShort(t *testing.T, size, w float32) (string, float32) {
	t.Helper()
	for _, word := range []string{"connection ", "announcement ", "unreachable ", "the "} {
		for n := 8; n < 40; n++ {
			text := strings.TrimSpace(strings.Repeat(word, n))
			if drawn, byWidth := wrapCounts(t, text, size, w); byWidth < drawn {
				return text, drawn
			}
		}
	}
	t.Fatalf("no sentence tells the two counts apart at %.0f wide", w)
	return "", 0
}

func TestAToastsDetailHasEveryLine(t *testing.T) {
	const body = 300 - 26 - 26 - 10 // the toast, less its padding, its coin and the gap
	detail, lines := wordsCountedShort(t, 11, body)
	s := p7Desk(t)
	s.addEventToast(cookrewEvent{Type: "connection.made", EntityID: "c1", EntityName: "Planner", WorkspaceID: "demo-ws", WorkspaceName: "Release Room", Details: &detail}, time.Now().UnixMilli())
	tt := ui.NewTester(s.View, 1180, 760)
	tt.Frame()
	r, ok := tt.Find(detail)
	if !ok {
		t.Fatalf("no detail in %q", tt.Texts())
	}
	if r.H < 14*lines-0.5 {
		t.Errorf("the detail takes %.0f lines and its box is %.1f high", lines, r.H)
	}
}

func TestAMovedDoorsRefusalHasEveryLine(t *testing.T) {
	const words = 300 - 58 // the notice, less its padding, its coin and the gap
	const before, after = "It did not come back — ", " may be offline, or cookrew.dev unreachable."
	by, bad, lines := "", "", float32(0)
	for n := 1; n < 40 && by == ""; n++ {
		name := "Studio" + strings.Repeat(" Workstation", n)
		if drawn, byWidth := wrapCounts(t, before+name+after, 10, words); byWidth < drawn {
			by, bad, lines = name, before+name+after, drawn
		}
	}
	if by == "" {
		t.Fatal("no name tells the two counts apart")
	}
	s := p7Desk(t)
	s.shell.doors = []source.MovedDoor{{Slug: "review-desk", Team: "Review Desk", By: by}}
	s.shell.doorFailed = "review-desk"
	tt := ui.NewTester(s.View, 1180, 760)
	tt.Frame()
	r, ok := tt.Find(bad)
	if !ok {
		t.Fatalf("no refusal in %q", tt.Texts())
	}
	if r.H < 14.5*lines-0.5 {
		t.Errorf("the refusal takes %.0f lines and its box is %.1f high", lines, r.H)
	}
}

func TestALanesAnswerIsCountedAsItWraps(t *testing.T) {
	text, lines := wordsCountedShort(t, 11, p7LaneW-18)
	answer := text + "\n" + text
	got := float32(0)
	tt := ui.NewTester(func(c *ui.Context) {
		RegisterFonts()
		got = p7Lines(c, answer, 11, p7LaneW-18)
	}, 10, 10)
	tt.Frame()
	if got != 2*lines {
		t.Errorf("two paragraphs of %.0f lines are counted as %.0f", lines, got)
	}
}

// A file with no picture, in the box, is its name: the × stood on the name (F09-8), and a
// long name was set a few letters to a line in a chip as narrow as a thumb.
func TestAFileChipsNameIsBesideItsX(t *testing.T) {
	asShipped(t)
	const short, next, long = "clip.mp4", "b.mov", "quarterly-review-screen-recording-2026.mp4"
	sw := newSourceWorld(t, sourcePhone, 390)
	dockMergedOn = true
	sw.s.openPrompt()
	*sw.s.promptDraft("") = "/tmp/a/" + short + " /tmp/a/" + next + " /tmp/a/" + long + " "
	for _, name := range []string{short, next, long} {
		sw.s.deep.pictures.get(imageRefKey(source.ImageRef{Path: "/tmp/a/" + name})).state = picMissing
	}
	sw.settle()
	writePNG(t, filepath.Join("..", "parity", "out", "file-chips-390.png"), sw.tt.Image())
	tops := map[string]float32{}
	for _, name := range []string{short, next, long} {
		off, ok := sw.tt.Access("Remove " + name)
		if !ok {
			t.Fatalf("no × for %s", name)
		}
		var chip, words ui.Rect
		for _, n := range sw.tt.AccessAll() {
			if n.Name != name {
				continue
			}
			if n.Bounds.W > chip.W {
				chip = n.Bounds
			}
			if words.W == 0 || n.Bounds.W < words.W {
				words = n.Bounds
			}
		}
		if chip.W == 0 || words.W == chip.W {
			t.Fatalf("%s: the chip is %+v and its words %+v", name, chip, words)
		}
		if words.X+words.W > off.Bounds.X+0.5 {
			t.Errorf("%s: the words end at %.1f, under the × at %.1f", name, words.X+words.W, off.Bounds.X)
		}
		tops[name] = chip.Y
		if chip.X+chip.W > 390 {
			t.Errorf("%s: the chip ends at %.1f, past the window", name, chip.X+chip.W)
		}
	}
	// Chips that fit side by side still stand in one row.
	if tops[short] != tops[next] {
		t.Errorf("two short chips stand at %.1f and %.1f", tops[short], tops[next])
	}
}
