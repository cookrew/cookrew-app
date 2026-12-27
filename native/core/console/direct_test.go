package console

import (
	"bytes"
	"context"
	"encoding/base64"
	"io"
	"net/http"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/cookrew/cookrew-app/native/core/console/consoletest"
	"github.com/cookrew/cookrew-app/native/core/rtcplane"
)

// fakeDirect stands in for a direct line: it reaches the fake Mac itself, as
// the Mac's own bridge dials its loopback (rtc-peer.ts), and counts what it carried.
type fakeDirect struct {
	mac     string
	carried atomic.Int32
	done    chan struct{}
	once    sync.Once
	broken  atomic.Bool
}

func (f *fakeDirect) Do(req *http.Request) (*http.Response, error) {
	if f.broken.Load() {
		return nil, io.ErrClosedPipe
	}
	out, err := http.NewRequestWithContext(req.Context(), req.Method, f.mac+req.URL.RequestURI(), req.Body)
	if err != nil {
		return nil, err
	}
	out.Header = req.Header.Clone()
	out.Header.Set("x-cookrew-relay", "1")
	f.carried.Add(1)
	return http.DefaultClient.Do(out)
}
func (f *fakeDirect) Done() <-chan struct{} { return f.done }
func (f *fakeDirect) Via() string           { return "192.168.1.20" }
func (f *fakeDirect) Close()                { f.once.Do(func() { close(f.done) }) }

// sealRoutes counts the session's own requests the relay carried.
func sealRoutes(reg *consoletest.Registry) int {
	reg.Mu.Lock()
	defer reg.Mu.Unlock()
	n := 0
	for _, route := range reg.Relayed {
		if strings.HasPrefix(route, "~seal/") {
			n++
		}
	}
	return n
}

// A session opens on the relay, knocks through itself, and moves onto the
// direct line; when the line ends it is on the relay again, and then on the
// next line. Nothing asked along the way fails.
func TestASessionMovesOntoItsDirectLineAndBack(t *testing.T) {
	code := make([]byte, 32)
	for i := range code {
		code[i] = byte(90 + i)
	}
	mac := consoletest.StartMac(t, map[string]any{"code": base64.RawURLEncoding.EncodeToString(code), "machineId": macID, "grant": "g",
		"fleet": map[string]any{}, "gauges": map[string]any{}})
	reg := consoletest.NewRegistry(t)
	reg.Macs[macID] = mac
	reg.Mu.Lock()
	reg.Sessions["s"] = consoletest.SessionRow{Username: "drej", DeviceID: "d", Exp: time.Now().Add(time.Hour).UnixMilli()}
	reg.Mu.Unlock()
	kept := &MemKV{}
	_ = kept.Set(CodeKey(macID), base64.RawURLEncoding.EncodeToString(code))

	var mu sync.Mutex
	var lines []*fakeDirect
	var knocks []string
	hold := make(chan struct{})
	relay := &Relay{APIOrigin: reg.URL(), Session: func() string { return "s" }, Kept: kept, RetryEvery: 100 * time.Millisecond, DirectEvery: 50 * time.Millisecond}
	relay.Direct = func(ctx context.Context, machine string, public bool, knock DirectKnock) (DirectLine, error) {
		<-hold
		status, _, err := knock(ctx, []byte(`{"sdp":"v=0 the offer"}`))
		if err != nil {
			return nil, err
		}
		mu.Lock()
		defer mu.Unlock()
		knocks = append(knocks, machine+" "+http.StatusText(status))
		line := &fakeDirect{mac: mac, done: make(chan struct{})}
		lines = append(lines, line)
		return line, nil
	}
	t.Cleanup(relay.Forget)
	ask := func() {
		t.Helper()
		req, _ := http.NewRequest(http.MethodGet, relay.Base(macID)+"/api/pair", nil)
		res, err := relay.RoundTrip(req)
		if err != nil {
			t.Fatalf("ask: %v", err)
		}
		body, _ := io.ReadAll(res.Body)
		res.Body.Close()
		if res.StatusCode != 200 || !strings.Contains(string(body), macID) {
			t.Fatalf("ask: %d %s", res.StatusCode, body)
		}
	}
	lineAt := func(i int) *fakeDirect {
		mu.Lock()
		defer mu.Unlock()
		if i < len(lines) {
			return lines[i]
		}
		return nil
	}

	// On the relay first: no line yet.
	ask()
	if relay.DirectVia(macID) != "" || sealRoutes(reg) == 0 {
		t.Fatalf("before a line: via %q, %d sealed routes on the relay", relay.DirectVia(macID), sealRoutes(reg))
	}
	close(hold)
	waitFor(t, "the direct line", func() bool { return relay.DirectVia(macID) == "192.168.1.20" })
	first := lineAt(0)
	// The knock went to the machine's own route, inside the session.
	mu.Lock()
	if len(knocks) != 1 || !strings.HasPrefix(knocks[0], macID+" ") {
		t.Fatalf("knocks %v", knocks)
	}
	mu.Unlock()
	// The long answer moves over: wait for the line to carry something, then the relay carries no more of the session.
	waitFor(t, "the session on the line", func() bool { return first.carried.Load() > 0 })
	time.Sleep(300 * time.Millisecond) // a post already on its way through the relay ends
	before := sealRoutes(reg)
	for range 12 {
		ask()
	}
	if after := sealRoutes(reg); after != before {
		t.Fatalf("on a direct line the relay still carried %d of the session's requests", after-before)
	}
	if first.carried.Load() < 2 {
		t.Fatalf("the line carried %d requests", first.carried.Load())
	}

	// The line breaks under a request: that request goes through the relay, the line is let go.
	first.broken.Store(true)
	for range 6 {
		ask()
	}
	waitFor(t, "the first line let go", func() bool {
		select {
		case <-first.Done():
			return true
		default:
			return false
		}
	})
	if sealRoutes(reg) == before {
		t.Fatal("after the line broke nothing went through the relay")
	}

	// And the next look finds a line again.
	waitFor(t, "a second line", func() bool { l := lineAt(1); return l != nil && relay.DirectVia(macID) != "" })
	second := lineAt(1)
	waitFor(t, "the session on the second line", func() bool { return second.carried.Load() > 0 })
	for range 6 {
		ask()
	}

	// The session ends: its line is closed with it.
	relay.Forget()
	waitFor(t, "the second line closed", func() bool {
		select {
		case <-second.Done():
			return true
		default:
			return false
		}
	})
}

