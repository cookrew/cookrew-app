//go:build !js

package daemon

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"testing"
	"time"

	"github.com/cookrew/cookrew-app/native/core/api"
	"github.com/cookrew/cookrew-app/native/core/source"
)

// Mark read on a reply known only from its saved history (owner 2026-12-05:
// "mark read不生效"; ✓ = replied → no longer replied). The seen lands in the
// annotation sidecar while the ledger file stays as it was; the fleet's cached
// ledger keyed on that file alone kept saying replied forever.
func TestRealCookrewdMarkReadLeavesReplied(t *testing.T) {
	if os.Getenv("COOKREW_NATIVE_E2E") != "1" {
		t.Skip("set COOKREW_NATIVE_E2E=1")
	}
	if runtime.GOOS != "darwin" {
		t.Skip("darwin only for now")
	}
	repo, _ := filepath.Abs("../../..")
	base, err := os.MkdirTemp("/tmp", "crm-")
	if err != nil {
		t.Fatal(err)
	}
	defer os.RemoveAll(base)
	const port = 18681

	launch := func() (*source.Owner, func(), *bytes.Buffer) {
		t.Helper()
		opts, err := Isolated(base, repo, port)
		if err != nil {
			t.Fatal(err)
		}
		opts.Runtime = CheckoutRuntime(repo)
		logs := &bytes.Buffer{}
		opts.Stdout, opts.Stderr = logs, logs
		owner := source.NewOwner()
		opts.OnEvent = owner.Dispatch
		d, err := Launch(opts)
		if err != nil {
			t.Fatal(err)
		}
		owner.Link = d.Link
		return owner, func() {
			d.Stop()
			select {
			case <-d.Exited():
			case <-time.After(10 * time.Second):
				d.cmd.Process.Kill()
			}
		}, logs
	}
	ctx, cancel := context.WithTimeout(context.Background(), 150*time.Second)
	defer cancel()

	// A card, then a finished, unread turn in its saved history only.
	owner, stop, _ := launch()
	if _, err := owner.Workspace(ctx); err != nil {
		stop()
		t.Fatal(err)
	}
	v, err := owner.Link.Invoke(ctx, "terminal:create", map[string]string{"name": "Ledger reply", "preset": "Shell", "command": ""})
	if err != nil {
		stop()
		t.Fatal(err)
	}
	var card struct{ ID string }
	b, _ := json.Marshal(v)
	if json.Unmarshal(b, &card) != nil || card.ID == "" {
		stop()
		t.Fatalf("card: %s", b)
	}
	stop()
	turns := filepath.Join(base, "home", ".cookrew", "turns")
	if err := os.MkdirAll(turns, 0o700); err != nil {
		t.Fatal(err)
	}
	now := time.Now().UnixMilli()
	rec, _ := json.Marshal(map[string]any{"index": 1, "prompt": "build it", "reply": "built", "startedAt": now - 60_000, "endedAt": now - 30_000, "final": true})
	if err := os.WriteFile(filepath.Join(turns, card.ID+".jsonl"), append(rec, '\n'), 0o600); err != nil {
		t.Fatal(err)
	}

	owner, stop, logs := launch()
	defer stop()
	defer func() {
		if t.Failed() {
			t.Logf("cookrewd log:\n%s", logs.String())
		}
	}()
	if _, err := owner.Workspace(ctx); err != nil {
		t.Fatal(err)
	}
	raw, err := os.ReadFile(filepath.Join(base, "home", ".cookrew", "pairing-token"))
	if err != nil {
		t.Fatal(err)
	}
	token := string(bytes.TrimSpace(raw))
	c := api.NewConsole(func() string { return token })
	c.Enter(api.Scope{Base: "http://127.0.0.1:" + itoa(port)})
	phase := func() (string, string) {
		var snap struct {
			Workspaces []struct {
				Agents []struct{ ID, Phase, PhaseSource string }
			}
		}
		probe, done := context.WithTimeout(ctx, 3*time.Second)
		defer done()
		if err := c.Get(probe, "/api/fleet", &snap); err != nil {
			var refused *api.HTTPError
			if errors.As(err, &refused) {
				t.Fatalf("fleet: %v", err)
			}
			return "", ""
		}
		for _, ws := range snap.Workspaces {
			for _, a := range ws.Agents {
				if a.ID == card.ID {
					return a.Phase, a.PhaseSource
				}
			}
		}
		return "", ""
	}
	until := func(what string, ok func(string) bool) (string, string) {
		for {
			p, src := phase()
			if ok(p) {
				return p, src
			}
			if ctx.Err() != nil {
				t.Fatalf("%s: phase %q (%s)", what, p, src)
			}
			time.Sleep(300 * time.Millisecond)
		}
	}
	p, src := until("the unread reply", func(p string) bool { return p == "replied" })
	t.Logf("before: %s (%s)", p, src)

	// ✓: the tracker's read, the door MyGo and a phone use.
	if err := (&source.Remote{API: c}).TurnSeen(ctx, card.ID); err != nil {
		t.Fatalf("seen: %v", err)
	}
	read, readCtx := context.WithTimeout(ctx, 20*time.Second)
	defer readCtx()
	for {
		p, src = phase()
		if p != "" && p != "replied" {
			break
		}
		if read.Err() != nil {
			t.Fatalf("marked read, the fleet still says %q (%s)", p, src)
		}
		time.Sleep(300 * time.Millisecond)
	}
	t.Logf("after: %s (%s)", p, src)
}
