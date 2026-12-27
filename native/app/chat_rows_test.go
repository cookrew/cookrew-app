package app

import (
	"encoding/json"
	"fmt"
	"image"
	"strings"
	"testing"

	"github.com/egoist/mygo/ui"
)

// rowsWorld is a conversation of n turns, each of another height, open on a phone.
func rowsWorld(t *testing.T, n int) (*sourceWorld, *gapSource) {
	t.Helper()
	sw := newSourceWorld(t, sourcePhone, 420)
	d := &gapSource{Source: sw.s.src, tails: make(chan json.RawMessage)}
	for o := 1; o <= n; o++ {
		reply := fmt.Sprintf("Said %d.\n\n%s\n\n- one\n- two `code`", o, strings.Repeat("Words that wrap over lines. ", 1+o*7%23))
		b := gapTurn(o, fmt.Sprintf("t%d", o), reply, true)
		if o%3 == 0 {
			b.Activity = []ToolCall{{Tool: "Bash", Args: "npm test", Result: "ok"}}
		}
		d.turns = append(d.turns, b)
	}
	sw.s.src = d
	sw.s.openFull("rr-reviewer")
	sw.settle()
	return sw, d
}

// A phone builds the turns in sight, and shows at every place what it would show having built them all.
func TestAPhoneBuildsTheTurnsInSight(t *testing.T) {
	var view ui.Rect // the conversation's own part: the faces around it move by themselves
	shots := func(dense bool) (out []image.Image, built []int) {
		rowsDense = dense
		defer func() { rowsDense = false }()
		sw, _ := rowsWorld(t, traceWindow)
		m := sw.s.chat
		look := func() {
			for i := 0; i < 4; i++ {
				sw.tt.Frame()
			}
			out, view = append(out, sw.tt.Image()), m.viewR
			n := 0
			for o := 1; o <= traceWindow; o++ {
				if sw.tt.HasText(fmt.Sprintf("Said %d.", o)) {
					n++
				}
			}
			built = append(built, n)
		}
		look()
		m.stuck = false
		for y := m.scroll.MaxY; y > 0; y -= 333 {
			m.stuck, m.scroll.Y = false, y
			look()
		}
		m.stuck, m.scroll.Y = false, 0
		look()
		return out, built
	}
	dense, all := shots(true)
	sparse, built := shots(false)
	if len(dense) != len(sparse) || len(dense) < 8 {
		t.Fatalf("%d places with every turn built, %d without", len(dense), len(sparse))
	}
	for i := range dense {
		if where := imagesDiffer(dense[i], sparse[i], view); !where.Empty() {
			t.Errorf("place %d is another picture in %v (%d turns built of %d)", i, where, built[i], all[i])
		}
		if built[i] == 0 || built[i] >= all[i] || all[i] != traceWindow {
			t.Errorf("place %d: %d turns built, %d when all are", i, built[i], all[i])
		}
	}
}

// imagesDiffer is the box around every pixel of in that is not the same in both; the status line
// floating over its foot has a dot that breathes.
func imagesDiffer(a, b image.Image, in ui.Rect) (where image.Rectangle) {
	for y := int(in.Y); y < int(in.Y+in.H)-32; y++ {
		for x := int(in.X); x < int(in.X+in.W); x++ {
			if a.At(x, y) != b.At(x, y) {
				where = where.Union(image.Rect(x, y, x+1, y+1))
			}
		}
	}
	return where
}

// Words selected stay on the page, and are copied whole, wherever the view goes.
func TestSelectedWordsKeepTheirTurns(t *testing.T) {
	sw, _ := rowsWorld(t, traceWindow)
	r, ok := sw.tt.Find(fmt.Sprintf("Said %d.", traceWindow))
	if !ok {
		t.Fatalf("the newest turn is not shown: %q", sw.tt.Texts())
	}
	y := r.Y + r.H/2
	sw.tt.Press(r.X+1, y)
	sw.tt.Move(r.X+r.W/2, y)
	sw.tt.Move(r.X+r.W-1, y)
	sw.tt.Release(r.X+r.W-1, y)
	sw.tt.Frame()
	sw.s.chat.stuck, sw.s.chat.scroll.Y = false, 0
	for i := 0; i < 4; i++ {
		sw.tt.Frame()
	}
	sw.tt.Key(ui.Cmd, ui.KeyC)
	sw.tt.Frame()
	if got := sw.tt.Clipboard(); !strings.Contains(got, "Said 20") {
		t.Fatalf("copied %q", got)
	}
}

// The same words are parsed once; a turn that changed is cut again.
func TestATurnIsCutAgainWhenItChanged(t *testing.T) {
	m := &chatModel{}
	yes, no := true, false
	b := TraceBlock{ID: "a", Reply: "One", Activity: []ToolCall{{Tool: "Bash"}}, Final: &no}
	first := m.legsOf(b)
	if again := m.legsOf(b); &again[0] != &first[0] {
		t.Error("the same turn was cut twice")
	}
	for name, change := range map[string]func(*TraceBlock){
		"its reply": func(b *TraceBlock) { b.Reply = "One two" },
		"its end":   func(b *TraceBlock) { b.Final = &yes },
		"a step":    func(b *TraceBlock) { b.Activity = []ToolCall{{Tool: "Bash", Result: "ok"}} },
		"a thought": func(b *TraceBlock) { b.Thoughts = []Thought{{Text: "hm"}} },
		"words":     func(b *TraceBlock) { b.Added = []AddedPrompt{{Text: "and"}} },
	} {
		m.legsOf(b)
		next := b
		change(&next)
		got, want := m.legsOf(next), ChatLegsOf(next)
		if fmt.Sprintf("%+v", got[len(got)-1].Fold.Answer) != want[len(want)-1].Fold.Answer || len(got) != len(want) || &got[0] == &first[0] {
			t.Errorf("%s changed and the turn is the old one", name)
		}
	}
	if a, b := parsedMarkdown("# x\n\ny"), parsedMarkdown("# x\n\ny"); &a[0] != &b[0] || len(parsedMarkdown("z")) != 1 {
		t.Error("the same words were parsed twice")
	}
}