func TestDirectWaitGrowsToTenMinutes(t *testing.T) {
	var after, unproved []string
	for misses := 1; misses <= 9; misses++ {
		after, unproved = append(after, directWait(misses).String()), append(unproved, unboundWait(misses).String())
	}
	if got := strings.Join(after, " "); got != "10s 20s 30s 1m0s 2m0s 4m0s 8m0s 10m0s 10m0s" {
		t.Errorf("after a miss: %s", got)
	}
	if got := strings.Join(unproved, " "); got != "30s 1m0s 2m0s 4m0s 8m0s 10m0s 10m0s 10m0s 10m0s" {
		t.Errorf("after an answer that proved nothing: %s", got)
	}
}

// Out of sight nothing is dialled; back on the screen a line is looked for at once, whatever
// was left of the wait, and the waits begin again.
func TestADirectLineIsLookedForWhenTheAppComesBack(t *testing.T) {
	code := bytes.Repeat([]byte{23}, 32)
	mac := consoletest.StartMac(t, map[string]any{"code": base64.RawURLEncoding.EncodeToString(code), "machineId": macID, "grant": "g",
		"fleet": map[string]any{}, "gauges": map[string]any{}})
	reg := consoletest.NewRegistry(t)
	reg.Macs[macID] = mac
	reg.Mu.Lock()
	reg.Sessions["s"] = consoletest.SessionRow{Username: "drej", DeviceID: "d", Exp: time.Now().Add(time.Hour).UnixMilli()}
	reg.Mu.Unlock()
	kept := &MemKV{}
	_ = kept.Set(CodeKey(macID), base64.RawURLEncoding.EncodeToString(code))
	var dials atomic.Int32
	var unproved atomic.Bool
	// The real waits: 10 s after the first miss.
	relay := &Relay{APIOrigin: reg.URL(), Session: func() string { return "s" }, Kept: kept, RetryEvery: 100 * time.Millisecond}
	relay.Direct = func(context.Context, string, bool, DirectKnock) (DirectLine, error) {
		if dials.Add(1) == 3 {
			unproved.Store(true)
		}
		if unproved.Load() {
			return nil, &rtcplane.UnboundError{Why: rtcplane.ErrBindNotProved}
		}
		return nil, io.ErrUnexpectedEOF
	}
	t.Cleanup(relay.Forget)
	open(t, relay, macID)
	waitFor(t, "the first look", func() bool { return dials.Load() == 1 })
	for back := int32(2); back <= 3; back++ {
		time.Sleep(100 * time.Millisecond)
		relay.Rest(true)
		time.Sleep(200 * time.Millisecond)
		if dials.Load() != back-1 {
			t.Fatalf("out of sight it looked: %d dials", dials.Load())
		}
		relay.Rest(false)
		waitFor(t, "a look on coming back", func() bool { return dials.Load() == back })
	}
	// The third answer proved nothing: such a machine is not knocked at again for coming back.
	time.Sleep(100 * time.Millisecond)
	relay.Rest(true)
	relay.Rest(false)
	time.Sleep(300 * time.Millisecond)
	if dials.Load() != 3 {
		t.Fatalf("a machine that proved nothing was asked again at once: %d dials", dials.Load())
	}
}

