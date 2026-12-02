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
)

// An agent card's controls on a real, isolated cookrewd (M10): the rename
// path and its refusals, the dials and the route a card reads, checkpoints,
// the workdir move, and the sealed slots, whose values never come back.
func TestRealCookrewdCards(t *testing.T) {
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
	opts, err := Isolated(base, repo, 18663)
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
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()
	owner.Link = d.Link
	if _, err := owner.Workspace(ctx); err != nil {
		t.Fatal(err)
	}
	create := func(name string) app.Card {
		t.Helper()
		v, err := d.Link.Invoke(ctx, "terminal:create", map[string]string{"name": name, "preset": "Shell", "command": ""})
		if err != nil {
			t.Fatal(err)
		}
		var c app.Card
		b, _ := json.Marshal(v)
		if json.Unmarshal(b, &c) != nil || c.ID == "" {
			t.Fatalf("card: %s", b)
		}
		return c
	}
	scout, other := create("Board scout"), create("Other")

	// The one rename path: saved, refused when empty, refused on a clash in the CLI's words.
	out, err := owner.RenameNode(ctx, scout.ID, "  Scout   Two ")
	if err != nil || !out.OK || out.Name != "Scout Two" {
		t.Fatalf("rename: %+v %v", out, err)
	}
	if out, err = owner.RenameNode(ctx, scout.ID, "   "); err != nil || out.OK || out.Error != "A name needs at least one letter or digit." {
		t.Fatalf("empty rename: %+v %v", out, err)
	}
	if out, err = owner.RenameNode(ctx, scout.ID, other.Name); err != nil || out.OK || !strings.Contains(out.Error, "is already a card in this workspace") {
		t.Fatalf("clash: %+v %v", out, err)
	}

	// The dials and the route a card reads: a shell has no harness, so no rail.
	raw, err := owner.TerminalTuning(ctx, scout.ID)
	if err != nil {
		t.Fatal(err)
	}
	var tuning *app.AgentTuningState
	if err := json.Unmarshal(raw, &tuning); err != nil {
		t.Fatalf("tuning %s: %v", raw, err)
	}
	if tuning != nil && tuning.Harness != nil {
		t.Fatalf("a shell's tuning names a harness: %s", raw)
	}
	if raw, err = owner.ListTuning(ctx); err != nil || !json.Valid(raw) {
		t.Fatalf("tuning list: %s %v", raw, err)
	}
	if raw, err = owner.TerminalRoute(ctx, scout.ID); err != nil {
		t.Fatal(err)
	}
	var route app.CardRouteState
	if err := json.Unmarshal(raw, &route); err != nil || route.Route == "" {
		t.Fatalf("route %s: %v", raw, err)
	}
	t.Logf("a shell card's route: %s", raw)

	// Checkpoints: a fresh card has none.
	if turns, err := owner.ListTurns(ctx, scout.ID); err != nil || len(turns) != 0 {
		t.Fatalf("turns %v %v", turns, err)
	}

	// The sealed slots: the name and the clock come back, the value never does.
	// An isolated HOME has no keychain: the store refuses in its own words, and the vault says them.
	sealed, err := owner.SecretPut(ctx, "e2e-token", "do-not-echo-9137", false)
	stored := true
	switch {
	case err != nil && strings.Contains(err.Error(), "keychain is not available"):
		t.Logf("seal refused here: %v", err)
		stored = false
	case err != nil || sealed.Name != "e2e-token" || sealed.UpdatedAt == 0:
		t.Fatalf("seal: %+v %v", sealed, err)
	}
	list, err := owner.SecretList(ctx)
	if err != nil {
		t.Fatal(err)
	}
	b, _ := json.Marshal(list)
	if stored != strings.Contains(string(b), `"e2e-token"`) || strings.Contains(string(b), "do-not-echo-9137") {
		t.Fatalf("listing %s", b)
	}

	// The workdir move respawns the card in another directory.
	dir := filepath.Join(base, "moved")
	os.Mkdir(dir, 0o700)
	if err := owner.SetTerminalCwd(ctx, scout.ID, dir); err != nil {
		t.Fatal(err)
	}

	// The view's own path: the name field saves through the same channel.
	store := &app.Store{}
	updates := make(chan func(), 64)
	store.Run(ctx, owner, func(fn func()) {
		select {
		case updates <- fn:
		case <-ctx.Done():
		}
	})
	card := func() *app.Card {
		if store.Workspace == nil {
			return nil
		}
		for i := range store.Workspace.Nodes {
			if store.Workspace.Nodes[i].ID == scout.ID {
				return &store.Workspace.Nodes[i]
			}
		}
		return nil
	}
	for c := card(); c == nil || c.Cwd != dir || c.Name != "Scout Two"; c = card() {
		select {
		case fn := <-updates:
			fn()
		case <-ctx.Done():
			t.Fatalf("the canvas never showed the rename and the move: %+v", card())
		}
	}
	app.RenameForTest(store, scout.ID, "Scout Two", "Scout Three")
	for c := card(); c == nil || c.Name != "Scout Three"; c = card() {
		select {
		case fn := <-updates:
			fn()
		case <-ctx.Done():
			t.Fatalf("the field's save never reached the canvas: %+v", card())
		}
	}
}
