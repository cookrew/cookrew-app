package app

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"image"
	"image/color"
	"image/draw"
	"image/jpeg"
	"os"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// accountSource is a desktop whose account holds three other machines: one
// that answers, one signed out, one online that never answers.
type accountSource struct {
	fx       Fixture
	failing  atomic.Bool
	mu       sync.Mutex
	typed    []string
	removed  []string
	resized  [][2]int
	sentCast []map[string]any
	patches  []map[string]any
	stops    []string          // the agents a Stop was sent for
	stopSays source.StopAnswer // what a Stop is answered with; "" is stopped
	updated  []string
	nodeErr  error // what UpdateNode answers, after recording the patch
	// The notes' bodies it holds, by note, and the reads of them asked, in order (note_bodies.go).
	bodies   map[string]source.NoteBody
	bodyAsks [][]string
	untimed  bool // its turns do not say when they were
}

func (a *accountSource) Input(_ context.Context, id, data string) error {
	a.mu.Lock()
	defer a.mu.Unlock()
	a.typed = append(a.typed, id+":"+data)
	return nil
}

// Attach shows a pane at 100×30: a whole frame, then a line of output.
func (a *accountSource) StopTurn(_ context.Context, id string) (source.StopAnswer, error) {
	a.mu.Lock()
	defer a.mu.Unlock()
	a.stops = append(a.stops, id)
	switch a.stopSays {
	case "":
		return source.Stopped, nil
	case stopAnswersLate:
		return "", fmt.Errorf("turn:stop: %w", context.DeadlineExceeded)
	}
	return a.stopSays, nil
}

func (a *accountSource) Attach(ctx context.Context, id string, s source.PtyStream) {
	s.OnHello(source.Hello{Cols: 100, Rows: 30})
	s.OnData("\x1b[2J\x1b[H\x1b[1m" + id + "\x1b[0m is ready\r\n")
	s.OnData("\x1b[38;2;0;0;0;48;2;255;255;255m \x1b[0m\r\n")
	<-ctx.Done()
}

func (a *accountSource) Resize(_ context.Context, id string, cols, rows int) error {
	a.mu.Lock()
	defer a.mu.Unlock()
	a.resized = append(a.resized, [2]int{cols, rows})
	return nil
}

func (a *accountSource) RemoveNode(_ context.Context, id string) error {
	a.mu.Lock()
	defer a.mu.Unlock()
	a.removed = append(a.removed, id)
	return nil
}

func (a *accountSource) Workspace(context.Context) (json.RawMessage, error) { return a.fx.Canvas, nil }
func (a *accountSource) Workspaces(context.Context) (json.RawMessage, error) {
	return json.RawMessage(`{"activeId":"demo-ws","workspaces":[]}`), nil
}
func (a *accountSource) Skin(context.Context) (string, error) { return "ink", nil }
func (a *accountSource) Gauges(context.Context) (json.RawMessage, error) {
	return json.Marshal(a.fx.Machines[0].Gauges)
}
func (a *accountSource) Activities(context.Context) (json.RawMessage, error) {
	return json.Marshal(a.fx.Activity)
}
func (a *accountSource) SwitchWorkspace(context.Context, string) (json.RawMessage, error) {
	return nil, errors.New("no")
}
func (a *accountSource) AccountMachines(context.Context) (json.RawMessage, error) {
	return json.RawMessage(`{"ok":true,"machines":[
	 {"id":"demo-studio","name":"Studio Mac","online":true,"current":true,"workspaces":[]},
	 {"id":"demo-build","name":"Build Server","online":true,"current":false,"profile":{"kind":"server","os":"linux"},"workspaces":[{"id":"demo-nightly","name":"Nightly Builds"}]},
	 {"id":"old-laptop","name":"Old Laptop","online":false,"signedIn":false,"current":false,"profile":{"kind":"laptop","os":"darwin"},"workspaces":[{"id":"w","name":"Side"}]},
	 {"id":"quiet","name":"Quiet Box","online":true,"current":false,"workspaces":[]}]}`), nil
}
func (a *accountSource) FleetOf(_ context.Context, id string) (json.RawMessage, error) {
	if id != "demo-build" || a.failing.Load() {
		return nil, errors.New("no answer")
	}
	return json.Marshal(a.fx.Machines[1].Snapshot)
}
func (a *accountSource) GaugesOf(_ context.Context, id string) (json.RawMessage, error) {
	if id != "demo-build" {
		return json.RawMessage(`null`), nil
	}
	return json.Marshal(a.fx.Machines[1].Gauges)
}
func (a *accountSource) Follow(ctx context.Context, fn func(source.Change)) {
	b, _ := json.Marshal(map[string]any{"type": "snapshot", "snapshot": a.fx.Machines[0].Snapshot})
	fn(source.Change{Kind: source.FleetChanged, Payload: b})
	<-ctx.Done()
}

