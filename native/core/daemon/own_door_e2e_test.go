//go:build !js && !windows

package daemon

import (
	"bytes"
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"reflect"
	"testing"
	"time"

	"github.com/cookrew/cookrew-app/native/core/api"
	"github.com/cookrew/cookrew-app/native/core/source"
)

// ownDoorDaemon is the repository's cookrewd, isolated, with the desktop's own
// source on its owner link: the channels, and the own door beside them.
func ownDoorDaemon(t *testing.T, port int) (*source.Owner, context.Context, string) {
	t.Helper()
	if os.Getenv("COOKREW_NATIVE_E2E") != "1" {
		t.Skip("set COOKREW_NATIVE_E2E=1")
	}
	repo, _ := filepath.Abs("../../..")
	base, err := os.MkdirTemp("/tmp", "crn-")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { os.RemoveAll(base) })
	opts, err := Isolated(base, repo, port)
	if err != nil {
		t.Skip(err)
	}
	opts.Runtime = CheckoutRuntime(repo)
	var logs bytes.Buffer
	opts.Stdout, opts.Stderr = &logs, &logs
	owner := source.NewOwner()
	opts.OnEvent = owner.Dispatch
	d, err := Launch(opts)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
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
	})
	ctx, cancel := context.WithTimeout(context.Background(), 120*time.Second)
	t.Cleanup(cancel)
	owner.Link = d.Link
	// The window can open before cookrewd has registered its handlers (Owner.Workspace waits).
	if _, err := owner.Workspace(ctx); err != nil {
		t.Fatal(err)
	}
	return owner, ctx, base
}

// sameJSON says whether two answers hold the same value, however their keys are ordered.
func sameJSON(a, b json.RawMessage) bool {
	var x, y any
	if json.Unmarshal(a, &x) != nil || json.Unmarshal(b, &y) != nil {
		return false
	}
	return reflect.DeepEqual(x, y)
}

// TestRealCookrewdOwnDoor: the desktop's own machine answers its window through the door
// every other device uses (main/owner-door.ts), with no token and on no port, and says there
// what its channels say.
//
//	npm run daemon:build && COOKREW_NATIVE_E2E=1 go test ./core/daemon -run OwnDoor -v
func TestRealCookrewdOwnDoor(t *testing.T) {
	owner, ctx, base := ownDoorDaemon(t, 18679)
	own := owner.Own()

	// The door's credential is a pairing's, with nothing presented: the link is the owner.
	var auth struct {
		Scope    string `json:"scope"`
		CanWrite bool   `json:"canWrite"`
	}
	if err := own.API.Get(ctx, "/api/auth/status", &auth); err != nil || auth.Scope != "pairing" || !auth.CanWrite {
		t.Fatalf("the door's standing: %+v (%v)", auth, err)
	}

	// The list of workspaces: the same by the channel and through the door.
	byChannel, err := owner.Workspaces(ctx)
	if err != nil {
		t.Fatal(err)
	}
	byDoor, err := own.Workspaces(ctx)
	if err != nil {
		t.Fatalf("the list through the door: %v", err)
	}
	if !sameJSON(byChannel, byDoor) {
		t.Fatalf("the list differs:\n channel %s\n door    %s", byChannel, byDoor)
	}

	// A write through the door is the machine's own: the channel reads it back.
	dir := filepath.Join(base, "sample")
	if err := os.Mkdir(dir, 0o700); err != nil {
		t.Fatal(err)
	}
	var check struct {
		OK bool `json:"ok"`
	}
	if err := own.API.Do(ctx, "POST", "/api/workspaces/check", map[string]string{"name": "Door sample", "dir": dir}, &check); err != nil {
		t.Fatalf("a check through the door: %v", err)
	}
	var list struct {
		Workspaces []struct{ ID, Name string } `json:"workspaces"`
		ActiveID   string                      `json:"activeId"`
	}
	if err := json.Unmarshal(byChannel, &list); err != nil || len(list.Workspaces) == 0 {
		t.Fatalf("the list: %s (%v)", byChannel, err)
	}
	first := list.Workspaces[0]
	if err := own.API.Do(ctx, "POST", "/api/workspaces/rename", map[string]string{"id": first.ID, "name": "Renamed at the door"}, nil); err != nil {
		t.Fatalf("a rename through the door: %v", err)
	}
	after, err := owner.Workspaces(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal(after, &list); err != nil || len(list.Workspaces) == 0 || list.Workspaces[0].Name != "Renamed at the door" {
		t.Fatalf("the channel does not read the door's rename: %s", after)
	}

	// A stream stays open through it: the fleet feed opens on a snapshot.
	streamCtx, stop := context.WithTimeout(ctx, 30*time.Second)
	defer stop()
	got := make(chan json.RawMessage, 1)
	go own.API.Events(streamCtx, api.StreamOptions{Path: "/api/fleet/stream", KeepInitialSnapshot: true, OnEvent: func(e api.Event) {
		select {
		case got <- append(json.RawMessage(nil), e.Data...):
		default:
		}
	}})
	select {
	case first := <-got:
		var ev struct {
			Type string `json:"type"`
		}
		if json.Unmarshal(first, &ev) != nil || ev.Type != "snapshot" {
			t.Fatalf("the fleet feed's first event: %s", first)
		}
	case <-streamCtx.Done():
		t.Fatal("the fleet feed said nothing through the door")
	}
	stop()

	// Nothing but the machine's /api is at the door.
	if _, err := own.API.Bytes(ctx, "/index.html"); err == nil {
		t.Fatal("the door answered a page")
	}
}
