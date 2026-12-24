//go:build !js

package daemon

import (
	"bytes"
	"context"
	"encoding/json"
	"image"
	"image/jpeg"
	"image/png"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/cookrew/cookrew-app/native/core/shell"
	"github.com/cookrew/cookrew-app/native/core/source"
)

type e2eNative struct {
	axAsked    int32 // how many times the app was asked to raise the Accessibility prompt
	identAsked int32 // asks that reached the app at all (identity: warmed at connect)
	mu         sync.Mutex
	notes      []shell.Note
	clicked    map[string]func()
	focused    int
	touches    []string // the reasons Touch ID was asked with
}

func (n *e2eNative) Notify(note shell.Note, clicked func(), _ func(string)) {
	n.mu.Lock()
	defer n.mu.Unlock()
	n.notes = append(n.notes, note)
	if n.clicked == nil {
		n.clicked = map[string]func(){}
	}
	n.clicked[note.ID] = clicked
}
func (n *e2eNative) CloseNotification(string) {}
func (n *e2eNative) Displays() []shell.Display {
	return []shell.Display{{ID: "1", X: 0, Y: 0, W: 300, H: 200, ScaleFactor: 2, Primary: true}}
}
func (n *e2eNative) Frames(maxSide int) ([]shell.Frame, error) {
	return []shell.Frame{{DisplayID: "1", JPEG: []byte{0xff, 0xd8, 0xff}, Width: float64(maxSide), Height: float64(maxSide)}}, nil
}
func (n *e2eNative) Rect(shell.Rect, int) ([]byte, error) { return []byte{0xff, 0xd8, 0xd9}, nil }

// windowShot is the picture the "app" hands over: a real PNG, so the bridge can
// crop and fit it exactly as it does a window's.
var windowShot = sync.OnceValue(func() []byte {
	img := image.NewRGBA(image.Rect(0, 0, 1600, 1000))
	for i := range img.Pix {
		img.Pix[i] = uint8(i * 7)
	}
	var buf bytes.Buffer
	png.Encode(&buf, img)
	return buf.Bytes()
})

func (n *e2eNative) Window() ([]byte, error)              { return windowShot(), nil }
func (n *e2eNative) Message(m shell.Message) (int, error) { return m.Default, nil }
func (n *e2eNative) ScreenRecording() bool                { return true }
func (n *e2eNative) Accessibility() bool                  { return true }
func (n *e2eNative) AccessibilityAsk() bool {
	atomic.AddInt32(&n.axAsked, 1)
	return true
}
func (n *e2eNative) TouchIDAvailable() bool { return true }
func (n *e2eNative) TouchID(reason string) string {
	n.mu.Lock()
	n.touches = append(n.touches, reason)
	n.mu.Unlock()
	return "approved"
}
func (n *e2eNative) Identity() shell.Identity {
	atomic.AddInt32(&n.identAsked, 1)
	return shell.Identity{Name: "Cookrew", Bundle: "dev.cookrew.app", Packaged: true}
}
func (n *e2eNative) SecretsAvailable() bool               { return true }
func (n *e2eNative) SecretsKey() (string, error)          { return "a2V5", nil }
func (n *e2eNative) Seal(plain string) (string, error)    { return "c2VhbGVk", nil }
func (n *e2eNative) Unseal(sealed string) (string, error) { return "opened", nil }
func (n *e2eNative) SetTray(*shell.Tray)                  {}
func (n *e2eNative) Focus() {
	n.mu.Lock()
	n.focused++
	n.mu.Unlock()
}
func (n *e2eNative) snapshot() ([]shell.Note, int) {
	n.mu.Lock()
	defer n.mu.Unlock()
	return append([]shell.Note(nil), n.notes...), n.focused
}