func TestAccountMachinesOnDevices(t *testing.T) {
	src := &accountSource{fx: loadFixture(t)}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	updates := make(chan func(), 64)
	s := &Store{stop: StopDevices}
	s.Run(ctx, src, func(fn func()) { updates <- fn })
	for len(s.Machines) < 4 || s.Machines[0].Snapshot == nil || s.Machines[1].Snapshot == nil || s.Machines[3].Reading {
		select {
		case fn := <-updates:
			fn()
		case <-ctx.Done():
			t.Fatalf("machines %+v", s.Machines)
		}
	}
	if !s.Machines[0].Local || s.Machines[0].ID != "demo-studio" || s.Machines[1].ID != "demo-build" {
		t.Fatalf("order %s %s", s.Machines[0].ID, s.Machines[1].ID)
	}
	view := ui.NewTester(s.View, 1400, 900)
	for _, want := range []string{"Studio Mac", "Build Server", "Nightly Builds", "Old Laptop is signed out. Open Cookrew on it and sign in.", "Not answering yet.", "1 workspace"} {
		if !view.HasText(want) {
			t.Errorf("missing %q in %q", want, view.Texts())
		}
	}
	// A failed read keeps what was read before.
	src.failing.Store(true)
	s.applyRemote("demo-build", nil, false, nil)
	if s.Machines[1].Snapshot == nil {
		t.Fatal("a failed read dropped Build Server's snapshot")
	}
}

func TestAccountMachinesPicture(t *testing.T) {
	src := &accountSource{fx: loadFixture(t)}
	s := &Store{stop: StopDevices, Skin: "ink", src: src}
	s.Machines = []Machine{src.fx.Machines[0]}
	var a accountAnswer
	raw, _ := src.AccountMachines(context.Background())
	json.Unmarshal(raw, &a)
	s.applyAccount(a.Machines)
	f, _ := src.FleetOf(context.Background(), "demo-build")
	g, _ := src.GaugesOf(context.Background(), "demo-build")
	s.applyRemote("demo-build", f, true, g)
	s.applyRemote("quiet", nil, false, nil)
	writePNG(t, "../parity/out/devices-account.png", ui.Render(s.View, 1400, 900, 1))
}

// The transcript is the reference page's (parity/ref-fixture/transcript.json).
type transcriptFile struct {
	Terminals map[string]struct {
		Blocks []json.RawMessage `json:"blocks"`
		Final  bool              `json:"final"`
	} `json:"terminals"`
}

func (a *accountSource) transcript(id string) ([]json.RawMessage, bool) {
	raw, err := os.ReadFile("../parity/ref-fixture/transcript.json")
	if err != nil {
		return nil, false
	}
	var f transcriptFile
	json.Unmarshal(raw, &f)
	t := f.Terminals[id]
	if a.untimed {
		for i, b := range t.Blocks {
			var fields map[string]json.RawMessage
			json.Unmarshal(b, &fields)
			delete(fields, "startedAt")
			delete(fields, "endedAt")
			t.Blocks[i], _ = json.Marshal(fields)
		}
	}
	return t.Blocks, t.Final
}

func (a *accountSource) StreamOpen(_ context.Context, id string) (json.RawMessage, error) {
	blocks, final := a.transcript(id)
	if len(blocks) == 0 {
		return json.RawMessage(`{"index":[],"tail":null}`), nil
	}
	return json.Marshal(map[string]any{"index": []any{}, "tail": map[string]any{"block": blocks[len(blocks)-1], "final": final}})
}

func (a *accountSource) StreamBlocks(_ context.Context, id string, c source.Cursor) (json.RawMessage, error) {
	blocks, _ := a.transcript(id)
	if c.Limit > 0 && len(blocks) > c.Limit {
		blocks = blocks[len(blocks)-c.Limit:]
	}
	return json.Marshal(map[string]any{"blocks": blocks})
}

func (a *accountSource) FollowTail(ctx context.Context, id string, light bool, fn func(json.RawMessage)) {
	<-ctx.Done()
}

// A cast that is ready at 800×600 (revision 3) and sends one frame of that size.
type fakeCast struct {
	a      *accountSource
	h      source.CastHandlers
	closed bool
}

