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
	"strings"
	"testing"
	"time"

	"github.com/cookrew/cookrew-app/native/core/api"
	"github.com/cookrew/cookrew-app/native/core/source"
)

// The HITL book on a real, isolated cookrewd (owner 2026-12-05; design
// docs/hitl-clear-2026-12-05): the owner's marks written from the desktop link
// and from a phone's API land in the machine's one book, a spent snooze drops
// out of it, the owner's own note edit is a look, and the starting point and
// the marks outlive a restart of the daemon (MyGo lost both on every restart).
func TestRealCookrewdHitlBook(t *testing.T) {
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
	const port = 18671

	type book struct {
		Cutoff float64 `json:"cutoff"`
		Rows   []struct {
			Type     string `json:"type"`
			EntityID string `json:"entityId"`
			Details  string `json:"details"`
		} `json:"rows"`
	}
	has := func(b book, typ, id string) bool {
		for _, r := range b.Rows {
			if r.Type == typ && r.EntityID == id {
				return true
			}
		}
		return false
	}

	// One run of the daemon on this base: its owner link and its logs; stopped by the returned func.
	launch := func(t *testing.T) (*source.Owner, func(), *bytes.Buffer) {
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
		stop := func() {
			d.Stop()
			select {
			case <-d.Exited():
			case <-time.After(10 * time.Second):
				d.cmd.Process.Kill()
				t.Error("cookrewd did not exit when the leash dropped")
			}
		}
		return owner, stop, logs
	}
	readBook := func(ctx context.Context, owner *source.Owner) book {
		t.Helper()
		raw, err := owner.ReadHitlBook(ctx)
		if err != nil {
			t.Fatalf("book: %v", err)
		}
		var b book
		if err := json.Unmarshal(raw, &b); err != nil {
			t.Fatalf("book %s: %v", raw, err)
		}
		return b
	}

	ctx, cancel := context.WithTimeout(context.Background(), 120*time.Second)
	defer cancel()
	owner, stop, logs := launch(t)
	defer func() {
		if t.Failed() {
			t.Logf("cookrewd log:\n%s", logs.String())
		}
	}()
	if _, err := owner.Workspace(ctx); err != nil {
		stop()
		t.Fatal(err)
	}

	cutoff, err := owner.HitlCutoff(ctx)
	if err != nil {
		stop()
		t.Fatalf("cutoff: %v", err)
	}
	now := float64(time.Now().UnixMilli())
	marks := []map[string]any{
		{"kind": "read", "what": "item", "id": "note-e2e", "at": cutoff + 500},
		{"kind": "read", "what": "wait", "id": "agent-e2e", "at": 700},
		{"kind": "snooze", "what": "agent", "id": "agent-later", "at": 100, "until": now + 30*60_000},
		{"kind": "snooze", "what": "item", "id": "item-spent", "at": 1, "until": 2},
	}
	if err := owner.HitlMarks(ctx, marks); err != nil {
		stop()
		t.Fatalf("marks: %v", err)
	}
	// A bad write is refused whole.
	if err := owner.HitlMarks(ctx, []map[string]any{{"kind": "read", "what": "reply", "id": "x", "at": 1}}); err == nil {
		stop()
		t.Fatal("a read of a reply was taken")
	}

	// The owner's own note, made and then edited: a look at it.
	note := map[string]any{"kind": "note", "id": "note-own", "name": "Own", "customName": nil, "content": "one", "locked": false,
		"position": map[string]float64{"x": 0, "y": 0}, "size": map[string]float64{"width": 200, "height": 120}}
	if _, err := owner.Link.Invoke(ctx, "node:add", note); err != nil {
		stop()
		t.Fatalf("note: %v", err)
	}

	b := readBook(ctx, owner)
	for _, want := range [][2]string{{"hitl.read", "note-e2e"}, {"hitl.read", "agent-e2e"}, {"hitl.snoozed", "agent-later"}} {
		if !has(b, want[0], want[1]) {
			stop()
			t.Fatalf("the book lacks %v: %+v", want, b)
		}
	}
	if has(b, "hitl.snoozed", "item-spent") {
		stop()
		t.Fatalf("a spent snooze is still in the book: %+v", b)
	}
	if !has(b, "hitl.read", "note-own") {
		stop()
		t.Fatalf("the owner's own note is not a look: %+v", b)
	}
	if b.Cutoff != cutoff {
		stop()
		t.Fatalf("the book's starting point %v is not the cutoff %v", b.Cutoff, cutoff)
	}

	// A phone's door: the same book, and a mark written there joins it.
	raw, err := os.ReadFile(filepath.Join(base, "home", ".cookrew", "pairing-token"))
	if err != nil {
		stop()
		t.Fatal(err)
	}
	token := string(bytes.TrimSpace(raw))
	c := api.NewConsole(func() string { return token })
	c.Enter(api.Scope{Base: "http://127.0.0.1:" + itoa(port)})
	phone := &source.Remote{API: c}
	for {
		probe, done := context.WithTimeout(ctx, 2*time.Second)
		_, err := c.Bytes(probe, "/api/workspace")
		done()
		var refused *api.HTTPError
		if err == nil || errors.As(err, &refused) {
			break
		}
		if ctx.Err() != nil {
			stop()
			t.Fatalf("phone server never answered: %v", err)
		}
		time.Sleep(200 * time.Millisecond)
	}
	if err := phone.HitlMarks(ctx, []map[string]any{{"kind": "read", "what": "item", "id": "note-phone", "at": cutoff + 900}}); err != nil {
		stop()
		t.Fatalf("phone marks: %v", err)
	}
	pr, err := phone.ReadHitlBook(ctx)
	if err != nil || !strings.Contains(string(pr), `"note-phone"`) || !strings.Contains(string(pr), `"note-e2e"`) {
		stop()
		t.Fatalf("phone book %s %v", pr, err)
	}
	// Without the pairing, nothing is written.
	stranger := api.NewConsole(func() string { return "" })
	stranger.Enter(api.Scope{Base: "http://127.0.0.1:" + itoa(port)})
	if err := (&source.Remote{API: stranger}).HitlMarks(ctx, []map[string]any{{"kind": "read", "what": "item", "id": "note-x", "at": cutoff + 1}}); err == nil {
		stop()
		t.Fatal("an unpaired write was taken")
	}
	stop()

	// A restart: the starting point and every mark are still the machine's.
	owner2, stop2, logs2 := launch(t)
	defer stop2()
	defer func() {
		if t.Failed() {
			t.Logf("cookrewd log after restart:\n%s", logs2.String())
		}
	}()
	if _, err := owner2.Workspace(ctx); err != nil {
		t.Fatal(err)
	}
	again, err := owner2.HitlCutoff(ctx)
	if err != nil || again != cutoff {
		t.Fatalf("the starting point moved across a restart: %v → %v (%v)", cutoff, again, err)
	}
	b2 := readBook(ctx, owner2)
	for _, id := range []string{"note-e2e", "agent-e2e", "note-phone", "note-own"} {
		if !has(b2, "hitl.read", id) {
			t.Fatalf("%s was lost in the restart: %+v", id, b2)
		}
	}
	if !has(b2, "hitl.snoozed", "agent-later") {
		t.Fatalf("the running snooze was lost in the restart: %+v", b2)
	}
}
