package app

import (
	"context"
	"encoding/json"
	"errors"
	"maps"
	"os"
	"slices"
	"sync"
	"testing"
	"time"

	"github.com/cookrew/cookrew-app/native/core/api"
	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// lightTurn is the pair both sides are held to (tests/stream-light.test.ts makes the light one).
func lightTurn(t *testing.T) (whole, light map[string]any) {
	t.Helper()
	raw, err := os.ReadFile("testdata/light-turn.json")
	if err != nil {
		t.Fatal(err)
	}
	var pair struct{ Whole, Light map[string]any }
	if err := json.Unmarshal(raw, &pair); err != nil {
		t.Fatal(err)
	}
	return pair.Whole, pair.Light
}

func turnOf(t *testing.T, fields map[string]any) TraceBlock {
	t.Helper()
	raw, _ := json.Marshal(fields)
	var b TraceBlock
	if err := json.Unmarshal(raw, &b); err != nil {
		t.Fatal(err)
	}
	return b
}

// stepsSource is a machine with a conversation of one turn that took steps. An old one does not
// know `light` and sends the turn whole.
type stepsSource struct {
	source.Source
	whole, light map[string]any
	old          bool
	gate         chan struct{} // a whole page waits for it
	mu           sync.Mutex
	asked        []source.Cursor
	fails        bool
	tails        chan map[string]any
}

func (d *stepsSource) turn(light bool) map[string]any {
	if light && !d.old {
		return d.light
	}
	return d.whole
}

func (d *stepsSource) StreamOpenWithWindow(context.Context, string, string) (api.Tagged, error) {
	tail := map[string]any{"block": d.whole, "final": true, "total": 1}
	if !d.old {
		tail = map[string]any{"block": nil, "held": "u1", "final": true, "total": 1}
	}
	raw, err := json.Marshal(map[string]any{"index": []any{map[string]any{"identity": "u1", "ordinal": 1, "promptHead": "Fix the build"}},
		"tail": tail, "window": map[string]any{"blocks": []any{d.turn(true)}, "total": 1}})
	return api.Tagged{Body: raw}, err
}

func (d *stepsSource) StreamBlocks(ctx context.Context, _ string, c source.Cursor) (json.RawMessage, error) {
	d.mu.Lock()
	d.asked = append(d.asked, c)
	fails, gate := d.fails, d.gate
	d.mu.Unlock()
	if !c.Light {
		select {
		case <-gate:
		case <-ctx.Done():
			return nil, ctx.Err()
		}
	}
	if fails {
		return nil, errors.New("no answer")
	}
	return json.Marshal(map[string]any{"blocks": []any{d.turn(c.Light)}, "total": 1})
}

func (d *stepsSource) FollowTail(ctx context.Context, _ string, _ bool, fn func(json.RawMessage)) {
	for {
		select {
		case tail := <-d.tails:
			raw, _ := json.Marshal(tail)
			fn(raw)
		case <-ctx.Done():
			return
		}
	}
}

func (d *stepsSource) reads() int {
	d.mu.Lock()
	defer d.mu.Unlock()
	return len(d.asked)
}

func stepsWorld(t *testing.T, sw *sourceWorld, old bool) *stepsSource {
	t.Helper()
	whole, light := lightTurn(t)
	d := &stepsSource{Source: sw.s.src, whole: whole, light: light, old: old, gate: make(chan struct{}), tails: make(chan map[string]any)}
	sw.s.src = d
	sw.s.openFull("rr-reviewer")
	sw.settle()
	if sw.s.chat == nil || !sw.s.chat.loaded || !sw.tt.HasText("Fixed it.") {
		t.Fatalf("the conversation is not open: %q", sw.tt.Texts())
	}
	return d
}

func (sw *sourceWorld) press(t *testing.T, label string) {
	t.Helper()
	r := keysOf(t, sw.tt, label)[label]
	sw.tt.ClickAt(r.X+r.W/2, r.Y+r.H/2)
	sw.settle()
}

// until settles the page again while ready does not hold: what crosses a goroutine (a picture read
// and decoded) lands in its own time, which one settle does not span on a busy machine.
func (sw *sourceWorld) until(t *testing.T, what string, ready func() bool) {
	t.Helper()
	deadline := time.Now().Add(10 * testSlow * time.Second)
	for sw.settle(); !ready(); sw.settle() {
		if time.Now().After(deadline) {
			t.Fatalf("waiting for %s: %q", what, sw.tt.Texts())
		}
	}
}

func wantTexts(t *testing.T, tt *ui.Tester, there bool, words ...string) {
	t.Helper()
	for _, w := range words {
		if tt.HasText(w) != there {
			t.Fatalf("%q on the screen: %v, want %v: %q", w, !there, there, tt.Texts())
		}
	}
}

// A folded turn says how many steps it took; opened, it says it reads them and then shows them.
func TestAFoldReadsItsStepsWhenOpened(t *testing.T) {
	onEverySource(t, 1440, func(t *testing.T, sw *sourceWorld) {
		d := stepsWorld(t, sw, false)
		wantTexts(t, sw.tt, true, "Thought · 3 tool calls")
		if d.reads() != 0 || sw.s.chat.final != true {
			t.Fatalf("a closed fold read %d pages, final %v", d.reads(), sw.s.chat.final)
		}
		sw.press(t, "Steps")
		wantTexts(t, sw.tt, true, "Reading the steps…")
		wantTexts(t, sw.tt, false, "error: missing file")
		close(d.gate)
		sw.settle()
		wantTexts(t, sw.tt, true, "error: missing file")
		wantTexts(t, sw.tt, false, "Reading the steps…")
		if got := d.asked; len(got) != 1 || got[0].Light {
			t.Fatalf("asked %+v, want the turn whole, once", got)
		}
		// Following on, the turn keeps what was read of it: nothing is asked again.
		d.tails <- map[string]any{"block": d.light, "final": true, "total": 1}
		sw.settle()
		wantTexts(t, sw.tt, true, "error: missing file")
		if d.reads() != 1 {
			t.Fatalf("the same turn was read %d times", d.reads())
		}
		// Its next step comes while the last read is still out: what was read stays, with no line over it.
		d.mu.Lock()
		d.gate = make(chan struct{})
		d.mu.Unlock()
		grown := maps.Clone(d.light)
		grown["reply"], grown["activity"] = "Looking.\n\nFixed it.\n\nOne more.", append(slices.Clone(d.light["activity"].([]any)), map[string]any{"tool": "Grep", "at": 30})
		d.tails <- map[string]any{"block": grown, "final": false, "total": 1}
		sw.settle()
		wantTexts(t, sw.tt, true, "error: missing file", "Grep")
		wantTexts(t, sw.tt, false, "Reading the steps…")
		if d.reads() != 2 {
			t.Fatalf("a step that came was read by %d asks, want one more", d.reads()-1)
		}
	})
}

// The log shows every step, so it reads the turns it shows whole.
func TestTheLogReadsItsStepsOnEverySource(t *testing.T) {
	onEverySource(t, 1440, func(t *testing.T, sw *sourceWorld) {
		d := stepsWorld(t, sw, false)
		close(d.gate)
		sw.s.look = LookLog
		sw.settle()
		wantTexts(t, sw.tt, true, "error: missing file", "ok")
		if d.reads() != 1 {
			t.Fatalf("read %d pages", d.reads())
		}
	})
}

// A machine that does not know `light` sends whole turns: they show at once, nothing is asked.
func TestAnOlderMachinesStepsShowAtOnce(t *testing.T) {
	onEverySource(t, 1440, func(t *testing.T, sw *sourceWorld) {
		d := stepsWorld(t, sw, true)
		wantTexts(t, sw.tt, true, "Thought · 3 tool calls")
		sw.press(t, "Steps")
		wantTexts(t, sw.tt, true, "error: missing file")
		wantTexts(t, sw.tt, false, "Reading the steps…")
		if d.reads() != 0 {
			t.Fatalf("read %d pages", d.reads())
		}
	})
}

// Steps that could not be read say so, are not asked for again by themselves, and are on a press.
func TestStepsNotReadCanBeAskedAgain(t *testing.T) {
	sw := newSourceWorld(t, sourcePhone, 420)
	d := stepsWorld(t, sw, false)
	close(d.gate)
	d.fails = true
	sw.press(t, "Steps")
	wantTexts(t, sw.tt, true, "The steps could not be read. Press to read them again.")
	if d.reads() != 1 {
		t.Fatalf("a failed read was asked %d times", d.reads())
	}
	d.mu.Lock()
	d.fails = false
	d.mu.Unlock()
	sw.press(t, "The steps could not be read. Press to read them again.")
	wantTexts(t, sw.tt, true, "error: missing file")
}

func TestALightTurnKeepsTheWordsReadOfIt(t *testing.T) {
	w, l := lightTurn(t)
	whole, light := turnOf(t, w), turnOf(t, l)
	if got := withSteps(light, whole); got.Light || got.Activity[0].Result != "error: missing file" || got.Thoughts[0].Text != whole.Thoughts[0].Text {
		t.Fatalf("the same turn is not whole again: %+v", got)
	}
	if light.Activity[0].Result != "" {
		t.Fatal("the light turn itself was written")
	}
	// A result landed on a call already read, and a new call: both are missing.
	landed := light
	landed.Results = 3
	if got := withSteps(landed, whole); !got.Light || got.Activity[2].Result != "ok" {
		t.Fatalf("a result that landed is not missed: %+v", got)
	}
	grown := light
	grown.Activity = append(slices.Clone(light.Activity), ToolCall{Tool: "Read", Args: "b.ts"})
	if got := withSteps(grown, whole); !got.Light || got.Activity[3].Args != "b.ts" || got.Activity[0].Args != "run the build" {
		t.Fatalf("a call that came is not missed: %+v", got)
	}
	// The turn went on while it was read: it stays where it is now, with the words that came.
	m := &chatModel{open: map[string]bool{}, blocks: []TraceBlock{grown}, stuck: true}
	m.takeSteps(blockPage{Blocks: []TraceBlock{whole}, Total: 1}, []TraceBlock{light})
	if b := m.blocks[0]; len(b.Activity) != 4 || !b.Light || b.Activity[0].Result == "" {
		t.Fatalf("an older answer took the turn back: %+v", b)
	}
	// Not changed since it was asked for, the answer is the turn.
	m.blocks = []TraceBlock{light}
	m.takeSteps(blockPage{Blocks: []TraceBlock{whole}, Total: 1}, []TraceBlock{light})
	if m.blocks[0].Light {
		t.Fatal("the turn read whole is still light")
	}
}

// Every turn far from the newest is read by a page that is that turn.
func TestAStepsPageIsTheTurnsOwn(t *testing.T) {
	m := &chatModel{index: []StreamCheckpoint{{Identity: "t21", Ordinal: 21}, {Identity: "t22", Ordinal: 22}, {Identity: "t23", Ordinal: 23}}}
	for ordinal, want := range map[int]source.Cursor{22: {After: "t21", Limit: 1}, 21: {Before: "t22", Limit: 1}, 1: {Limit: 1}} {
		if got := m.cursorOf(ordinal); got != want {
			t.Errorf("T%d is read by %+v, want %+v", ordinal, got, want)
		}
	}
}
