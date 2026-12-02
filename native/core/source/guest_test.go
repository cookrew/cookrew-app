package source

import (
	"bufio"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"net"
	"net/http"
	"testing"
	"time"

	"github.com/cookrew/cookrew-app/native/core/api"
	"github.com/cookrew/cookrew-app/native/core/ownerlink"
)

// guestDaemon is main's end of the owner link for the guest's door: each
// machine-guest:fetch is handed to serve with its port's id.
type guestDaemon struct {
	t      *testing.T
	conn   net.Conn
	out    chan []byte // main's frames, written in order by one writer (net.Pipe has no buffer)
	asks   chan map[string]any
	closes chan float64
	nextID float64
}

func newGuestDaemon(t *testing.T) (*Owner, *guestDaemon) {
	app, conn := net.Pipe()
	o := NewOwner()
	o.Link = ownerlink.New(app, o.Dispatch)
	t.Cleanup(func() { o.Link.Close(); conn.Close() })
	d := &guestDaemon{t: t, conn: conn, out: make(chan []byte, 64), asks: make(chan map[string]any, 8), closes: make(chan float64, 8), nextID: 40}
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
			case "machine-guest:fetch":
				d.asks <- f
			case "machine-guest:boot":
				d.write(map[string]any{"t": "result", "id": f["id"], "ok": true, "value": map[string]any{"ok": true, "key": "K-" + args[0].(string)}})
			case "$port:close":
				d.closes <- args[0].(float64)
			}
		}
	}()
	return o, d
}

func (d *guestDaemon) write(frame map[string]any) {
	b, _ := json.Marshal(frame)
	d.out <- append(b, '\n')
}

func (d *guestDaemon) event(channel string, args ...any) {
	d.write(map[string]any{"t": "event", "channel": channel, "args": args})
}

// next takes the next ask and opens its port: the ask and the port's id.
func (d *guestDaemon) next() (map[string]any, float64) {
	d.t.Helper()
	select {
	case f := <-d.asks:
		args := f["args"].([]any)
		d.nextID++
		d.event("$port:open", d.nextID, "machine-guest:port", map[string]any{"nonce": args[1]})
		return args[0].(map[string]any), d.nextID
	case <-time.After(3 * time.Second):
		d.t.Fatal("no ask from the app")
	}
	return nil, 0
}

const guestMac = "0f8c7b1e-1234-4abc-9def-0123456789ab"

func TestGuestCallsThroughTheDoor(t *testing.T) {
	o, d := newGuestDaemon(t)
	ctx := context.Background()
	if key, err := o.GuestBoot(ctx, guestMac); err != nil || key != "K-"+guestMac {
		t.Fatalf("boot: %q %v", key, err)
	}
	client := api.NewConsole(func() string { return "K" })
	client.HTTP = &http.Client{Transport: GuestTransport{o}}
	client.Enter(api.Scope{Base: GuestBase(guestMac)})

	// A JSON read: the ask names the guest's address in the relay's path form and the machine's key.
	got := make(chan error, 1)
	var out struct{ Workspaces []string }
	go func() { got <- client.Get(ctx, "/api/workspaces", &out) }()
	ask, id := d.next()
	if ask["url"] != "cookrew-machine://"+guestMac+"/api/m/"+guestMac+"/api/workspaces" || ask["method"] != "GET" {
		t.Fatalf("ask %v", ask)
	}
	if h := ask["headers"].(map[string]any); h["authorization"] != "Bearer K" {
		t.Fatalf("headers %v", h)
	}
	d.event("$port:message", id, map[string]any{"t": "head", "status": 200, "statusText": "OK", "headers": [][]string{{"content-type", "application/json"}}})
	d.event("$port:message", id, map[string]any{"t": "chunk", "data": map[string]any{"$bytes": base64.StdEncoding.EncodeToString([]byte(`{"workspaces":`))}})
	d.event("$port:message", id, map[string]any{"t": "chunk", "data": map[string]any{"$bytes": base64.StdEncoding.EncodeToString([]byte(`["a","b"]}`))}})
	d.event("$port:message", id, map[string]any{"t": "end"})
	d.event("$port:close", id)
	if err := <-got; err != nil || len(out.Workspaces) != 2 {
		t.Fatalf("read: %v %+v", err, out)
	}

	// A body goes as bytes.
	go func() { got <- client.Do(ctx, "POST", "/api/nodes", map[string]any{"a": 1}, nil) }()
	ask, id = d.next()
	if b, _ := ask["body"].(map[string]any); b == nil {
		t.Fatalf("no body: %v", ask)
	} else if raw, _ := base64.StdEncoding.DecodeString(b["$bytes"].(string)); string(raw) != `{"a":1}`+"\n" && string(raw) != `{"a":1}` {
		t.Fatalf("body %q", raw)
	}
	d.event("$port:message", id, map[string]any{"t": "head", "status": 204, "headers": [][]string{}})
	d.event("$port:message", id, map[string]any{"t": "end"})
	if err := <-got; err != nil {
		t.Fatal(err)
	}

	// The door refusing before an answer is an error, not a hang.
	go func() { got <- client.Get(ctx, "/api/workspaces", nil) }()
	_, id = d.next()
	d.event("$port:message", id, map[string]any{"t": "error"})
	if err := <-got; !errors.Is(err, ErrGuestCall) {
		t.Fatalf("error: %v", err)
	}
	select {
	case <-d.closes:
	case <-time.After(3 * time.Second):
		t.Fatal("the failed call's port was not closed")
	}
}

// An open stream: chunks as they come, and letting go of it closes the port (main aborts the call).
func TestGuestStreamLetGo(t *testing.T) {
	o, d := newGuestDaemon(t)
	ctx, cancel := context.WithCancel(context.Background())
	req, _ := http.NewRequestWithContext(ctx, "GET", GuestBase(guestMac)+"/api/events", nil)
	got := make(chan *http.Response, 1)
	go func() {
		r, err := GuestTransport{o}.RoundTrip(req)
		if err != nil {
			t.Error(err)
		}
		got <- r
	}()
	_, id := d.next()
	d.event("$port:message", id, map[string]any{"t": "head", "status": 200, "headers": [][]string{{"content-type", "text/event-stream"}}})
	res := <-got
	d.event("$port:message", id, map[string]any{"t": "chunk", "data": map[string]any{"$bytes": base64.StdEncoding.EncodeToString([]byte("data: one\n\n"))}})
	buf := make([]byte, 64)
	n, err := res.Body.Read(buf)
	if err != nil || string(buf[:n]) != "data: one\n\n" {
		t.Fatalf("chunk %q %v", buf[:n], err)
	}
	cancel()
	select {
	case closed := <-d.closes:
		if closed != id {
			t.Fatalf("closed %v, not %v", closed, id)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("letting go did not close the port")
	}
	if _, err := res.Body.Read(buf); err == nil || err == io.EOF {
		t.Fatalf("a read after letting go: %v", err)
	}
	res.Body.Close()
}

func TestGuestTransportOnlyTheDoor(t *testing.T) {
	o, _ := newGuestDaemon(t)
	req, _ := http.NewRequest("GET", "https://example.com/api/workspaces", nil)
	if _, err := (GuestTransport{o}).RoundTrip(req); err == nil {
		t.Fatal("a call off the guest's door went through")
	}
}
