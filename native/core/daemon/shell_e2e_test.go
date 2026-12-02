//go:build !js

package daemon

import (
	"bytes"
	"context"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/cookrew/cookrew-app/native/core/shell"
	"github.com/cookrew/cookrew-app/native/core/source"
)

type e2eNative struct {
	mu      sync.Mutex
	notes   []shell.Note
	clicked map[string]func()
	focused int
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
func (n *e2eNative) SetTray(*shell.Tray)      {}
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
	opts.Runtime = filepath.Join(repo, "node_modules/electron/dist/Electron.app/Contents/MacOS/Electron")
	logs := &syncBuffer{}
	opts.Stdout, opts.Stderr = logs, logs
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
	// The window has the focus: the notifier stays quiet.
	d.Link.Send("notify:remote", moment)
	time.Sleep(time.Second)
	if notes, _ := native.snapshot(); len(notes) != 0 {
		t.Fatalf("told while focused: %+v", notes)
	}
	b.Focused(false)
	d.Link.Send("notify:remote", map[string]any{"kind": "waiting", "id": "agent-2", "name": "Reviewer", "machineId": "m-1", "machineName": "Studio", "workspaceId": "w-1", "workspaceName": "Release 中文"})
	until("the notification", func() bool { notes, _ := native.snapshot(); return len(notes) == 1 })
	notes, _ := native.snapshot()
	if !strings.Contains(notes[0].Title+" "+notes[0].Body, "Reviewer") || notes[0].ID == "" {
		t.Fatalf("note %+v", notes[0])
	}
	native.mu.Lock()
	click := native.clicked[notes[0].ID]
	native.mu.Unlock()
	click()
	until("the click's focus", func() bool { _, f := native.snapshot(); return f >= 1 })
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
