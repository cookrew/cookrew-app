package app

import (
	"context"
	"encoding/json"
	"errors"
	"sync"
	"testing"
	"time"

	"github.com/cookrew/cookrew-app/native/core/api"
	"github.com/cookrew/cookrew-app/native/core/source"
)

// A conversation opened before is there at once, and an unchanged one costs nothing to open again.
func TestOpeningAgainSendsNothingWhenNothingChanged(t *testing.T) {
	onEverySource(t, 1440, func(t *testing.T, sw *sourceWorld) {
		d := gapWorld(t, sw, 5)
		sent := d.sent
		again := func() {
			t.Helper()
			sw.s.openFull("rr-planner")
			sw.settle()
			sw.s.openFull("rr-reviewer")
			sw.tt.Frame()
			wantTexts(t, sw.tt, true, "Said 5.")
			sw.settle()
		}
		again()
		if d.sent != sent || !sw.s.chat.asked.IsZero() {
			t.Fatalf("opening again sent %d bytes, still asking %v", d.sent-sent, !sw.s.chat.asked.IsZero())
		}
		d.add(6, 7)
		again()
		if d.sent == sent {
			t.Fatal("a conversation that went on was not sent")
		}
		d.holds(t, sw)
	})
}

// A reader who went far back let go of the newest page: it is asked for whole.
func TestATagIsOnlyForAPageStillHeld(t *testing.T) {
	m := &chatModel{loaded: true, tag: "x", index: []StreamCheckpoint{{Identity: "a", Ordinal: 1}, {Identity: "b", Ordinal: 2}}, blocks: []TraceBlock{{ID: "a", Ordinal: 1}, {ID: "b", Ordinal: 2}}}
	if m.heldTag() != "x" {
		t.Fatal("a page held whole is not named")
	}
	m.blocks = m.blocks[1:]
	if m.heldTag() != "" {
		t.Fatal("a page let go of is named")
	}
}

// olderHost answers its opening without the page, which it sends when the test lets it.
type olderHost struct {
	*gapSource
	page chan struct{}
}

func (d olderHost) StreamOpenWithWindow(ctx context.Context, id, _ string) (api.Tagged, error) {
	answer, err := d.gapSource.StreamOpenWithWindow(ctx, id, "")
	var open map[string]json.RawMessage
	json.Unmarshal(answer.Body, &open)
	delete(open, "window")
	answer.Body, _ = json.Marshal(open)
	return answer, err
}

func (d olderHost) StreamBlocks(ctx context.Context, id string, c source.Cursor) (json.RawMessage, error) {
	raw, err := d.gapSource.StreamBlocks(ctx, id, c) // read now, there later: older than what is told meanwhile
	select {
	case <-d.page:
	case <-ctx.Done():
	}
	return raw, err
}

// The follower does not wait for the page above the newest turn, and the page does not take back
// what the follower told while it was on its way.
func TestFollowingDoesNotWaitForHistory(t *testing.T) {
	sw := newSourceWorld(t, sourcePhone, 420)
	d := &gapSource{Source: sw.s.src, tails: make(chan json.RawMessage)}
	d.add(1, 4)
	d.turns = append(d.turns, gapTurn(5, "t5", "Half", false))
	old := olderHost{gapSource: d, page: make(chan struct{})}
	sw.s.src = old
	sw.s.openFull("rr-reviewer")
	sw.settle()
	d.mu.Lock()
	d.turns[4] = gapTurn(5, "t5", "Half and the rest.", true)
	d.mu.Unlock()
	d.look() // blocks until the follower takes it: before the page is here
	sw.settle()
	wantTexts(t, sw.tt, true, "Half and the rest.")
	close(old.page)
	sw.settle()
	d.holds(t, sw)
	if !sw.s.chat.final {
		t.Fatal("the turn's end was taken back")
	}
}

// slowHost does not answer until it is let, or fails.
type slowHost struct {
	*gapSource
	mu     sync.Mutex
	silent bool
	fails  bool
	asks   int
}

func (d *slowHost) set(silent, fails bool) {
	d.mu.Lock()
	d.silent, d.fails = silent, fails
	d.mu.Unlock()
}

func (d *slowHost) StreamOpenWithWindow(ctx context.Context, id, tag string) (api.Tagged, error) {
	d.mu.Lock()
	d.asks++
	silent, fails := d.silent, d.fails
	d.mu.Unlock()
	if silent {
		<-ctx.Done()
		return api.Tagged{}, ctx.Err()
	}
	if fails {
		return api.Tagged{}, errors.New("no line")
	}
	return d.gapSource.StreamOpenWithWindow(ctx, id, tag)
}

func (d *slowHost) StreamOpen(context.Context, string) (json.RawMessage, error) {
	return nil, errors.New("no line")
}

func slowWorld(t *testing.T, silent, fails bool) (*sourceWorld, *slowHost) {
	sw := newSourceWorld(t, sourcePhone, 420)
	d := &slowHost{gapSource: &gapSource{Source: sw.s.src, tails: make(chan json.RawMessage)}, silent: silent, fails: fails}
	d.add(1, 3)
	sw.s.src = d
	sw.s.slips.hist = nil // nothing of the feed's stands in for it
	sw.s.openFull("rr-reviewer")
	sw.settle()
	return sw, d
}

const chatSlowWords = "Reading the conversation takes long. The line to the machine may be slow, or gone."

// An opening that is not answered says so, and is asked again on a press.
func TestAnOpeningThatTakesLongCanBeAskedAgain(t *testing.T) {
	sw, d := slowWorld(t, true, false)
	wantTexts(t, sw.tt, true, "Reading the conversation…")
	wantTexts(t, sw.tt, false, "Ask again")
	sw.s.chat.asked = time.Now().Add(-chatSlowAfter)
	sw.settle()
	wantTexts(t, sw.tt, true, chatSlowWords, "Ask again")
	d.set(false, false)
	sw.press(t, "Ask again")
	wantTexts(t, sw.tt, true, "Said 3.")
	wantTexts(t, sw.tt, false, "Ask again")
	// The same under turns that are shown already.
	d.set(true, false)
	sw.s.askChatAgain(sw.s.chat)
	sw.s.chat.asked = time.Now().Add(-chatSlowAfter)
	sw.settle()
	wantTexts(t, sw.tt, true, "Said 3.", "Reading what is newer takes long.", "Ask again")
}

// One that failed is asked again on a press, and by itself when the line is back.
func TestAnOpeningThatFailedIsMadeAgain(t *testing.T) {
	sw, d := slowWorld(t, false, true)
	wantTexts(t, sw.tt, true, "The conversation cannot be read: no line", "Ask again")
	sw.press(t, "Ask again")
	wantTexts(t, sw.tt, true, "The conversation cannot be read: no line")
	d.set(false, false)
	d.look()
	sw.settle()
	d.holds(t, sw)
	wantTexts(t, sw.tt, true, "Said 1.", "Said 3.")
	wantTexts(t, sw.tt, false, "Ask again")
}
