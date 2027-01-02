package app

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/cookrew/cookrew-app/native/core/console"
	"github.com/egoist/mygo/ui"
)

const refusedMachine = "00000000-0000-8000-8000-000000000021"

// refusingRoad is the registry and one machine, whose door answers as said. Its fleet never comes.
type refusingRoad struct {
	door func() (int, string)
	mu   sync.Mutex
	was  []string
}

func (r *refusingRoad) RoundTrip(req *http.Request) (*http.Response, error) {
	route := req.Header.Get(console.RelayRouteHeader)
	path := req.URL.Path
	if route != "" {
		path = "/" + strings.TrimPrefix(route, "/")
	}
	r.mu.Lock()
	r.was = append(r.was, req.Method+" "+path)
	r.mu.Unlock()
	answer := func(status int, body string) (*http.Response, error) {
		return &http.Response{StatusCode: status, Header: http.Header{"Content-Type": {"application/json"}}, Body: io.NopCloser(bytes.NewReader([]byte(body))), Request: req}, nil
	}
	switch {
	case path == "/v2/me/desktops":
		return answer(200, `[{"id":"`+refusedMachine+`","name":"Studio","online":true,"appVersion":"0.8.405","profile":{"os":"darwin"}}]`)
	case route != "" && strings.Contains(path, "pair"):
		return answer(r.door())
	case route != "" && strings.HasPrefix(path, "/api/fleet"):
		<-req.Context().Done()
		return nil, req.Context().Err()
	}
	return answer(404, `{"error":"not here"}`)
}

func (r *refusingRoad) asked(what string) int {
	r.mu.Lock()
	defer r.mu.Unlock()
	n := 0
	for _, w := range r.was {
		if strings.Contains(w, what) {
			n++
		}
	}
	return n
}

// A phone that opens its last machine by itself is told what refused it, whichever was refused first: the
// door it enters by (the notice), or the level's read of the machine (its row on the page that then
// stands, console_why_not.go). The read came first once in a hundred runs, and the page said nothing.
func TestAPhoneThatEntersSaysWhatRefusedIt(t *testing.T) {
	dockMergedOn = true
	t.Cleanup(func() { dockMergedOn = false })
	for name, c := range map[string]struct {
		grant bool
		door  func() (int, string)
		says  string
	}{
		"pairing needed": {true, func() (int, string) { return 403, `{"error":"sealed-only"}` }, "Pair this device with Studio: on it, open New device"},
		"a pass refused": {true, func() (int, string) { return 401, `{"outcome":"regrant"}` }, "Studio did not take this browser’s pass."},
		"locked":         {false, func() (int, string) { return 500, `{}` }, "Prove it’s you once to see inside your machines."},
	} {
		t.Run(name, func(t *testing.T) {
			ctx, cancel := context.WithTimeout(t.Context(), 20*time.Second)
			defer cancel()
			road := &refusingRoad{door: c.door}
			kept, devs := &console.MemKV{}, &console.MemDevices{}
			dev, err := devs.Mint("phone", "Fixture")
			if err != nil {
				t.Fatal(err)
			}
			exp, id := time.Now().Add(10*time.Hour).UnixMilli(), dev.Payload().ID
			body, _ := json.Marshal(map[string]any{"token": "fixture-session", "exp": exp, "username": "fixture", "deviceId": id})
			_ = kept.Set(console.SessionKey, string(body))
			if c.grant {
				body, _ = json.Marshal(map[string]any{"grant": "fixture-grant", "exp": exp, "deviceId": id})
				_ = kept.Set(console.GrantKey, string(body))
			}
			_ = kept.Set(phoneLastMachineKey, refusedMachine)
			a := NewConsoleApp(console.New(console.Platform{Config: console.Config{APIOrigin: "http://fixture.invalid", AuthOrigin: "http://fixture.invalid"}, Kept: kept, Pending: &console.MemKV{}, Devices: devs,
				Router: console.NewMemRouter(console.DevicesRoute), Client: &http.Client{Transport: road}}))
			a.Native = &phoneNative{fakeNative: fakeNative{ready: true}}
			updates := make(chan func(), 512)
			a.Run(ctx, func(fn func()) {
				select {
				case updates <- fn:
				case <-ctx.Done():
				}
			})
			tt := ui.NewTester(a.View, 390, 760)
			tt.SetPreferences(ui.Preferences{TextScale: 1, AnyPointer: ui.PointerCoarse, ReduceMotion: true})
			for !strings.Contains(strings.Join(tt.Texts(), "\n"), c.says) {
				select {
				case fn := <-updates:
					fn()
				case <-time.After(10 * time.Millisecond):
				case <-ctx.Done():
					t.Fatalf("the phone does not say it: %q, asked %q", tt.Texts(), road.was)
				}
				tt.Frame()
			}
		})
	}
}
