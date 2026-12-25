package source

import (
	"bufio"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"net"
	"sync"
	"testing"
	"time"

	"github.com/cookrew/cookrew-app/native/core/ownerlink"
)

// ownDaemon is main's end of the owner link for the own door: it says when the door stands
// (after notReady asks that find no handler), and hands each machine-own:fetch to answer.
type ownDaemon struct {
	t        *testing.T
	out      chan []byte
	mu       sync.Mutex
	notReady int
	readies  int
	asked    []map[string]any
	answer   func(ask map[string]any) (status int, contentType, body string)
	nextID   float64
}

func newOwnDaemon(t *testing.T, notReady int) (*Owner, *ownDaemon) {
	app, conn := net.Pipe()
	o := NewOwner()
	o.Link = ownerlink.New(app, o.Dispatch)
	t.Cleanup(func() { o.Link.Close(); conn.Close() })
	d := &ownDaemon{t: t, out: make(chan []byte, 256), notReady: notReady, nextID: 70}
	go func() {
		for line := range d.out {
			if _, err := conn.Write(line); err != nil {
				return
			}
		}
	}()
	go func() {
		sc := bufio.NewScanner(conn)
		sc.Buffer(make([]byte, 1<<20), 1<<24)
		for sc.Scan() {
			var f map[string]any
			json.Unmarshal(sc.Bytes(), &f)
			args, _ := f["args"].([]any)
			switch f["channel"] {
			case "machine-own:ready":
				d.mu.Lock()
				d.readies++
				up := d.readies > d.notReady
				d.mu.Unlock()
				if up {
					d.write(map[string]any{"t": "result", "id": f["id"], "ok": true, "value": true})
				} else {
					d.write(map[string]any{"t": "result", "id": f["id"], "ok": false, "error": "no handler for machine-own:ready"})
				}
			case "machine-own:fetch":
				ask, _ := args[0].(map[string]any)
				d.mu.Lock()
				d.asked = append(d.asked, ask)
				d.nextID++
				id := d.nextID
				answer := d.answer
				d.mu.Unlock()
				d.event("$port:open", id, "machine-own:port", map[string]any{"nonce": args[1]})
				status, kind, body := 404, "application/json", `{"error":"Not found"}`
				if answer != nil {
					status, kind, body = answer(ask)
				}
				d.event("$port:message", id, map[string]any{"t": "head", "status": status, "statusText": "", "headers": [][]string{{"content-type", kind}}})
				if body != "" {
					d.event("$port:message", id, map[string]any{"t": "chunk", "data": map[string]any{"$bytes": base64.StdEncoding.EncodeToString([]byte(body))}})
				}
				d.event("$port:message", id, map[string]any{"t": "end"})
				d.event("$port:close", id)
			}
		}
	}()
	return o, d
}

func (d *ownDaemon) write(frame map[string]any) {
	b, _ := json.Marshal(frame)
	d.out <- append(b, '\n')
}

func (d *ownDaemon) event(channel string, args ...any) {
	d.write(map[string]any{"t": "event", "channel": channel, "args": args})
}

func (d *ownDaemon) asks() []map[string]any {
	d.mu.Lock()
	defer d.mu.Unlock()
	return append([]map[string]any(nil), d.asked...)
}

// An operation named in Shared is asked of this machine's own HTTP API, through main's own
// door: Owner has no channel of its own for it any more.
func TestSharedOperationGoesThroughTheOwnDoor(t *testing.T) {
	o, d := newOwnDaemon(t, 0)
	d.answer = func(ask map[string]any) (int, string, string) {
		switch ask["url"] {
		case "cookrew-own://this/api/strays":
			return 200, "application/json", `{"strays":[{"session":"s1","terminalId":"t1","name":"Left behind","cwd":"/tmp","workspaceName":"Cookrew","proved":true}]}`
		case "cookrew-own://this/api/lanes/open":
			return 400, "application/json", `{"error":"/tmp is not in a git repo"}`
		}
		return 404, "application/json", `{"error":"Not found"}`
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	strays, err := o.StrayPanes(ctx)
	if err != nil || len(strays) != 1 || strays[0].Session != "s1" || strays[0].Name != "Left behind" || !strays[0].Proved {
		t.Fatalf("the strays through the door: %+v %v", strays, err)
	}
	// A refusal reads in the window as its channel said it: the machine's words, and no
	// status after them (api.Client.PlainRefusals).
	err = o.OpenLane(ctx, "t1", "side")
	if err == nil || err.Error() != "/tmp is not in a git repo" {
		t.Fatalf("a refusal through the door: %v", err)
	}
	asks := d.asks()
	if len(asks) != 2 {
		t.Fatalf("main was asked %d times", len(asks))
	}
	if asks[0]["method"] != "GET" || asks[1]["method"] != "POST" || asks[1]["url"] != "cookrew-own://this/api/lanes/open" {
		t.Fatalf("the asks: %v", asks)
	}
	// No credential leaves the window: the link is the owner.
	for _, ask := range asks {
		if h, _ := ask["headers"].(map[string]any); h["authorization"] != nil {
			t.Fatalf("the door was handed a credential: %v", h)
		}
	}
	// The machine's own window is never seated: its workspace is the machine's focus.
	if seat := o.Own().seat; seat != "" {
		t.Fatalf("the window took a seat: %q", seat)
	}
}

// A request made before main registered its handlers waits for the door instead of being
// dropped: the window can open before cookrewd is ready.
func TestOwnDoorWaitsForMain(t *testing.T) {
	o, d := newOwnDaemon(t, 3)
	d.answer = func(map[string]any) (int, string, string) { return 200, "application/json", `{"strays":[]}` }
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if _, err := o.StrayPanes(ctx); err != nil {
		t.Fatalf("asked before main was ready: %v", err)
	}
	d.mu.Lock()
	readies := d.readies
	d.mu.Unlock()
	if readies != 4 {
		t.Fatalf("main was asked whether the door stands %d times, want 4 (three too early, then yes)", readies)
	}
	// Once it stands it is not asked again.
	if _, err := o.StrayPanes(ctx); err != nil {
		t.Fatal(err)
	}
	d.mu.Lock()
	defer d.mu.Unlock()
	if d.readies != 4 {
		t.Fatalf("the door was asked again once it stood: %d", d.readies)
	}
}

// A main that never has the door ends the call with the caller's own deadline, not a hang.
func TestOwnDoorThatNeverStands(t *testing.T) {
	o, _ := newOwnDaemon(t, 1<<30)
	ctx, cancel := context.WithTimeout(context.Background(), 350*time.Millisecond)
	defer cancel()
	if _, err := o.StrayPanes(ctx); !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("a door that never stands: %v", err)
	}
	// And an Owner with no link at all says so.
	if _, err := NewOwner().StrayPanes(context.Background()); !errors.Is(err, ErrNoLink) {
		t.Fatalf("no link: %v", err)
	}
}
