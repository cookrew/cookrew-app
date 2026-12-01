//go:build !js

package daemon

import (
	"bytes"
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	"github.com/cookrew/cookrew-app/native/app"
	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// M13 on a real, isolated cookrewd: the watch's pairing channels (state, six
// digits, forget), the six words and another computer's (none waiting), and
// the sandbox share's channels (no records; a refusal in words for a device
// that is not there). Then the window: devices → New device → A watch → USE
// SIX DIGITS shows the digits the Mac minted. No account, loopback only.
func TestRealCookrewdWatchAndShare(t *testing.T) {
	if os.Getenv("COOKREW_NATIVE_E2E") != "1" {
		t.Skip("set COOKREW_NATIVE_E2E=1")
	}
	if runtime.GOOS != "darwin" {
		t.Skip("darwin only for now")
	}
	repo, _ := filepath.Abs("../../..")
	base, err := os.MkdirTemp("/tmp", "crn-")
	if err != nil {
		t.Fatal(err)
	}
	defer os.RemoveAll(base)
	opts, err := Isolated(base, repo, 18713)
	if err != nil {
		t.Fatal(err)
	}
	opts.Runtime = filepath.Join(repo, "node_modules/electron/dist/Electron.app/Contents/MacOS/Electron")
	var logs bytes.Buffer
	opts.Stdout, opts.Stderr = &logs, &logs
	owner := source.NewOwner()
	opts.OnEvent = owner.Dispatch
	d, err := Launch(opts)
	if err != nil {
		t.Fatal(err)
	}
	defer func() {
		d.Stop()
		select {
		case <-d.Exited():
		case <-time.After(10 * time.Second):
			d.cmd.Process.Kill()
		}
		if t.Failed() {
			t.Logf("cookrewd log:\n%s", logs.String())
		}
	}()
	ctx, cancel := context.WithTimeout(context.Background(), 90*time.Second)
	defer cancel()
	owner.Link = d.Link
	raw, err := owner.Workspace(ctx)
	if err != nil {
		t.Fatal(err)
	}
	var ws struct {
		ID string `json:"id"`
	}
	json.Unmarshal(raw, &ws)

	var state struct {
		Paired  bool    `json:"paired"`
		Account string  `json:"account"`
		Sealed  bool    `json:"sealed"`
		Claims  float64 `json:"claims"`
		Pending *struct {
			ExpiresAt float64 `json:"expiresAt"`
		} `json:"pending"`
	}
	readState := func() {
		t.Helper()
		raw, err := owner.WatchState(ctx)
		if err != nil || json.Unmarshal(raw, &state) != nil {
			t.Fatalf("watch:state %s %v", raw, err)
		}
	}
	readState()
	if state.Paired || state.Account != "none" || !state.Sealed || state.Pending != nil {
		t.Fatalf("watch:state before: %+v", state)
	}
	raw, err = owner.WatchCode(ctx)
	var code struct {
		Code      string  `json:"code"`
		ExpiresAt float64 `json:"expiresAt"`
		Bases     []struct {
			Kind string `json:"kind"`
			URL  string `json:"url"`
		} `json:"bases"`
	}
	if err != nil || json.Unmarshal(raw, &code) != nil || len(code.Code) != 6 || code.ExpiresAt < float64(time.Now().UnixMilli()) {
		t.Fatalf("watch:code %s %v", raw, err)
	}
	readState()
	if state.Pending == nil {
		t.Fatalf("watch:state after a code: %+v", state)
	}
	if raw, err := owner.WatchForget(ctx); err != nil {
		t.Fatalf("watch:forget %s %v", raw, err)
	}
	for name, call := range map[string]func(context.Context) (json.RawMessage, error){
		"watch:seal-pending": owner.WatchSealPending, "seal:peers-waiting": owner.SealPeersWaiting,
		"share:list": func(c context.Context) (json.RawMessage, error) { return owner.SandboxShareList(c, ws.ID) },
	} {
		raw, err := call(ctx)
		if err != nil || strings.TrimSpace(string(raw)) != "[]" {
			t.Fatalf("%s: %s %v", name, raw, err)
		}
	}
	for name, call := range map[string]func(context.Context) (json.RawMessage, error){
		"share:start": func(c context.Context) (json.RawMessage, error) {
			return owner.SandboxShareStart(c, ws.ID, "no-such-device", map[string]any{"task": "İ 中文 🙂"})
		},
		"share:patch": func(c context.Context) (json.RawMessage, error) {
			return owner.SandboxSharePatch(c, ws.ID, "no-such-device")
		},
	} {
		raw, err := call(ctx)
		var a struct {
			OK  bool   `json:"ok"`
			Why string `json:"why"`
		}
		if err != nil || json.Unmarshal(raw, &a) != nil || a.OK || a.Why == "" {
			t.Fatalf("%s: %s %v", name, raw, err)
		}
		t.Logf("%s refused: %s", name, a.Why)
	}

	// The window: devices → New device → A watch → USE SIX DIGITS. The first
	// run is e2e_test.go's to walk; here it is closed before the window opens.
	if _, err := owner.FirstRunAdvance(ctx, "closed"); err != nil {
		t.Fatal(err)
	}
	updates := make(chan func(), 256)
	s := &app.Store{}
	s.Run(ctx, owner, func(fn func()) { updates <- fn })
	tt := ui.NewTester(s.View, 1180, 900)
	settle := func(d time.Duration) {
		end := time.After(d)
		for {
			select {
			case fn := <-updates:
				fn()
			case <-end:
				tt.Frame()
				return
			}
		}
	}
	settle(2 * time.Second)
	for _, l := range []string{"devices", "New device", "A watch", "PAIR THIS WATCH"} {
		if err := tt.Click(l); err != nil {
			t.Fatalf("click %q: %v %q", l, err, tt.Texts())
		}
		settle(time.Second)
	}
	if !tt.HasText("A watch reaches this Mac from anywhere through your account. Without one, it only works on this network.") || tt.HasText("GET A CODE") {
		t.Fatalf("ask pane: %q", tt.Texts())
	}
	if err := tt.Click("USE SIX DIGITS"); err != nil {
		t.Fatal(err)
	}
	settle(2 * time.Second)
	readState()
	if state.Pending == nil || !tt.HasText("Only on this network. Type the address, then the digits, on the watch.") {
		t.Fatalf("digits pane: %+v %q", state, tt.Texts())
	}
	shown := false
	for _, text := range tt.Texts() {
		shown = shown || len([]rune(text)) == 7 && text[3] == ' '
	}
	if !shown {
		t.Fatalf("no spaced digits: %q", tt.Texts())
	}
}
