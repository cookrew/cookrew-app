package source

import (
	"bufio"
	"encoding/json"
	"net"
	"testing"
	"time"

	"github.com/cookrew/cookrew-app/native/core/ownerlink"
)

// The browser cast over the owner link, as owner-ports.ts relays it: the ask
// names a nonce, the port arrives with it, its frames' bytes come through,
// what the view sends goes back under the port's id, and a close is said.
func TestCastOverOwnerLink(t *testing.T) {
	app, daemon := net.Pipe()
	defer daemon.Close()
	o := NewOwner()
	o.Link = ownerlink.New(app, o.Dispatch)
	defer o.Link.Close()

	// net.Pipe has no buffer, as a real fd has: what the app writes is drained here.
	frames := make(chan map[string]any, 16)
	go func() {
		sc := bufio.NewScanner(daemon)
		for sc.Scan() {
			var f map[string]any
			json.Unmarshal(sc.Bytes(), &f)
			frames <- f
		}
	}()
	read := func() map[string]any {
		t.Helper()
		select {
		case f := <-frames:
			return f
		case <-time.After(3 * time.Second):
			t.Fatal("nothing from the app")
		}
		return nil
	}
	event := func(channel string, args ...any) {
		b, _ := json.Marshal(map[string]any{"t": "event", "channel": channel, "args": args})
		go daemon.Write(append(b, '\n'))
	}

	msgs, opened, closed := make(chan map[string]any, 4), make(chan bool, 1), make(chan bool, 1)
	line := o.OpenCast("rr-browser", CastHandlers{
		OnOpen:    func() { opened <- true },
		OnMessage: func(m map[string]any) { msgs <- m },
		OnClose:   func() { closed <- true },
	})
	line.Send(map[string]any{"t": "viewport-offer", "width": 800}) // before the port: held

	ask := read()
	args, _ := ask["args"].([]any)
	if ask["channel"] != "browser-stream:open" || len(args) != 2 || args[0] != "rr-browser" {
		t.Fatalf("ask %v", ask)
	}
	event("$port:open", 7, "browser-stream:port", map[string]any{"nonce": args[1]})
	if held := read(); held["channel"] != "$port:message" || held["args"].([]any)[0] != 7.0 {
		t.Fatalf("held offer %v", held)
	}
	<-opened
	event("$port:message", 7, map[string]any{"t": "frame", "seq": 1, "jpeg": map[string]any{"$bytes": "/9j/"}})
	select {
	case m := <-msgs:
		if b, ok := m["jpeg"].([]byte); !ok || len(b) != 3 {
			t.Fatalf("frame %v", m)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("no frame")
	}
	line.Send(map[string]any{"t": "painted", "seq": 1})
	if p := read(); p["channel"] != "$port:message" {
		t.Fatalf("receipt %v", p)
	}
	line.Close()
	if c := read(); c["channel"] != "$port:close" || c["args"].([]any)[0] != 7.0 {
		t.Fatalf("close %v", c)
	}
	<-closed

	// A port nobody asked for is closed at once.
	event("$port:open", 9, "browser-stream:port", map[string]any{"nonce": "stray"})
	if c := read(); c["channel"] != "$port:close" {
		t.Fatalf("stray %v", c)
	}
}