// On another network the search does not wait out its long pause: a line is
// dialled at once, and an open line is let go and dialled again.
func TestADirectLineFollowsTheNetwork(t *testing.T) {
	code := make([]byte, 32)
	for i := range code {
		code[i] = byte(7 + i)
	}
	mac := consoletest.StartMac(t, map[string]any{"code": base64.RawURLEncoding.EncodeToString(code), "machineId": macID, "grant": "g",
		"fleet": map[string]any{}, "gauges": map[string]any{}})
	reg := consoletest.NewRegistry(t)
	reg.Macs[macID] = mac
	reg.Mu.Lock()
	reg.Sessions["s"] = consoletest.SessionRow{Username: "drej", DeviceID: "d", Exp: time.Now().Add(time.Hour).UnixMilli()}
	reg.Mu.Unlock()
	kept := &MemKV{}
	_ = kept.Set(CodeKey(macID), base64.RawURLEncoding.EncodeToString(code))

	var network atomic.Value
	network.Store("")
	var mu sync.Mutex
	var lines []*fakeDirect
	var dials atomic.Int32
	// The real waits (30 s after a miss), the network looked at every 20 ms.
	relay := &Relay{APIOrigin: reg.URL(), Session: func() string { return "s" }, Kept: kept, RetryEvery: 100 * time.Millisecond, directLook: 20 * time.Millisecond,
		Network: func() string { return network.Load().(string) }}
	relay.Direct = func(ctx context.Context, machine string, public bool, knock DirectKnock) (DirectLine, error) {
		dials.Add(1)
		if network.Load().(string) == "" {
			return nil, io.ErrUnexpectedEOF // on a radio: nothing opens
		}
		mu.Lock()
		defer mu.Unlock()
		line := &fakeDirect{mac: mac, done: make(chan struct{})}
		lines = append(lines, line)
		return line, nil
	}
	t.Cleanup(relay.Forget)
	req, _ := http.NewRequest(http.MethodGet, relay.Base(macID)+"/api/pair", nil)
	res, err := relay.RoundTrip(req)
	if err != nil {
		t.Fatal(err)
	}
	res.Body.Close()

	waitFor(t, "the first look", func() bool { return dials.Load() == 1 })
	time.Sleep(300 * time.Millisecond)
	if dials.Load() != 1 || relay.DirectVia(macID) != "" {
		t.Fatalf("on the same network it looked %d times", dials.Load())
	}
	network.Store("192.168.1.7")
	waitFor(t, "a line on the new network", func() bool { return relay.DirectVia(macID) != "" })
	mu.Lock()
	first := lines[0]
	mu.Unlock()
	network.Store("10.0.0.9")
	waitFor(t, "the old line let go and a new one dialled", func() bool {
		mu.Lock()
		defer mu.Unlock()
		select {
		case <-first.Done():
			return len(lines) == 2 && relay.DirectVia(macID) != ""
		default:
			return false
		}
	})
}

// A dial that panics is no line, not the end of the app.
func TestADialThatPanicsIsNoLine(t *testing.T) {
	line, err := safeDial(context.Background(), func(context.Context, string, bool, DirectKnock) (DirectLine, error) {
		panic("syscall/js: call of Value.Call on undefined")
	}, macID, false, nil)
	if line != nil || err == nil || !strings.Contains(err.Error(), "undefined") {
		t.Fatalf("line %v, err %v", line, err)
	}
}

// A machine takes the public stages only when its row lists exactly the one node, by id and origin.
func TestOnlyTheListedNodeMakesAMachinePublic(t *testing.T) {
	rows := ParseAccountMachines([]byte(`[
		{"id":"A","name":"a","nodes":[{"id":"hkg-1","origin":"https://relay-hkg.cookrew.dev"}]},
		{"id":"B","name":"b","nodes":[{"id":"hkg-1","origin":"https://relay-hkg.cookrew.dev.evil.example"}]},
		{"id":"C","name":"c","nodes":[{"id":"sin-1","origin":"https://relay-hkg.cookrew.dev"}]},
		{"id":"D","name":"d"},
		{"id":"E","name":"e","nodes":"hkg-1"}
	]`), "")
	relay := &Relay{}
	relay.Learn(rows)
	for id, want := range map[string]bool{"a": true, "A": true, "b": false, "c": false, "d": false, "e": false, "nobody": false} {
		if got := relay.publicDirect(id); got != want {
			t.Errorf("machine %q public %v, want %v", id, got, want)
		}
	}
	relay.Learn(nil)
	if relay.publicDirect("a") {
		t.Error("a listing without the machine left it public")
	}
}
