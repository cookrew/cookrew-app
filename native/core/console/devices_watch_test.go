package console

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"
)

const watchedMachine = "1f2e3d4c-5b6a-8798-a9b0-c1d2e3f40516"

func eventually(t *testing.T, what string, ok func() bool) {
	t.Helper()
	for until := time.Now().Add(10 * time.Second); !ok(); time.Sleep(2 * time.Millisecond) {
		if time.Now().After(until) {
			t.Fatalf("waiting for %s", what)
		}
	}
}

// heldFleets answers a fleet when the test says, or not at all when its asker leaves.
type heldFleets struct {
	mu          sync.Mutex
	asked, left int
	answer      chan json.RawMessage
}

func (h *heldFleets) of(ctx context.Context, _ string) json.RawMessage {
	h.mu.Lock()
	h.asked++
	h.mu.Unlock()
	select {
	case raw := <-h.answer:
		return raw
	case <-ctx.Done():
		h.mu.Lock()
		h.left++
		h.mu.Unlock()
		return nil
	}
}

func (h *heldFleets) counts() (asked, left int) {
	h.mu.Lock()
	defer h.mu.Unlock()
	return h.asked, h.left
}

func watchedDevices(h *heldFleets) *Devices {
	version := "0.8.405"
	return NewDevices(DevicesDeps{
		Account: func(context.Context) AccountAnswer {
			return AccountAnswer{OK: true, Machines: []AccountMachine{{ID: watchedMachine, Name: "Studio", Online: true, AppVersion: &version}}}
		},
		FleetOf: h.of, Why: func(string) *Block { return nil }, GateOpen: func() bool { return true }, OnReproof: func() {}, OnSignedOut: func() {},
	})
}

// A phone opens its last machine the moment the list is there: the reads of the machines' fleets the
// list set going end with the level, whatever set them going, and begin again when it is shown.
func TestTheFleetsReadForTheDevicesLevelEndWithIt(t *testing.T) {
	for name, again := range map[string]func(*Devices){
		"the first list": func(*Devices) {},
		"a refresh":      func(v *Devices) { v.Refresh() },
		"a reread":       func(v *Devices) { v.Reread(context.Background()) },
	} {
		t.Run(name, func(t *testing.T) {
			h := &heldFleets{answer: make(chan json.RawMessage)}
			v := watchedDevices(h)
			unwatch := v.Watch()
			defer v.Start()()
			before := 1
			if name != "the first list" {
				before = 2
				eventually(t, "the first read", func() bool { asked, _ := h.counts(); return asked == 1 })
				h.answer <- nil // it failed, and the list is asked for again
				eventually(t, "the first answer", func() bool {
					v.mu.Lock()
					defer v.mu.Unlock()
					asked, _ := h.counts() // the watch and the list each ask: the later may have begun already
					return len(v.asking) == 0 || asked == 2
				})
				again(v)
			}
			eventually(t, "a read under way", func() bool { asked, _ := h.counts(); return asked == before })
			unwatch()
			eventually(t, "the read to end", func() bool { asked, left := h.counts(); return left == 1 && asked == before })
			if m := v.Get().Machines[0]; m.Standing != "reading" || m.Say != "" {
				t.Fatalf("an ended read is said of the machine: %+v", m)
			}
			defer v.Watch()()
			eventually(t, "the level to ask again", func() bool { asked, _ := h.counts(); return asked == before+1 })
			h.answer <- json.RawMessage(`{"v":1}`)
			eventually(t, "the machine to be live", func() bool { return v.Get().Machines[0].Standing == "live" })
		})
	}
}

// A read that was still to be sent when the level was left is not sent, and keeps no place of the next watch's.
func TestAReadNotSentWhenTheLevelWasLeftIsNotSent(t *testing.T) {
	h := &heldFleets{answer: make(chan json.RawMessage)}
	v := watchedDevices(h)
	unwatch := v.Watch()
	defer v.Start()()
	eventually(t, "a read under way", func() bool { asked, _ := h.counts(); return asked == 1 })
	v.mu.Lock()
	left := v.summaries
	v.mu.Unlock()
	unwatch()
	eventually(t, "the read to end", func() bool { _, ended := h.counts(); return ended == 1 })
	v.askOne(left, watchedMachine)
	if asked, _ := h.counts(); asked != 1 {
		t.Fatalf("%d reads sent, the last after the level was left", asked)
	}
}

// slowMachine is a machine whose fleet is sent a piece at a time while the test lets it, and which
// answers 304 to the tag it sent.
func slowMachine(t *testing.T, pieces chan struct{}, sent func(int)) (*Calls, func() int) {
	t.Helper()
	fleet := `{"v":1,"words":"` + strings.Repeat("x", 64<<10) + `"}`
	var mu sync.Mutex
	unchanged := 0
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.Contains(r.Header.Get(RelayRouteHeader), "etag=") || r.URL.Query().Get("etag") != "" {
			mu.Lock()
			unchanged++
			mu.Unlock()
			w.WriteHeader(http.StatusNotModified)
			return
		}
		w.Header().Set("ETag", `"one"`)
		for at := 0; at < len(fleet); at += 4 << 10 {
			select {
			case <-pieces:
			case <-r.Context().Done():
				return
			}
			n, err := w.Write([]byte(fleet[at:min(len(fleet), at+4<<10)]))
			if err != nil {
				return
			}
			w.(http.Flusher).Flush()
			sent(n)
		}
	}))
	t.Cleanup(server.Close)
	kept := &MemKV{}
	_ = kept.Set(TokenKey(watchedMachine), "key")
	c := New(Platform{Config: Config{APIOrigin: server.URL, AuthOrigin: server.URL}, Kept: kept, Pending: &MemKV{}, Devices: &MemDevices{}, Router: NewMemRouter(DevicesRoute)})
	return c.Calls, func() int { mu.Lock(); defer mu.Unlock(); return unchanged }
}

