package console

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"testing"
	"time"

	"github.com/cookrew/cookrew-app/native/core/api"
	"github.com/cookrew/cookrew-app/native/core/console/consoletest"
	"github.com/cookrew/cookrew-app/native/core/noteline"
)

func tellMac(t *testing.T, mac, route string, body map[string]any) {
	t.Helper()
	raw, _ := json.Marshal(body)
	res, err := http.Post(mac+route, "application/json", bytes.NewReader(raw))
	if err != nil {
		t.Fatal(err)
	}
	res.Body.Close()
}

// The phone app's line, whole: the machine's own note-line.ts and its route, inside the sealed
// session, over the relay, to the line the app keeps while all else rests.
func TestThePhonesLineGoesOnSealedWhileTheRelayRests(t *testing.T) {
	code := bytes.Repeat([]byte{7}, 32)
	mac := consoletest.StartMac(t, map[string]any{"code": base64.RawURLEncoding.EncodeToString(code), "machineId": macID, "grant": "the-pass", "fleet": map[string]any{}, "gauges": map[string]any{}, "sealedOnly": true})
	reg := consoletest.NewRegistry(t)
	reg.SignInPass = true
	reg.Macs[macID] = mac
	reg.Desktops = []map[string]any{{"id": macID, "name": "Studio", "online": true, "appVersion": "0.8.0", "profile": map[string]any{"os": "darwin"}}}
	kept, pending, keys := &MemKV{}, &MemKV{}, &MemDevices{}
	p := openPage(t, reg, kept, pending, keys, DevicesRoute)
	waitFor(t, "sign-in", func() bool { return viewOf(p).Kind == "sign-in" })
	p.c.Runtime.SignIn(context.Background())
	p = openPage(t, reg, kept, pending, keys, backFrom(reg, p.lastNavigation()))
	_ = kept.Set(CodeKey(macID), base64.RawURLEncoding.EncodeToString(code))
	stop := p.c.Devices.Watch()
	defer stop()
	waitFor(t, "the machine's key", func() bool { return p.c.MachineToken(macID) != "" })

	tellMac(t, mac, "/__note", map[string]any{"agentId": "a1", "name": "Ada", "words": "Before."})
	ctx, cancel := context.WithCancel(Quiet(context.Background()))
	defer cancel()
	client := api.NewConsole(func() string { return p.c.MachineToken(macID) })
	client.HTTP.Transport = p.c.Relay
	client.Enter(api.Scope{Base: p.c.Relay.Base(macID)})
	standing, heard, over := make(chan noteline.Standing, 4), make(chan noteline.Note, 4), make(chan string, 4)
	line := &noteline.Line{
		Dial: func(ctx context.Context, emit func(api.Event), opened func()) error {
			return client.Stream(ctx, noteline.Path, emit, opened)
		},
		On: noteline.Heard{Standing: func(s noteline.Standing) { standing <- s }, Note: func(n noteline.Note) { heard <- n }, Clear: func(tag string) { over <- tag }},
	}
	p.c.Relay.Rest(true)
	go line.Run(ctx)
	select {
	case s := <-standing:
		if s.Boot == "" || len(s.Notes) != 1 || s.Notes[0].Title != "Ada replied" || s.Notes[0].Text != "Before." || s.Notes[0].WorkspaceID != "w1" {
			t.Fatalf("standing %+v", s)
		}
	case <-time.After(15 * time.Second):
		t.Fatal("the line did not open at rest")
	}
	at := time.Now()
	tellMac(t, mac, "/__note", map[string]any{"agentId": "a2", "name": "Bea", "words": "It is live."})
	select {
	case n := <-heard:
		if n.Tag != "agent:a2" || n.Text != "It is live." {
			t.Fatalf("note %+v", n)
		}
		t.Logf("a note took %v", time.Since(at))
	case <-time.After(5 * time.Second):
		t.Fatal("the note did not come")
	}
	tellMac(t, mac, "/__settle", map[string]any{"tag": "agent:a2"})
	select {
	case tag := <-over:
		if tag != "agent:a2" {
			t.Fatalf("over %q", tag)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("its end did not come")
	}
	for _, s := range macLog(t, mac) {
		if s.Path == noteline.Path && !s.Sealed {
			t.Fatal("the line went in the clear")
		}
	}
	// The network under it changed: the session goes on, and the line with it.
	p.c.Relay.Renew()
	line.Kick(true)
	select {
	case s := <-standing:
		if len(s.Notes) != 1 {
			t.Fatalf("standing after a new network %+v", s)
		}
	case <-time.After(15 * time.Second):
		t.Fatal("the line did not come back on another network")
	}
}
