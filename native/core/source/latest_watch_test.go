package source

import (
	"bufio"
	"context"
	"encoding/json"
	"net"
	"sync"
	"testing"
	"time"

	"github.com/cookrew/cookrew-app/native/core/ownerlink"
)

// latestDaemon is cookrewd's side of the owner link for the transcript's tail:
// stream:tail answers the current tail, trace:latest-watch/unwatch are logged
// (or refused, as a daemon without the handler does), and push() says the
// card's record changed, as main's file watch does.
type latestDaemon struct {
	conn    net.Conn
	refuse  bool
	mu      sync.Mutex
	tail    int
	calls   []string
	writeMu sync.Mutex
}

func (d *latestDaemon) write(frame map[string]any) {
	b, _ := json.Marshal(frame)
	d.writeMu.Lock()
	defer d.writeMu.Unlock()
	d.conn.Write(append(b, '\n'))
}

func (d *latestDaemon) serve() {
	sc := bufio.NewScanner(d.conn)
	for sc.Scan() {
		var f map[string]any
		if json.Unmarshal(sc.Bytes(), &f) != nil || f["t"] != "invoke" {
			continue
		}
		ch, _ := f["channel"].(string)
		args, _ := f["args"].([]any)
		d.mu.Lock()
		if len(args) > 0 {
			d.calls = append(d.calls, ch+" "+args[0].(string))
		}
		tail := d.tail
		refuse := d.refuse
		d.mu.Unlock()
		switch {
		case ch == "stream:tail":
			go d.write(map[string]any{"t": "result", "id": f["id"], "ok": true, "value": map[string]any{"total": tail}})
		case refuse:
			go d.write(map[string]any{"t": "result", "id": f["id"], "ok": false, "error": "no handler for " + ch})
		default:
			go d.write(map[string]any{"t": "result", "id": f["id"], "ok": true, "value": nil})
		}
	}
}

func (d *latestDaemon) grow() {
	d.mu.Lock()
	d.tail++
	d.mu.Unlock()
}

func (d *latestDaemon) push(id string) {
	d.write(map[string]any{"t": "event", "channel": "trace:latest-changed", "args": []any{id}})
}

func (d *latestDaemon) saw(call string) bool {
	d.mu.Lock()
	defer d.mu.Unlock()
	for _, c := range d.calls {
		if c == call {
			return true
		}
	}
	return false
}

func latestRig(t *testing.T, refuse bool) (*Owner, *latestDaemon) {
	app, conn := net.Pipe()
	t.Cleanup(func() { conn.Close() })
	o := NewOwner()
	o.Link = ownerlink.New(app, o.Dispatch)
	t.Cleanup(func() { o.Link.Close() })
	d := &latestDaemon{conn: conn, refuse: refuse}
	go d.serve()
	return o, d
}

func latestWait(t *testing.T, what string, within time.Duration, ok func() bool) {
	t.Helper()
	end := time.Now().Add(within)
	for !ok() {
		if time.Now().After(end) {
			t.Fatalf("%s: not within %v", what, within)
		}
		time.Sleep(5 * time.Millisecond)
	}
}

// A4: a followed card subscribes its file watch, reads at once on every
// trace:latest-changed for it (not on another card's), and lets the watch go
// when it stops following.
func TestFollowTailRidesTheLatestPush(t *testing.T) {
	o, d := latestRig(t, false)
	ctx, cancel := context.WithCancel(context.Background())
	var mu sync.Mutex
	var seen []int
	done := make(chan struct{})
	go func() {
		defer close(done)
		o.FollowTail(ctx, "rr-planner", true, func(raw json.RawMessage) {
			var tail struct{ Total int }
			json.Unmarshal(raw, &tail)
			mu.Lock()
			seen = append(seen, tail.Total)
			mu.Unlock()
		})
	}()
	got := func() []int { mu.Lock(); defer mu.Unlock(); return append([]int(nil), seen...) }
	latestWait(t, "the first read", 2*time.Second, func() bool { return len(got()) == 1 })
	latestWait(t, "the watch", 2*time.Second, func() bool { return d.saw("trace:latest-watch rr-planner") })

	// Another card's nudge reads nothing here.
	d.grow()
	d.push("rr-reviewer")
	time.Sleep(150 * time.Millisecond)
	if n := len(got()); n != 1 {
		t.Fatalf("another card's push read this one: %v", got())
	}
	// Its own nudge reads at once — far under the 10 s backstop and the old 3 s poll.
	at := time.Now()
	d.push("rr-planner")
	latestWait(t, "the pushed read", time.Second, func() bool { return len(got()) == 2 })
	if took := time.Since(at); took > time.Second {
		t.Fatalf("the push took %v", took)
	}
	if s := got(); s[1] != 1 {
		t.Fatalf("reads %v", s)
	}
	// Nudges while nothing changed say nothing new.
	d.push("rr-planner")
	time.Sleep(100 * time.Millisecond)
	if n := len(got()); n != 2 {
		t.Fatalf("an unchanged tail was given again: %v", got())
	}

	cancel()
	<-done
	latestWait(t, "the unwatch", 3*time.Second, func() bool { return d.saw("trace:latest-unwatch rr-planner") })
	o.mu.Lock()
	left := len(o.latestNudge)
	o.mu.Unlock()
	if left != 0 {
		t.Fatalf("%d followers left behind", left)
	}
}

// A daemon without the watch leaves the follower on the 3 s poll, and never
// asks to unwatch what it never held.
func TestFollowTailWithoutTheWatch(t *testing.T) {
	o, d := latestRig(t, true)
	ctx, cancel := context.WithCancel(context.Background())
	reads := make(chan struct{}, 4)
	done := make(chan struct{})
	go func() {
		defer close(done)
		o.FollowTail(ctx, "rr-planner", true, func(json.RawMessage) { reads <- struct{}{} })
	}()
	select {
	case <-reads:
	case <-time.After(2 * time.Second):
		t.Fatal("no first read")
	}
	cancel()
	<-done
	time.Sleep(50 * time.Millisecond)
	if d.saw("trace:latest-unwatch rr-planner") {
		t.Fatal("unwatched a watch it never held")
	}
}
