//go:build !js

package console

import (
	"encoding/base64"
	"encoding/json"
	"net/http"
	"sync/atomic"
	"testing"
	"time"

	"context"

	"github.com/cookrew/cookrew-app/native/core/api"
	"github.com/cookrew/cookrew-app/native/core/console/consoletest"
	"github.com/cookrew/cookrew-app/native/core/rtcplane"
	"github.com/cookrew/cookrew-app/native/core/source"
)

// castSaid is what the Mac wrote of one stretch of a live view (cast-stats-log.ts).
type castSaid struct {
	Relayed bool
	Phone   struct{ Line string }
	Video   struct {
		WindowKB, SpeedKBps, RttMs, AckP50, AckP95, AimKbps, WriteOffs, KeyAsks float64
	}
}

// A live view opened while the session rides the direct link is paced as one: the LAN's aim, and a
// window of about a round trip. Marked as acknowledging in the relay's batches, it kept 800 ms of
// chunks under way at least, whatever the link's round trip (12-27).
func TestALiveViewOnTheDirectLinkIsPacedAsOne(t *testing.T) {
	code := make([]byte, 32)
	for i := range code {
		code[i] = byte(70 + i)
	}
	const key = "the-key-this-device-holds"
	mac, id := consoletest.StartRTCMac(t, map[string]any{"code": base64.RawURLEncoding.EncodeToString(code), "machineId": macID, "grant": "g",
		"fleet": map[string]any{}, "gauges": map[string]any{}, "tokens": []string{key}, "cast": map[string]any{"chunkBytes": 16_000, "everyMs": 33}})
	reg := consoletest.NewRegistry(t)
	reg.Macs[id] = mac
	reg.Mu.Lock()
	reg.Sessions["s"] = consoletest.SessionRow{Username: "drej", DeviceID: "d", Exp: time.Now().Add(time.Hour).UnixMilli()}
	reg.Mu.Unlock()
	kept := &MemKV{}
	_ = kept.Set(CodeKey(id), base64.RawURLEncoding.EncodeToString(code))
	_ = kept.Set(TokenKey(id), key)
	var mayDial atomic.Bool
	relay := &Relay{APIOrigin: reg.URL(), Session: func() string { return "s" }, Kept: kept, RetryEvery: 100 * time.Millisecond, DirectEvery: 50 * time.Millisecond}
	relay.Direct = func(ctx context.Context, machine string, public bool, knock DirectKnock) (DirectLine, error) {
		if !mayDial.Load() {
			return nil, context.Canceled
		}
		return rtcDirect(ctx, machine, public, knock, rtcplane.Options{Loopback: true}, rtcplane.Dial)
	}
	t.Cleanup(relay.Forget)
	client := api.NewConsole(func() string { return key })
	client.HTTP = &http.Client{Transport: relay}
	client.Enter(api.Scope{Base: relay.Base(id)})
	from := &source.Remote{API: client}

	// watch shows the card for a while, each chunk acknowledged as it comes, and answers the last of what the Mac wrote.
	watch := func(line string) castSaid {
		t.Helper()
		var chunks atomic.Int32
		var cast source.CastLine
		ready := make(chan struct{})
		opened := make(chan struct{})
		cast = from.OpenCast("page", source.CastHandlers{
			OnOpen: func() { close(opened) },
			OnMessage: func(m map[string]any) {
				if m["t"] == "vframe" {
					<-ready
					n, _ := m["n"].(float64)
					chunks.Add(1)
					cast.Send(map[string]any{"t": "vack", "n": int(n)})
				}
			},
		})
		close(ready)
		defer cast.Close()
		select {
		case <-opened:
		case <-time.After(10 * time.Second):
			t.Fatal("the view did not open")
		}
		cast.Send(map[string]any{"t": "codecs", "h264": true})
		time.Sleep(3 * time.Second)
		cast.Send(map[string]any{"t": "stats", "line": line, "codec": "h264", "windowMs": 3000, "frames": int(chunks.Load()), "painted": int(chunks.Load()),
			"kbps": 1, "frameKB": 1, "paintP50": 1, "paintP95": 1, "decodeP50": 1, "decodeP95": 1, "decodeBacklogMs": 0, "decodeBacklogFrames": 0,
			"inputP50": 0, "inputP95": 0, "inputs": 0, "dpr": 1, "scale": 1})
		var said []castSaid
		waitFor(t, "the Mac's word of the view", func() bool {
			res, err := http.Get(mac + "/__cast")
			if err != nil {
				t.Fatal(err)
			}
			defer res.Body.Close()
			said = nil
			return json.NewDecoder(res.Body).Decode(&said) == nil && len(said) > 0 && said[len(said)-1].Phone.Line == line
		})
		last := said[len(said)-1]
		t.Logf("%s: %d chunks in 3 s, %+v", line, chunks.Load(), last)
		if chunks.Load() < 30 {
			t.Errorf("%s: %d chunks in 3 s", line, chunks.Load())
		}
		return last
	}

	onRelay := watch("relay")
	if held := from.Held(); held != relay.HeldOf(relay.Base(id)+"/") {
		t.Fatalf("the source says the session is held by %q, the relay by %q", held, relay.HeldOf(relay.Base(id)+"/"))
	}
	if !onRelay.Relayed || onRelay.Video.AimKbps > 800 {
		t.Fatalf("on the relay the Mac says %+v", onRelay)
	}
	mayDial.Store(true)
	waitFor(t, "the direct link", func() bool { return relay.DirectVia(id) != "" })
	if from.Via() != relay.DirectVia(id) {
		t.Fatalf("the machine's source names its line %q, the session rides %q", from.Via(), relay.DirectVia(id))
	}
	time.Sleep(500 * time.Millisecond) // the session's long read moves over
	onLink := watch("link")
	v := onLink.Video
	if onLink.Relayed || v.AimKbps <= 800 {
		t.Fatalf("on the direct link the Mac says %+v", onLink)
	}
	if v.WriteOffs != 0 || v.KeyAsks != 0 {
		t.Errorf("chunks were lost on the link: %+v", v)
	}
	// Speed x 800 ms is what the relay's window would be at least, up to its most. A link so quick
	// that no speed was timed on it (0) stands at the floor, 16 KB.
	if most := max(16, min(512, v.SpeedKBps*0.8)/2); v.WindowKB > most {
		t.Errorf("the window is %v KB at %v KB/s: the relay's, not a round trip's", v.WindowKB, v.SpeedKBps)
	}
}
