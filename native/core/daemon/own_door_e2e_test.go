//go:build !js && !windows

package daemon

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"reflect"
	"strings"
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

// viaChannel asks the daemon's channel directly and reads the answer as T: what Owner's own
// method for the operation did, before the operation was served through the door.
func viaChannel[T any](t *testing.T, ctx context.Context, owner *source.Owner, channel string, args ...any) (T, error) {
	t.Helper()
	var out T
	v, err := owner.Link.Invoke(ctx, channel, args...)
	if err != nil {
		return out, err
	}
	raw, err := json.Marshal(v)
	if err != nil {
		t.Fatal(err)
	}
	return out, json.Unmarshal(raw, &out)
}

// errWords is an error's words without the status a route's refusal carries after them.
func errWords(err error) string {
	if err == nil {
		return ""
	}
	var he *api.HTTPError
	if errors.As(err, &he) {
		return he.Message()
	}
	return err.Error()
}

// TestRealCookrewdSharedOperations: every operation served through one implementation
// (source.Shared) says, on a real daemon, what its channel says. The channel is still
// answered by the daemon, so each is asked both ways and the two answers compared: a route
// that drifts from its channel fails here before the window's own machine reads differently.
//
//	npm run daemon:build && COOKREW_NATIVE_E2E=1 go test ./core/daemon -run SharedOperations -v
func TestRealCookrewdSharedOperations(t *testing.T) {
	owner, ctx, base := ownDoorDaemon(t, 18689)
	same := func(what string, a, b any, errA, errB error) {
		t.Helper()
		if (errA == nil) != (errB == nil) || errWords(errA) != errWords(errB) {
			t.Errorf("%s: the channel said %v, the door %v", what, errA, errB)
			return
		}
		ja, _ := json.Marshal(a)
		jb, _ := json.Marshal(b)
		if !sameJSON(ja, jb) {
			t.Errorf("%s differs:\n channel %s\n door    %s", what, ja, jb)
		}
		said := string(jb)
		if len(said) > 160 {
			said = said[:160] + "…"
		}
		t.Logf("%s: %s %s", what, said, errWords(errB))
	}
	raw := func(channel string, args ...any) (json.RawMessage, error) {
		return viaChannel[json.RawMessage](t, ctx, owner, channel, args...)
	}

	// Two shells to work on, made by the channel (not served through the door yet).
	dir := filepath.Join(base, "sample")
	if err := os.Mkdir(dir, 0o700); err != nil {
		t.Fatal(err)
	}
	card := func(name string) string {
		t.Helper()
		made, err := viaChannel[struct{ ID string }](t, ctx, owner, "terminal:create", map[string]string{"name": name, "preset": "Shell", "command": ""})
		if err != nil || made.ID == "" {
			t.Fatalf("a shell named %s: %+v %v", name, made, err)
		}
		return made.ID
	}
	a, b := card("Door one"), card("Door two")

	// Roster.
	{
		want, errA := viaChannel[[]source.RosterAgent](t, ctx, owner, "agents:list")
		got, errB := owner.Roster(ctx)
		same("the roster", want, got, errA, errB)
		if len(got) < 2 {
			t.Errorf("the roster through the door holds %d agents", len(got))
		}
		wantR, errA := viaChannel[source.AgentRecovery](t, ctx, owner, "agent:recover", "no-such-agent")
		gotR, errB := owner.RecoverAgent(ctx, "no-such-agent")
		same("recovering an agent that is not there", wantR, gotR, errA, errB)
	}
	// Strays.
	{
		want, errA := viaChannel[[]source.StrayPane](t, ctx, owner, "strays:list")
		got, errB := owner.StrayPanes(ctx)
		same("the stray panes", want, got, errA, errB)
		wantE, errA := viaChannel[source.ActionResult](t, ctx, owner, "strays:end", "no-such-session")
		gotE, errB := owner.EndStrayPane(ctx, "no-such-session")
		same("ending a stray that is not there", wantE, gotE, errA, errB)
	}
	// Git and lanes, of a folder that is no repository and of one that is not there.
	for _, at := range []string{dir, filepath.Join(base, "nowhere")} {
		want, errA := viaChannel[*source.GitInfo](t, ctx, owner, "git:info", at)
		got, errB := owner.GitInfo(ctx, at)
		same("git of "+at, want, got, errA, errB)
		wantL, errA := viaChannel[[]source.LaneInfo](t, ctx, owner, "lane:list", at)
		gotL, errB := owner.ListLanes(ctx, at)
		same("the lanes of "+at, wantL, gotL, errA, errB)
	}
	{
		_, errA := raw("lane:open", a, "side")
		errB := owner.OpenLane(ctx, a, "side")
		same("a lane opened where there is no repository", nil, nil, errA, errB)
		_, errA = raw("lane:auto", "no-such-card", true)
		errB = owner.AutoLand(ctx, "no-such-card", true)
		same("auto-land on a card that is not there", nil, nil, errA, errB)
		wantLand, errA := viaChannel[source.LandResult](t, ctx, owner, "lane:land", a, map[string]bool{"close": false})
		gotLand, errB := owner.LandLane(ctx, a, false)
		same("landing a card with no lane", wantLand, gotLand, errA, errB)
		_, errA = raw("lane:close", a, false)
		errB = owner.CloseLane(ctx, a)
		same("closing a lane a card does not have", nil, nil, errA, errB)
	}
	// The dials.
	{
		want, errA := raw("tuning:list")
		got, errB := owner.ListTuning(ctx)
		same("every card's dials", want, got, errA, errB)
		want, errA = raw("terminal:tuning", a)
		got, errB = owner.TerminalTuning(ctx, a)
		same("a card's dials", want, got, errA, errB)
		wantT, errA := viaChannel[source.TuneAnswer](t, ctx, owner, "terminal:tune", a, "model", "no-such-model")
		gotT, errB := owner.TuneTerminal(ctx, a, "model", "no-such-model")
		same("a dial a shell does not have", wantT, gotT, errA, errB)
	}
	// Translation.
	{
		want, errA := raw("sous:host")
		got, errB := owner.TranslateHost(ctx)
		same("the translator's host", want, got, errA, errB)
		long := strings.Repeat("字", 40_001)
		want, errA = raw("sous:translate", long, "English")
		got, errB = owner.Translate(ctx, long, "English")
		same("a text too long to translate", want, got, errA, errB)
	}
	// A cable between the two, through the door; the channel's canvas shows it.
	{
		if err := owner.ConnectNodes(ctx, a, b); err != nil {
			t.Fatalf("connecting through the door: %v", err)
		}
		canvas, err := viaChannel[struct {
			Connections []struct{ A, B string } `json:"connections"`
		}](t, ctx, owner, "workspace:get")
		if err != nil {
			t.Fatal(err)
		}
		found := false
		for _, c := range canvas.Connections {
			if (c.A == a && c.B == b) || (c.A == b && c.B == a) {
				found = true
			}
		}
		if !found {
			t.Errorf("the canvas has no cable between the two: %+v", canvas.Connections)
		}
		_, errA := raw("node:connect", a, "no-such-card")
		errB := owner.ConnectNodes(ctx, a, "no-such-card")
		same("a cable to a card that is not there", nil, nil, errA, errB)
	}
}
