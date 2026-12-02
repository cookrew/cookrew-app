//go:build !js

package daemon

import (
	"bytes"
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"runtime"
	"testing"
	"time"

	"github.com/cookrew/cookrew-app/native/app"
	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// M12 on a real, isolated cookrewd: save a team, see it as a template, make a
// workspace from it and import it as a session from the import sheet's shelf
// (driven through the window), fork the live canvas, and the import sheet's
// refusal at an address nobody serves. No account, no network beyond loopback.
func TestRealCookrewdTeams(t *testing.T) {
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
	opts, err := Isolated(base, repo, 18691)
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
	if _, err := owner.Workspace(ctx); err != nil {
		t.Fatal(err)
	}
	var ids []string
	for _, name := range []string{"Planner İ", "Writer 中文"} {
		v, err := d.Link.Invoke(ctx, "terminal:create", map[string]string{"name": name, "preset": "Shell", "command": ""})
		if err != nil {
			t.Fatal(err)
		}
		var c app.Card
		b, _ := json.Marshal(v)
		json.Unmarshal(b, &c)
		ids = append(ids, c.ID)
	}

	// Save → listed, with its shape.
	const team = "Release crew 🚀"
	if err := owner.TeamSave(ctx, team, ids); err != nil {
		t.Fatal(err)
	}
	teams, err := owner.TeamList(ctx)
	if err != nil {
		t.Fatal(err)
	}
	var saved *source.TeamMeta
	for i := range teams {
		if teams[i].Name == team {
			saved = &teams[i]
		}
	}
	if saved == nil || saved.TerminalCount != 2 || saved.Preview == nil || len(saved.Preview.Items) != 2 {
		t.Fatalf("saved team %+v in %+v", saved, teams)
	}
	for _, read := range []func(context.Context) error{
		func(ctx context.Context) error { _, err := owner.RoleList(ctx); return err },
		func(ctx context.Context) error { _, err := owner.ServingList(ctx); return err },
		func(ctx context.Context) error { _, err := owner.ServingSessions(ctx); return err },
	} {
		if err := read(ctx); err != nil {
			t.Fatal(err)
		}
	}
	count := func() int {
		raw, err := owner.Workspaces(ctx)
		if err != nil {
			t.Fatal(err)
		}
		var l app.WorkspaceList
		json.Unmarshal(raw, &l)
		return len(l.Workspaces)
	}
	before := count()

	// A workspace from the template (the create sheet's FROM TEMPLATE).
	dir := filepath.Join(base, "from-template")
	os.MkdirAll(dir, 0o755)
	if _, err := owner.CreateWorkspace(ctx, "From template", dir, team); err != nil {
		t.Fatal(err)
	}
	if n := count(); n != before+1 {
		t.Fatalf("workspaces %d → %d after create from template", before, n)
	}

	// Fork the live canvas, whole.
	raw, _ := owner.Workspace(ctx)
	var ws app.Workspace
	json.Unmarshal(raw, &ws)
	var all []string
	for _, n := range ws.Nodes {
		all = append(all, n.ID)
	}
	spec := source.TeamForkSpec{Name: "Fork İ", NodeIDs: all, Choices: []source.TeamForkChoice{}, Dirs: []string{dir}, Worktree: false}
	if err := owner.TeamFork(ctx, spec); err != nil {
		t.Fatalf("fork: %v", err)
	}
	if n := count(); n != before+2 {
		t.Fatalf("workspaces %d after fork", n)
	}

	// The window: the import sheet as a cookrew://install link opens it (import-request.ts;
	// the Seats tab's OPEN asks the same, but needs an account) → the saved team on the
	// shelf → a session workspace.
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
	if !s.RequestImport("") {
		t.Fatal("no import sheet answered")
	}
	settle(time.Second)
	if !tt.HasText(team) || !tt.HasText("2 agents · 2 cards · saved here, only you see it") {
		t.Fatalf("shelf: %q", tt.Texts())
	}
	// An address nobody serves, on loopback: the sheet's own sentence, never a raw error.
	if err := tt.Click("Served team address"); err != nil {
		t.Fatal(err)
	}
	tt.Type("127.0.0.1:9/nobody")
	tt.Frame()
	tt.Click("LOOK UP")
	settle(5 * time.Second)
	inspected, _ := owner.ServeInspect(ctx, "127.0.0.1:9/nobody")
	t.Logf("inspect of a dead address: %s", inspected)
	said := false
	for _, s := range []string{"That doesn't look like a served address.", "Nobody is serving a team at that address.", "Couldn't reach that address", "offline right now", "didn't answer just now", "Couldn't read that address."} {
		said = said || tt.HasText(s)
	}
	if !said {
		t.Fatalf("lookup said: %q", tt.Texts())
	}
	tt.Key(0, ui.KeyEscape)
	settle(500 * time.Millisecond)
	if !s.RequestImport("") {
		t.Fatal("no import sheet answered")
	}
	settle(time.Second)
	for _, l := range []string{team} {
		if err := tt.Click(l); err != nil {
			t.Fatalf("click %q: %v %q", l, err, tt.Texts())
		}
		settle(2 * time.Second)
	}
	if n := count(); n != before+3 {
		t.Fatalf("workspaces %d after importing the saved team (want %d)", n, before+3)
	}
}