// The native shell's services on a real, isolated cookrewd (core/shell,
// electron-shim.ts · $shell:*): an agent waiting on another machine, told while
// the window is not focused, is a desktop notification here; its click brings
// the window to the front; a cookrew:// link and a second launch do the same,
// as main's open-url and second-instance handlers do.
func TestRealCookrewdShell(t *testing.T) {
	if os.Getenv("COOKREW_NATIVE_E2E") != "1" {
		t.Skip("set COOKREW_NATIVE_E2E=1")
	}
	if runtime.GOOS != "darwin" {
		t.Skip("darwin only for now")
	}
	repo, _ := filepath.Abs("../../..")
	base, err := os.MkdirTemp("/tmp", "crh-")
	if err != nil {
		t.Fatal(err)
	}
	defer os.RemoveAll(base)
	opts, err := Isolated(base, repo, 18739)
	if err != nil {
		t.Fatal(err)
	}
	opts.Runtime = CheckoutRuntime(repo)
	logs := &syncBuffer{}
	opts.Stdout, opts.Stderr = logs, logs
	owner := source.NewOwner()
	native := &e2eNative{}
	b := &shell.Bridge{Native: native}
	opened := make(chan map[string]any, 4) // what a pressed notification opens
	opts.OnEvent = func(ch string, args []any) {
		if ch == "hitl:open" && len(args) > 0 {
			if to, ok := args[0].(map[string]any); ok {
				opened <- to
			}
		}
		if !b.Event(ch, args) {
			owner.Dispatch(ch, args)
		}
	}
	d, err := Launch(opts)
	if err != nil {
		t.Fatal(err)
	}
	defer func() {
		d.Stop()
		<-d.Exited()
		if t.Failed() {
			t.Logf("cookrewd log:\n%s", logs.String())
		}
	}()
	owner.Link = d.Link
	b.Send, b.Window = d.Link.Send, d.Link.Window
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()
	if _, err := owner.Workspace(ctx); err != nil {
		t.Fatal(err)
	}
	until := func(what string, ok func() bool) {
		t.Helper()
		for deadline := time.Now().Add(20 * time.Second); !ok(); time.Sleep(50 * time.Millisecond) {
			if time.Now().After(deadline) {
				notes, focused := native.snapshot()
				t.Fatalf("%s: notes %+v, focused %d", what, notes, focused)
			}
		}
	}
	moment := map[string]any{"kind": "waiting", "id": "agent-1", "name": "Planner", "machineId": "m-1", "machineName": "Studio", "workspaceId": "w-1", "workspaceName": "Release 中文"}
	// Told with the window in front too (owner 2026-12-24).
	d.Link.Send("notify:remote", moment)
	until("the notification in front", func() bool { notes, _ := native.snapshot(); return len(notes) == 1 })
	b.Focused(false)
	d.Link.Send("notify:remote", map[string]any{"kind": "waiting", "id": "agent-2", "name": "Reviewer", "machineId": "m-1", "machineName": "Studio", "workspaceId": "w-1", "workspaceName": "Release 中文"})
	until("the notification", func() bool { notes, _ := native.snapshot(); return len(notes) == 2 })
	notes, _ := native.snapshot()
	notes = notes[1:]
	if !strings.Contains(notes[0].Title+" "+notes[0].Body, "Reviewer") || notes[0].ID == "" {
		t.Fatalf("note %+v", notes[0])
	}
	native.mu.Lock()
	click := native.clicked[notes[0].ID]
	native.mu.Unlock()
	click()
	until("the click's focus", func() bool { _, f := native.snapshot(); return f >= 1 })
	select {
	case to := <-opened:
		if to["kind"] != "agent" || to["id"] != "agent-2" || to["machineId"] != "m-1" || to["workspaceId"] != "w-1" {
			t.Fatalf("the click opens %+v", to)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("the click opens nothing")
	}
	_, before := native.snapshot()
	b.SecondInstance([]string{"/Applications/Cookrew.app/Contents/MacOS/Cookrew"})
	until("a second launch's focus", func() bool { _, f := native.snapshot(); return f > before })
	_, before = native.snapshot()
	// Main reads the link (it is not one it acts on, and says so) and brings the window up.
	b.OpenURL("cookrew://nothing-here")
	until("a link's focus", func() bool { _, f := native.snapshot(); return f > before })
	until("the link read", func() bool { return strings.Contains(logs.String(), "deep link refused: not a shape this app acts on") })
	b.Power("resume")
	time.Sleep(300 * time.Millisecond)
	if l := logs.String(); strings.Contains(l, "which nothing hears") || strings.Contains(l, "may not emit") {
		t.Fatalf("the shell's words were refused:\n%s", l)
	}
}

// syncBuffer is a log the test reads while the daemon still writes it.
type syncBuffer struct {
	mu sync.Mutex
	b  bytes.Buffer
}

func (s *syncBuffer) Write(p []byte) (int, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.b.Write(p)
}

func (s *syncBuffer) String() string {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.b.String()
}

// THE APP'S PICTURE OF ITS OWN WINDOW (core/shell · Window, workspace-shots.ts):
// the daemon cannot see a window, so a workspace's shot is asked of the app over
// the link and comes back as the JPEG the wall draws.
func TestRealCookrewdWindowShot(t *testing.T) {
	if os.Getenv("COOKREW_NATIVE_E2E") != "1" {
		t.Skip("set COOKREW_NATIVE_E2E=1")
	}
	if runtime.GOOS != "darwin" {
		t.Skip("darwin only for now")
	}
	repo, _ := filepath.Abs("../../..")
	base, err := os.MkdirTemp("/tmp", "crw-")
	if err != nil {
		t.Fatal(err)
	}
	defer os.RemoveAll(base)
	opts, err := Isolated(base, repo, 18743)
	if err != nil {
		t.Fatal(err)
	}
	opts.Runtime = CheckoutRuntime(repo)
	var logs syncBuffer
	opts.Stdout, opts.Stderr = &logs, &logs
	owner := source.NewOwner()
	native := &e2eNative{}
	b := &shell.Bridge{Native: native}
	opts.OnEvent = func(ch string, args []any) {
		if !b.Event(ch, args) {
			owner.Dispatch(ch, args)
		}
	}
	d, err := Launch(opts)
	if err != nil {
		t.Fatal(err)
	}
	defer func() {
		d.Stop()
		<-d.Exited()
		if t.Failed() {
			t.Logf("cookrewd log:\n%s", logs.String())
		}
	}()
	owner.Link = d.Link
	b.Send, b.Window = d.Link.Send, d.Link.Window
	d.Link.SetAsk(b.Ask)
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()
	if _, err := owner.Workspace(ctx); err != nil {
		t.Fatal(err)
	}
	list, err := owner.Workspaces(ctx)
	if err != nil {
		t.Fatal(err)
	}
	var ws struct {
		ActiveID string `json:"activeId"`
	}
	json.Unmarshal(list, &ws)
	taken, err := d.Link.Invoke(ctx, "workspace:snap", map[string]any{"x": 0, "y": 0, "width": 860, "height": 516})
	if err != nil {
		t.Fatal(err)
	}
	if taken != true {
		t.Fatalf("the shot was not taken: %v\n%s", taken, logs.String())
	}
	// The wall's file: a JPEG no wider than SHOT_MAX_WIDTH, written where the daemon keeps them.
	file := filepath.Join(base, "home", ".cookrew", "workspace-shots", ws.ActiveID+".jpg")
	raw, err := os.ReadFile(file)
	if err != nil {
		t.Fatalf("no picture at %s: %v", file, err)
	}
	img, err := jpeg.Decode(bytes.NewReader(raw))
	if err != nil {
		t.Fatalf("not a JPEG: %v", err)
	}
	// Cropped to the canvas' rect (860×516), never wider than the wall draws.
	if b := img.Bounds(); b.Dx() != 860 || b.Dy() != 516 {
		t.Fatalf("shot %v, want 860×516", b)
	}
}

// THE ALLOW CLICK REACHES THE PROMPTING CALL (D1). The panel's "Allow" goes to
// main's use:screen-settings, and from there to
// isTrustedAccessibilityClient(true) — the call that makes macOS list the app —
// not to a status read. Real daemon, real IPC; the app's hands are the fake.
func TestRealCookrewdAccessibilityPrompt(t *testing.T) {
	if os.Getenv("COOKREW_NATIVE_E2E") != "1" {
		t.Skip("set COOKREW_NATIVE_E2E=1")
	}
	if runtime.GOOS != "darwin" {
		t.Skip("darwin only for now")
	}
	repo, _ := filepath.Abs("../../..")
	base, err := os.MkdirTemp("/tmp", "crw-ax-")
	if err != nil {
		t.Fatal(err)
	}
	defer os.RemoveAll(base)
	opts, err := Isolated(base, repo, 18745)
	if err != nil {
		t.Fatal(err)
	}
	opts.Runtime = CheckoutRuntime(repo)
	var logs syncBuffer
	opts.Stdout, opts.Stderr = &logs, &logs
	owner := source.NewOwner()
	native := &e2eNative{}
	b := &shell.Bridge{Native: native}
	opts.OnEvent = func(ch string, args []any) {
		if !b.Event(ch, args) {
			owner.Dispatch(ch, args)
		}
	}
	d, err := Launch(opts)
	if err != nil {
		t.Fatal(err)
	}
	defer func() {
		d.Stop()
		<-d.Exited()
		if t.Failed() {
			t.Logf("cookrewd log:\n%s", logs.String())
		}
	}()
	owner.Link = d.Link
	b.Send, b.Window = d.Link.Send, d.Link.Window
	d.Link.SetAsk(b.Ask)
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()
	if _, err := owner.Workspace(ctx); err != nil {
		t.Fatal(err)
	}
	// main builds its sources from the screens it can see, and openSettings
	// answers without them: wait until the list it hands the panel has one.
	ready := time.Now().Add(30 * time.Second)
	for time.Now().Before(ready) {
		out, err := d.Link.Invoke(ctx, "use:sources")
		if err == nil {
			if m, _ := out.(map[string]any); m != nil {
				if screens, _ := m["screens"].([]any); len(screens) > 0 {
					break
				}
			}
		}
		time.Sleep(100 * time.Millisecond)
	}
	if got := atomic.LoadInt32(&native.axAsked); got != 0 {
		t.Fatalf("the prompt was raised just by reading the state (%d)", got)
	}
	t.Logf("asks that reached the app before the settings call: identity=%d", atomic.LoadInt32(&native.identAsked))
	out, err := d.Link.Invoke(ctx, "use:screen-settings", "accessibility")
	if err != nil {
		t.Fatal(err)
	}
	if ok, _ := out.(map[string]any)["ok"].(bool); !ok {
		t.Fatalf("the settings door refused: %v\n%s", out, logs.String())
	}
	// The ask is asynchronous by nature (main does not wait for a person);
	// it must arrive, once.
	deadline := time.Now().Add(10 * time.Second)
	for time.Now().Before(deadline) && atomic.LoadInt32(&native.axAsked) == 0 {
		time.Sleep(20 * time.Millisecond)
	}
	if got := atomic.LoadInt32(&native.axAsked); got != 1 {
		t.Fatalf("the app was asked to prompt %d times\n%s", got, logs.String())
	}
}

// TOUCH ID IS OFFERED WHEN THE APP CAN ASK FOR IT (B4). The daemon has no
// identity to present the sheet with; the app answers canPromptTouchID, so the
// account's status offers it, and the lock's USE TOUCH ID asks the app. Real
// daemon, real IPC; the app's hands are the fake (a person's finger is not
// automatable).
func TestRealCookrewdTouchIDOffered(t *testing.T) {
	if os.Getenv("COOKREW_NATIVE_E2E") != "1" {
		t.Skip("set COOKREW_NATIVE_E2E=1")
	}
	if runtime.GOOS != "darwin" {
		t.Skip("darwin only for now")
	}
	repo, _ := filepath.Abs("../../..")
	base, err := os.MkdirTemp("/tmp", "crw-tid-")
	if err != nil {
		t.Fatal(err)
	}
	defer os.RemoveAll(base)
	opts, err := Isolated(base, repo, 18749)
	if err != nil {
		t.Fatal(err)
	}
	opts.Runtime = CheckoutRuntime(repo)
	var logs syncBuffer
	opts.Stdout, opts.Stderr = &logs, &logs
	owner := source.NewOwner()
	native := &e2eNative{}
	b := &shell.Bridge{Native: native}
	opts.OnEvent = func(ch string, args []any) {
		if !b.Event(ch, args) {
			owner.Dispatch(ch, args)
		}
	}
	d, err := Launch(opts)
	if err != nil {
		t.Fatal(err)
	}
	defer func() {
		d.Stop()
		<-d.Exited()
		if t.Failed() {
			t.Logf("cookrewd log:\n%s", logs.String())
		}
	}()
	owner.Link = d.Link
	b.Send, b.Window = d.Link.Send, d.Link.Window
	d.Link.SetAsk(b.Ask)
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()
	if _, err := owner.Workspace(ctx); err != nil {
		t.Fatal(err)
	}
	var touch map[string]any
	deadline := time.Now().Add(15 * time.Second)
	for time.Now().Before(deadline) {
		out, err := d.Link.Invoke(ctx, "account:status")
		if err != nil {
			t.Fatal(err)
		}
		touch, _ = out.(map[string]any)["touchId"].(map[string]any)
		if touch["available"] == true {
			break
		}
		time.Sleep(100 * time.Millisecond)
	}
	if touch["available"] != true {
		t.Fatalf("the account does not offer Touch ID the app can ask for: %v", touch)
	}
	// Signed out, nothing is locked: unlocking asks no finger.
	out, err := d.Link.Invoke(ctx, "account:unlockTouchId")
	if err != nil {
		t.Fatal(err)
	}
	if ok, _ := out.(map[string]any)["ok"].(bool); ok {
		t.Fatalf("a signed-out account unlocked by Touch ID: %v", out)
	}
	native.mu.Lock()
	drawn := len(native.touches)
	native.mu.Unlock()
	if drawn != 0 {
		t.Fatalf("Touch ID was asked for with Touch ID off: %d", drawn)
	}
}
