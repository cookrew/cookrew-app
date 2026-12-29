package source

import (
	"net/http/httptest"
	"testing"
	"time"

	"github.com/cookrew/cookrew-app/native/core/api"
)

// A DIAL'S PATIENCE THAT RUNS OUT AS THE LINE COMES BACK. Stop cannot hold back a
// timer that has fired and waits for the lock the resume holds: its callback
// comes after the resume. It ended the patience all the same, so the line that
// had just come back was dropped and dialled once more. The timer's end is
// called here with the timer it belongs to, as it would come late.
func TestBridgeLinePatienceTakenAwayDoesNothing(t *testing.T) {
	f := &fakeBridge{t: t, streams: make(chan chan string, 4)}
	srv := httptest.NewServer(f)
	defer srv.Close()
	c := api.NewConsole(func() string { return "session" })
	c.Enter(api.Scope{Base: srv.URL})
	b := openBridge(c, "rr browser", CastHandlers{
		OnBeat:     func() {},
		OnResuming: func(bool) {},
		OnOpen:     func() {},
		OnClose:    func() {},
		OnMessage:  func(map[string]any) {},
	})
	defer b.Close()
	hello := sse("id", map[string]any{"id": "sess-1", "v": 2, "acks": true})
	first := <-f.streams
	first <- hello
	waitFor(t, "the session", func() bool { b.mu.Lock(); defer b.mu.Unlock(); return b.state == bridgeOpen && b.id != "" })

	// The stream drops, and the dial that follows has its patience.
	close(first)
	second := <-f.streams
	var mine *time.Timer
	waitFor(t, "the dial's patience", func() bool { b.mu.Lock(); defer b.mu.Unlock(); mine = b.patience; return mine != nil })
	second <- hello
	waitFor(t, "the line back", func() bool { b.mu.Lock(); defer b.mu.Unlock(); return !b.resuming && b.patience == nil })

	b.mu.Lock()
	stream := b.gen
	b.patienceOut(mine)
	now, resuming := b.gen, b.resuming
	b.unlock()
	if now != stream || resuming {
		t.Fatalf("the patience the resume took away dropped the line that came back: stream %d, then %d; resuming %v", stream, now, resuming)
	}
}