func (a *accountSource) OpenCast(id string, h source.CastHandlers) source.CastLine {
	c := &fakeCast{a: a, h: h}
	go func() {
		h.OnOpen()
		h.OnMessage(map[string]any{"t": "ready", "w": 800.0, "h": 600.0, "revision": 3.0, "mobile": false})
		h.OnMessage(map[string]any{"t": "viewport-state", "width": 800.0, "height": 600.0, "revision": 3.0, "mobile": false, "agentHeld": false, "transitioning": false, "owner": "self", "viewerCount": 1.0})
		img := image.NewRGBA(image.Rect(0, 0, 800, 600))
		draw.Draw(img, img.Bounds(), image.NewUniform(color.RGBA{30, 90, 200, 255}), image.Point{}, draw.Src)
		var b bytes.Buffer
		jpeg.Encode(&b, img, nil)
		h.OnMessage(map[string]any{"t": "frame", "seq": 1.0, "jpeg": b.Bytes(), "meta": map[string]any{"revision": 3.0}})
	}()
	return c
}

func (c *fakeCast) Send(m map[string]any) {
	c.a.mu.Lock()
	defer c.a.mu.Unlock()
	c.a.sentCast = append(c.a.sentCast, m)
}
func (c *fakeCast) Close() { c.closed = true }

func (a *accountSource) BrowserStill(context.Context, string) ([]byte, error) { return nil, nil }

func (a *accountSource) UpdateNode(_ context.Context, id string, patch map[string]any) error {
	a.mu.Lock()
	defer a.mu.Unlock()
	a.updated = append(a.updated, id)
	a.patches = append(a.patches, patch)
	return a.nodeErr
}

// NoteBodies answers the bodies it holds of the notes named, and keeps what was asked.
func (a *accountSource) NoteBodies(_ context.Context, ids []string) (map[string]source.NoteBody, error) {
	a.mu.Lock()
	defer a.mu.Unlock()
	a.bodyAsks = append(a.bodyAsks, append([]string(nil), ids...))
	out := map[string]source.NoteBody{}
	for _, id := range ids {
		if body, ok := a.bodies[id]; ok {
			out[id] = body
		}
	}
	return out, nil
}

// arrivingSource is accountSource whose account lists a new sandbox only from
// its third list on, as the registry does a moment after the order goes ready.
type arrivingSource struct {
	*accountSource
	lists atomic.Int32
}

// Gauges can still be in flight when the sandbox's fleet is ready to show.
func (a *arrivingSource) GaugesOf(ctx context.Context, _ string) (json.RawMessage, error) {
	<-ctx.Done()
	return nil, ctx.Err()
}

func (a *arrivingSource) AccountMachines(context.Context) (json.RawMessage, error) {
	if a.lists.Add(1) < 3 {
		return json.RawMessage(`{"ok":true,"machines":[{"id":"demo-studio","name":"Studio Mac","online":true,"current":true,"workspaces":[]}]}`), nil
	}
	return json.RawMessage(`{"ok":true,"machines":[
	 {"id":"demo-studio","name":"Studio Mac","online":true,"current":true,"workspaces":[]},
	 {"id":"sbx","name":"Sandbox 1","online":true,"current":false,"sandbox":{},"workspaces":[]}]}`), nil
}

func (a *arrivingSource) FleetOf(_ context.Context, id string) (json.RawMessage, error) {
	if id != "sbx" {
		return nil, errors.New("no answer")
	}
	return json.Marshal(a.fx.Machines[1].Snapshot)
}

// A sandbox order gone ready is on the page, read, in seconds: not at the next minute's list.
func TestReadySandboxArrivesAtOnce(t *testing.T) {
	src := &arrivingSource{accountSource: &accountSource{fx: loadFixture(t)}}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	updates := make(chan func(), 64)
	s := &Store{stop: StopDevices}
	s.Run(ctx, src, func(fn func()) { updates <- fn })
	for src.lists.Load() < 1 {
		select {
		case fn := <-updates:
			fn()
		case <-ctx.Done():
			t.Fatal("the list was never read")
		}
	}
	at := time.Now()
	id := "sbx"
	s.setOrders(&sandboxPanel{endedByMe: map[string]string{}, endingSince: map[string]time.Time{}}, []sandboxOrder{{ID: "o1", State: "ready", DeviceID: &id}})
	read := func() bool {
		for _, m := range s.Machines {
			if m.ID == "sbx" && m.Snapshot != nil {
				return true
			}
		}
		return false
	}
	for !read() {
		select {
		case fn := <-updates:
			fn()
		case <-ctx.Done():
			t.Fatalf("the sandbox never arrived: %+v", s.Machines)
		}
	}
	if took := time.Since(at); took > 5*time.Second {
		t.Fatalf("the sandbox took %s to arrive", took)
	}
}