// An ended read stops what is still to come, blames nobody, and leaves no part of an answer behind.
func TestAReadItsAskerEndedLeavesNothing(t *testing.T) {
	// Ended before a word of the answer.
	silent, _ := slowMachine(t, make(chan struct{}), func(int) {}) // a machine of its own: its handler may outlast the read
	none, stop := context.WithCancel(t.Context())
	time.AfterFunc(50*time.Millisecond, stop)
	if got := silent.FleetOf(none, watchedMachine); got != nil || silent.Why(watchedMachine) != nil {
		t.Fatalf("answered %d bytes, and the machine is blamed for it: %+v", len(got), silent.Why(watchedMachine))
	}
	pieces := make(chan struct{}, 64)
	var mu sync.Mutex
	crossed := 0
	calls, unchanged := slowMachine(t, pieces, func(n int) { mu.Lock(); crossed += n; mu.Unlock() })
	// Ended in the middle of it.
	ctx, cancel := context.WithCancel(t.Context())
	done := make(chan json.RawMessage, 1)
	go func() { done <- calls.FleetOf(ctx, watchedMachine) }()
	pieces <- struct{}{}
	pieces <- struct{}{}
	eventually(t, "two pieces", func() bool { mu.Lock(); defer mu.Unlock(); return crossed == 8<<10 })
	cancel()
	if got := <-done; got != nil {
		t.Fatalf("an ended read answered %d bytes", len(got))
	}
	for range cap(pieces) {
		pieces <- struct{}{}
	}
	if why := calls.Why(watchedMachine); why != nil {
		t.Fatalf("the machine is blamed for it: %+v", why)
	}
	whole := calls.FleetOf(t.Context(), watchedMachine)
	if len(whole) < 64<<10 || unchanged() != 0 {
		t.Fatalf("the next read has %d bytes, %d answered as unchanged", len(whole), unchanged())
	}
	if again := calls.FleetOf(t.Context(), watchedMachine); len(again) != len(whole) || unchanged() != 1 {
		t.Fatalf("a whole answer is not held: %d bytes, %d unchanged", len(again), unchanged())
	}
}

// The level's read can be the one at a machine's door when that machine is entered: the level is left, and
// those that waited for the key and are still wanted get it, from a door asked again.
func TestTheNextAskerGoesToTheDoorTheFirstOneLeft(t *testing.T) {
	for name, c := range map[string]struct {
		answer Entered
		token  string
		block  string
	}{
		"which opens":   {Entered{Kind: "entered", Token: "key"}, "key", ""},
		"which refuses": {Entered{Kind: "refused", Message: "Not you."}, "", "refused"},
	} {
		t.Run(name, func(t *testing.T) {
			open := make(chan struct{})
			var mu sync.Mutex
			asked := 0
			calls := &Calls{Kept: &MemKV{}, Enter: func(ctx context.Context, _ string) Entered {
				mu.Lock()
				asked++
				mu.Unlock()
				select {
				case <-open:
					return c.answer
				case <-ctx.Done():
					return Entered{Kind: "offline"}
				}
			}}
			times := func() int { mu.Lock(); defer mu.Unlock(); return asked }
			level, leave := context.WithCancel(t.Context())
			first := make(chan string, 1)
			go func() { first <- calls.enter(level, watchedMachine) }()
			eventually(t, "the level at the door", func() bool { return times() == 1 })
			own := make(chan string, 3)
			for range 3 { // the entered machine's own reads
				go func() { own <- calls.enter(t.Context(), watchedMachine) }()
			}
			go calls.enter(level, watchedMachine) // another of the level's: it leaves with the first
			time.Sleep(50 * time.Millisecond)     // they wait; one that came later would go to the door by itself
			leave()
			if got := <-first; got != "" {
				t.Fatalf("the one that left has the key %q", got)
			}
			eventually(t, "the next one at the door", func() bool { return times() == 2 })
			if why := calls.Why(watchedMachine); why != nil {
				t.Fatalf("blamed before it answered: %+v", why)
			}
			close(open)
			for range 3 {
				select {
				case got := <-own:
					if got != c.token {
						t.Fatalf("got the key %q, want %q", got, c.token)
					}
				case <-time.After(5 * time.Second):
					t.Fatal("one still waits")
				}
			}
			why := calls.Why(watchedMachine)
			// Once more for all that wait; one slow to wake may find the entry over, and ask for itself.
			if n := times(); n < 2 || n > 4 || (why == nil) != (c.block == "") || why != nil && why.Kind != c.block {
				t.Fatalf("the door asked %d times, the machine is said to be %+v", times(), why)
			}
		})
	}
}
