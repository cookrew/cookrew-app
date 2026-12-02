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
	"syscall"
	"testing"
	"time"

	"github.com/cookrew/cookrew-app/native/app"
	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// An agent's life on a real, isolated cookrewd, walked through the MyGo view
// only (P1 behaviour QA against Electron's flow): the board finds it, its
// card opens, its full view shows the live shell, words typed there run in
// that shell, the full view's tools make it a note and a browser (stored and
// wired to it, as make-card.ts does), and its × asks, then removes the card
// and ends its shell.
func TestRealCookrewdAgentLifecycle(t *testing.T) {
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
	opts, err := Isolated(base, repo, 18757)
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
			t.Error("cookrewd did not exit when the leash dropped")
		}
		if t.Failed() {
			t.Logf("cookrewd log:\n%s", logs.String())
		}
	}()
	ctx, cancel := context.WithTimeout(context.Background(), 120*time.Second)
	defer cancel()
	owner.Link = d.Link
	if _, err := owner.Workspace(ctx); err != nil {
		t.Fatal(err)
	}
	const name = "Lifecycle scout"
	created, err := d.Link.Invoke(ctx, "terminal:create", map[string]string{"name": name, "preset": "Shell", "command": ""})
	if err != nil {
		t.Fatal(err)
	}
	var agent app.Card
	if b, _ := json.Marshal(created); json.Unmarshal(b, &agent) != nil || agent.ID == "" {
		t.Fatalf("agent: %v", created)
	}
	// Past the first run (TestRealCookrewd walks it): closed, the stage itself.
	if stage, err := owner.FirstRunAdvance(ctx, "closed"); err != nil || stage != "closed" {
		t.Fatalf("first run: %q %v", stage, err)
	}
	var shells []int
	for deadline := time.Now().Add(10 * time.Second); len(shells) == 0; time.Sleep(100 * time.Millisecond) {
		if shells = shellsOf(t, d.cmd.Process.Pid); len(shells) == 0 && time.Now().After(deadline) {
			t.Fatal("the agent's shell is not the daemon's child")
		}
	}

	store := &app.Store{}
	updates := make(chan func(), 64)
	store.Run(ctx, owner, func(fn func()) {
		select {
		case updates <- fn:
		case <-ctx.Done():
		}
	})
	view := ui.NewTester(store.View, 1180, 760)
	// settle runs the store's updates and frames until ready, or fails saying what it waited for.
	settle := func(what string, ready func() bool) {
		t.Helper()
		deadline := time.After(30 * time.Second)
		for view.Frame(); !ready(); view.Frame() {
			select {
			case update := <-updates:
				update()
			case <-time.After(50 * time.Millisecond):
			case <-deadline:
				t.Fatalf("%s: %q", what, view.Texts())
			}
		}
	}
	// click presses at rest: the zoom walks on the wall clock, and a press mid-walk can miss (TestRealCookrewd · rest).
	click := func(label string) {
		t.Helper()
		settle("no "+label, func() bool { _, ok := view.Find(label); return ok })
		for deadline := time.Now().Add(5 * time.Second); view.FramePending(); view.Frame() {
			if time.Now().After(deadline) {
				t.Fatalf("the stage never rests before %q", label)
			}
			time.Sleep(16 * time.Millisecond)
		}
		if err := view.Click(label); err != nil {
			t.Fatal(err)
		}
		view.Frame()
	}
	nodes := func() (out map[string]app.Card, wired map[string]bool) {
		raw, err := owner.Workspace(ctx)
		if err != nil {
			t.Fatal(err)
		}
		var ws app.Workspace
		if err := json.Unmarshal(raw, &ws); err != nil {
			t.Fatal(err)
		}
		out, wired = map[string]app.Card{}, map[string]bool{}
		for _, n := range ws.Nodes {
			out[n.ID] = n
		}
		for _, c := range ws.Connections {
			if c.A == agent.ID {
				wired[c.B] = true
			}
			if c.B == agent.ID {
				wired[c.A] = true
			}
		}
		return out, wired
	}
	kindsWired := func(kind string) int {
		all, wired := nodes()
		n := 0
		for id := range wired {
			if all[id].Kind == kind {
				n++
			}
		}
		return n
	}

	settle("the crew", func() bool { return store.Workspace != nil && len(store.Workspace.Nodes) > 0 })
	// The board finds it; its row opens its card on the crew.
	click("Search the board")
	view.Type(name)
	settle("the row", func() bool { return view.HasText(name) && view.HasText("SHELL") })
	click(name)
	settle("its card", func() bool { return view.HasText(name + "'s card") })

	// Its full view: a shell keeps no record, so it is live — the terminal itself.
	click("Open " + name + " in full")
	click(name + "'s terminal")
	marker := filepath.Join(base, "typed-in-mygo")
	view.Type("echo from-mygo > " + marker)
	view.Key(0, ui.KeyEnter)
	settle("the typed command ran in the agent's shell", func() bool {
		b, err := os.ReadFile(marker)
		return err == nil && strings.TrimSpace(string(b)) == "from-mygo"
	})

	// Its tools make a note and a browser, each stored and wired to it.
	click("New note for " + name)
	settle("a note wired to it", func() bool { return kindsWired("note") == 1 })
	// The view's own tools are idle again once its store has the note (a make in flight disables them).
	settle("the note in the view", func() bool { return view.HasText(name + " note") })
	// The note's event toast stands over the tools' corner, in Electron too (agent-roster.css ·
	// .spawn-toasts: fixed, top 60, right 16, pointer-events auto): dismissed, as a person would.
	// A make brings more than one event (the card, its wire), so the column is clear only once
	// no toast has stood there for a moment.
	clearSince := time.Time{}
	settle("the toasts gone", func() bool {
		if view.Click("Dismiss") == nil {
			clearSince = time.Time{}
			return false
		}
		if clearSince.IsZero() {
			clearSince = time.Now()
		}
		return time.Since(clearSince) > 1500*time.Millisecond
	})
	click("New browser for " + name)
	settle("a browser wired to it", func() bool { return kindsWired("browser") == 1 })

	// Its ×: the confirmation first, then the card goes and its shell ends.
	click("Remove " + name)
	settle("the confirmation", func() bool { return view.HasText("Close this agent?") })
	click("Close agent")
	settle("the card gone", func() bool { all, _ := nodes(); _, still := all[agent.ID]; return !still })
	for deadline := time.Now().Add(15 * time.Second); ; time.Sleep(200 * time.Millisecond) {
		alive := 0
		for _, pid := range shells {
			if syscall.Kill(pid, 0) == nil {
				alive++
			}
		}
		if alive == 0 {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("%d of the agent's shells outlived its card", alive)
		}
	}
}
