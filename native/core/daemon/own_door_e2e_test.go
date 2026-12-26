//go:build !js && !windows

package daemon

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"reflect"
	"sort"
	"strings"
	"testing"
	"time"

	"github.com/cookrew/cookrew-app/native/core/api"
	"github.com/cookrew/cookrew-app/native/core/source"
)

// ownDoorDaemon is the repository's cookrewd, isolated, with the desktop's own
// source on its owner link: the machine's own window, as the app holds it.
func ownDoorDaemon(t *testing.T, port int) (*source.Owner, context.Context, string) {
	t.Helper()
	return ownDoorDaemonWith(t, port, nil)
}

// ownDoorDaemonWith is ownDoorDaemon with its options looked at before the launch: base is the
// daemon's own folder (its HOME is base/home).
func ownDoorDaemonWith(t *testing.T, port int, before func(base string, opts *Options)) (*source.Owner, context.Context, string) {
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
	if before != nil {
		before(base, &opts)
	}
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

// differingKeys names the keys two objects differ in, each with its two values cut short;
// nil where either is no object.
func differingKeys(a, b json.RawMessage) []string {
	var x, y map[string]json.RawMessage
	if json.Unmarshal(a, &x) != nil || json.Unmarshal(b, &y) != nil || x == nil || y == nil {
		return nil
	}
	short := func(v json.RawMessage) string {
		if len(v) > 120 {
			return string(v[:120]) + "…"
		}
		return string(v)
	}
	seen := map[string]bool{}
	var out []string
	for _, m := range []map[string]json.RawMessage{x, y} {
		for key := range m {
			if seen[key] {
				continue
			}
			seen[key] = true
			if !sameJSON(x[key], y[key]) {
				out = append(out, fmt.Sprintf("%s: %s | %s", key, short(x[key]), short(y[key])))
			}
		}
	}
	sort.Strings(out)
	return out
}

// TestRealCookrewdOwnDoor: the desktop's own machine answers its window through the door
// every other device uses (main/owner-door.ts), with no token and on no port.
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

	// The list of workspaces: the window's is the door's, and a paired device reads the same.
	byWindow, err := owner.Workspaces(ctx)
	if err != nil {
		t.Fatal(err)
	}
	byDoor, err := own.Workspaces(ctx)
	if err != nil {
		t.Fatalf("the list through the door: %v", err)
	}
	byDevice, err := pairedDevice(t, base, 18679).Workspaces(ctx)
	if err != nil {
		t.Fatalf("the list by a paired device: %v", err)
	}
	if !sameJSON(byWindow, byDoor) || !sameJSON(byWindow, byDevice) {
		t.Fatalf("the list differs:\n window %s\n door   %s\n device %s", byWindow, byDoor, byDevice)
	}

	// A write through the door is the machine's own: the window reads it back.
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
	if err := json.Unmarshal(byWindow, &list); err != nil || len(list.Workspaces) == 0 {
		t.Fatalf("the list: %s (%v)", byWindow, err)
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
		t.Fatalf("the window does not read the door's rename: %s", after)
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

// pairedDevice is a device paired with the machine, on the machine's own listener with the
// pairing's token: what its page is in a browser, and the code a phone and the console run
// (source.Remote over api.Client). Nothing of it is sealed: a plain line.
func pairedDevice(t *testing.T, base string, port int) *source.Remote {
	t.Helper()
	token, err := os.ReadFile(filepath.Join(base, "home", ".cookrew", "pairing-token"))
	if err != nil {
		t.Fatal(err)
	}
	said := strings.TrimSpace(string(token))
	client := api.NewConsole(func() string { return said })
	client.Enter(api.Scope{Base: fmt.Sprintf("http://127.0.0.1:%d", port)})
	return &source.Remote{API: client}
}

// readAs reads a raw answer as T.
func readAs[T any](t *testing.T, raw json.RawMessage, err error) T {
	t.Helper()
	var out T
	if err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal(raw, &out); err != nil {
		t.Fatalf("%v in %s", err, raw)
	}
	return out
}

// errWords is an error as a person reads it: a refusal is the machine's words alone, at its
// own window and on every other device.
func errWords(err error) string {
	if err == nil {
		return ""
	}
	return err.Error()
}

// TestRealCookrewdWindowAndDevice: the same machine is the same from its own window and from
// a paired device, on a real daemon. Every operation the two share is asked both ways: by the
// window (the app's own source: its own door) and by a device on the machine's listener, and
// the answers and the refusals' words are compared. What the window alone may do is asked
// both ways too, and the device's refusal is named: each difference is written here.
// See postmortem/2026-12-25-the-same-machine-is-a-different-app-from-each-device.md.
//
//	npm run daemon:build && COOKREW_NATIVE_E2E=1 go test ./core/daemon -run WindowAndDevice -v
func TestRealCookrewdWindowAndDevice(t *testing.T) {
	const port = 18689
	owner, ctx, base := ownDoorDaemon(t, port)
	device := pairedDevice(t, base, port)
	same := func(what string, a, b any, errA, errB error) {
		t.Helper()
		if (errA == nil) != (errB == nil) || errWords(errA) != errWords(errB) {
			t.Errorf("%s: a device was told %v, the window %v", what, errA, errB)
			return
		}
		ja, _ := json.Marshal(a)
		jb, _ := json.Marshal(b)
		if !sameJSON(ja, jb) {
			if keys := differingKeys(ja, jb); keys != nil {
				t.Errorf("%s differs (a device | the window) in:\n  %s", what, strings.Join(keys, "\n  "))
			} else {
				t.Errorf("%s differs:\n device %s\n window %s", what, ja, jb)
			}
		}
		said := string(jb)
		if len(said) > 160 {
			said = said[:160] + "…"
		}
		t.Logf("%s: %s %s", what, said, errWords(errB))
	}
	type listed struct {
		Workspaces []struct {
			ID, Name, Dir, Brief, Icon string
			Dirs                       []string
		} `json:"workspaces"`
		ActiveID string `json:"activeId"`
	}
	// The workspaces, and the canvas of the one in front, as a device reads them.
	list := func() listed {
		t.Helper()
		raw, err := device.Workspaces(ctx)
		return readAs[listed](t, raw, err)
	}
	type canvasRead struct {
		Nodes       []struct{ ID, Kind, Name, Content string } `json:"nodes"`
		Connections []struct{ A, B string }                    `json:"connections"`
	}
	canvas := func() canvasRead {
		t.Helper()
		raw, err := device.Workspace(ctx)
		return readAs[canvasRead](t, raw, err)
	}

	// Two shells to work on, made at the window.
	dir := filepath.Join(base, "sample")
	if err := os.Mkdir(dir, 0o700); err != nil {
		t.Fatal(err)
	}
	card := func(name string) string {
		t.Helper()
		raw, err := owner.CreateTerminal(ctx, map[string]any{"name": name, "preset": "Shell", "command": ""})
		made := readAs[struct{ ID string }](t, raw, err)
		if made.ID == "" {
			t.Fatalf("a shell named %s: %s", name, raw)
		}
		return made.ID
	}
	a, b := card("Door one"), card("Door two")

	// Roster.
	{
		want, errA := device.Roster(ctx)
		got, errB := owner.Roster(ctx)
		same("the roster", want, got, errA, errB)
		if len(got) < 2 {
			t.Errorf("the window's roster holds %d agents", len(got))
		}
		wantR, errA := device.RecoverAgent(ctx, "no-such-agent")
		gotR, errB := owner.RecoverAgent(ctx, "no-such-agent")
		same("recovering an agent that is not there", wantR, gotR, errA, errB)
	}
	// Strays.
	{
		want, errA := device.StrayPanes(ctx)
		got, errB := owner.StrayPanes(ctx)
		same("the stray panes", want, got, errA, errB)
		wantE, errA := device.EndStrayPane(ctx, "no-such-session")
		gotE, errB := owner.EndStrayPane(ctx, "no-such-session")
		same("ending a stray that is not there", wantE, gotE, errA, errB)
	}
	// Git and lanes, of a folder that is no repository and of one that is not there.
	for _, at := range []string{dir, filepath.Join(base, "nowhere")} {
		want, errA := device.GitInfo(ctx, at)
		got, errB := owner.GitInfo(ctx, at)
		same("git of "+at, want, got, errA, errB)
		wantL, errA := device.ListLanes(ctx, at)
		gotL, errB := owner.ListLanes(ctx, at)
		same("the lanes of "+at, wantL, gotL, errA, errB)
	}
	{
		errA := device.OpenLane(ctx, a, "side")
		errB := owner.OpenLane(ctx, a, "side")
		same("a lane opened where there is no repository", nil, nil, errA, errB)
		errA = device.AutoLand(ctx, "no-such-card", true)
		errB = owner.AutoLand(ctx, "no-such-card", true)
		same("auto-land on a card that is not there", nil, nil, errA, errB)
		wantLand, errA := device.LandLane(ctx, a, false)
		gotLand, errB := owner.LandLane(ctx, a, false)
		same("landing a card with no lane", wantLand, gotLand, errA, errB)
		errA = device.CloseLane(ctx, a)
		errB = owner.CloseLane(ctx, a)
		same("closing a lane a card does not have", nil, nil, errA, errB)
	}
	// A Stop where no turn runs: a shell at rest, and a card that is not there.
	for _, id := range []string{a, "no-such-card"} {
		want, errA := device.StopTurn(ctx, id)
		got, errB := owner.StopTurn(ctx, id)
		same("a Stop on "+id, want, got, errA, errB)
		if got != source.NotRunning {
			t.Errorf("a Stop on %s at the window said %q, want %q", id, got, source.NotRunning)
		}
	}
	// The dials.
	{
		want, errA := device.ListTuning(ctx)
		got, errB := owner.ListTuning(ctx)
		same("every card's dials", want, got, errA, errB)
		want, errA = device.TerminalTuning(ctx, a)
		got, errB = owner.TerminalTuning(ctx, a)
		same("a card's dials", want, got, errA, errB)
		wantT, errA := device.TuneTerminal(ctx, a, "model", "no-such-model")
		gotT, errB := owner.TuneTerminal(ctx, a, "model", "no-such-model")
		same("a dial a shell does not have", wantT, gotT, errA, errB)
	}
	// Translation.
	{
		want, errA := device.TranslateHost(ctx)
		got, errB := owner.TranslateHost(ctx)
		same("the translator's host", want, got, errA, errB)
		long := strings.Repeat("字", 40_001)
		want, errA = device.Translate(ctx, long, "English")
		got, errB = owner.Translate(ctx, long, "English")
		same("a text too long to translate", want, got, errA, errB)
	}
	// A cable between the two, drawn at the window; a device's canvas shows it.
	{
		if err := owner.ConnectNodes(ctx, a, b); err != nil {
			t.Fatalf("connecting at the window: %v", err)
		}
		found := false
		drawn := canvas()
		for _, c := range drawn.Connections {
			if (c.A == a && c.B == b) || (c.A == b && c.B == a) {
				found = true
			}
		}
		if !found {
			t.Errorf("a device's canvas has no cable between the two: %+v", drawn.Connections)
		}
		errA := device.ConnectNodes(ctx, a, "no-such-card")
		errB := owner.ConnectNodes(ctx, a, "no-such-card")
		same("a cable to a card that is not there", nil, nil, errA, errB)
	}
	// A card's route, its launch check and its folder's trust.
	{
		want, errA := device.TerminalRoute(ctx, a)
		got, errB := owner.TerminalRoute(ctx, a)
		same("a card's route", want, got, errA, errB)
		want, errA = device.TerminalRouteSet(ctx, "no-such-card", "direct")
		got, errB = owner.TerminalRouteSet(ctx, "no-such-card", "direct")
		same("a route set on a card that is not there", want, got, errA, errB)
		want, errA = device.LaunchCheck(ctx, a)
		got, errB = owner.LaunchCheck(ctx, a)
		same("a card's launch check", want, got, errA, errB)
		// The first yes trusts the folder; from then on both say it already is.
		if _, err := device.TrustFolder(ctx, a); err != nil {
			t.Errorf("trusting a shell's folder from a device: %v", err)
		}
		want, errA = device.TrustFolder(ctx, a)
		got, errB = owner.TrustFolder(ctx, a)
		same("trusting a folder already trusted", want, got, errA, errB)
	}
	// A rename by hand: a clash is the same sentence, a free name is taken and the canvas wears it.
	{
		want, errA := device.RenameNode(ctx, a, "Door two")
		got, errB := owner.RenameNode(ctx, a, "Door two")
		if errA != nil || errB != nil || want.OK || got.OK || want.Error == "" || want.Error != got.Error {
			t.Errorf("a name another card has: a device was told %+v %v, the window %+v %v", want, errA, got, errB)
		}
		if out, err := owner.RenameNode(ctx, a, "Door first"); err != nil || !out.OK {
			t.Errorf("a free name at the window: %+v %v", out, err)
		}
		roster, _ := device.Roster(ctx)
		named := false
		for _, agent := range roster {
			named = named || (agent.ID == a && agent.Name == "Door first")
		}
		if !named {
			t.Errorf("a device's roster does not wear the window's rename: %+v", roster)
		}
	}
	// Saved roles: one saved at the window is in a device's list, shown, and deleted.
	{
		// A plain shell has no role to save: refused in the same words either way.
		errA := device.SaveRole(ctx, source.RoleSave{NodeID: a, Name: "Door keeper", RolePrompt: "Keep the door."})
		errB := owner.SaveRole(ctx, source.RoleSave{NodeID: a, Name: "Door keeper", RolePrompt: "Keep the door."})
		same("a role saved from a plain shell", nil, nil, errA, errB)
		if errB == nil {
			t.Error("a plain shell was saved as a role")
		}
		saved, err := owner.RoleSaveDraft(ctx, source.RoleDraft{Name: "Door keeper", Summary: "Keeps the door.", Prompt: "Keep the door.", Skills: []source.RoleSkill{}})
		if err != nil || !saved.OK || saved.Role == nil {
			t.Fatalf("a role's draft saved at the window: %+v %v", saved, err)
		}
		want, errA := device.Roles(ctx)
		got, errB := owner.Roles(ctx)
		same("the saved roles", want, got, errA, errB)
		if len(got) == 0 {
			t.Error("the role saved at the window is not in the list")
		}
		wantShow, errA := device.RoleShow(ctx, "Door keeper")
		gotShow, errB := owner.RoleShow(ctx, "Door keeper")
		same("a saved role shown", wantShow, gotShow, errA, errB)
		_, errA = device.RoleShow(ctx, "No such role")
		_, errB = owner.RoleShow(ctx, "No such role")
		same("a role that is not saved", nil, nil, errA, errB)
		_, errA = device.RoleGive(ctx, "No such role", a)
		_, errB = owner.RoleGive(ctx, "No such role", a)
		same("giving a role that is not saved", nil, nil, errA, errB)
		errA = device.RoleTakeBack(ctx, a)
		errB = owner.RoleTakeBack(ctx, a)
		same("taking back a role a card was not given", nil, nil, errA, errB)
		if err := owner.RoleDelete(ctx, "Door keeper"); err != nil {
			t.Errorf("a role deleted at the window: %v", err)
		}
		if left, _ := device.Roles(ctx); len(left) != len(got)-1 {
			t.Errorf("a device still lists the deleted role: %+v", left)
		}
	}
	// A workspace's folders and brief, and a workspace removed.
	{
		home := list().ActiveID
		second := filepath.Join(base, "second")
		if err := os.Mkdir(second, 0o700); err != nil {
			t.Fatal(err)
		}
		if err := owner.AddWorkspaceDir(ctx, home, second); err != nil {
			t.Errorf("a folder added at the window: %v", err)
		}
		if err := owner.SetWorkspaceBrief(ctx, home, "Mind the door."); err != nil {
			t.Errorf("a brief set at the window: %v", err)
		}
		found := false
		for _, ws := range list().Workspaces {
			if ws.ID != home {
				continue
			}
			for _, d := range ws.Dirs {
				found = found || d == second
			}
			if ws.Brief != "Mind the door." {
				t.Errorf("a device reads the brief %q", ws.Brief)
			}
		}
		if !found {
			t.Errorf("a device does not list the folder the window added: %+v", list().Workspaces)
		}
		if err := owner.SetPrimaryDir(ctx, home, second); err != nil {
			t.Errorf("a first folder set at the window: %v", err)
		}
		for _, ws := range list().Workspaces {
			if ws.ID == home && ws.Dir != second {
				t.Errorf("a device reads the first folder %q", ws.Dir)
			}
		}
		errA := device.AddWorkspaceDir(ctx, home, filepath.Join(base, "not-there"))
		errB := owner.AddWorkspaceDir(ctx, home, filepath.Join(base, "not-there"))
		same("a folder that is not there", nil, nil, errA, errB)
		errA = device.RemoveWorkspaceDir(ctx, "no-such-workspace", second)
		errB = owner.RemoveWorkspaceDir(ctx, "no-such-workspace", second)
		same("a folder taken off a workspace that is not there", nil, nil, errA, errB)
		errA = device.SetTerminalCwd(ctx, a, filepath.Join(base, "not-there"))
		errB = owner.SetTerminalCwd(ctx, a, filepath.Join(base, "not-there"))
		same("a card moved to a folder that is not there", nil, nil, errA, errB)
		errA = device.SetTerminalDir(ctx, a, filepath.Join(base, "not-there"))
		errB = owner.SetTerminalDir(ctx, a, filepath.Join(base, "not-there"))
		same("a card's directory set to a folder that is not there", nil, nil, errA, errB)

		// Another workspace, made by a device and removed at the window.
		third := filepath.Join(base, "third")
		if err := os.Mkdir(third, 0o700); err != nil {
			t.Fatal(err)
		}
		if _, err := device.CreateWorkspace(ctx, "Door spare", third, ""); err != nil {
			t.Fatal(err)
		}
		spare := ""
		for _, ws := range list().Workspaces {
			if ws.Name == "Door spare" {
				spare = ws.ID
			}
		}
		if spare == "" {
			t.Fatalf("no spare workspace: %+v", list().Workspaces)
		}
		wantPlan, errA := device.WorkspaceRemovePlan(ctx, spare)
		gotPlan, errB := owner.WorkspaceRemovePlan(ctx, spare)
		same("what removing a workspace would do", wantPlan, gotPlan, errA, errB)
		if _, err := owner.RemoveWorkspace(ctx, spare, false); err != nil {
			t.Errorf("a workspace removed at the window: %v", err)
		}
		for _, ws := range list().Workspaces {
			if ws.ID == spare {
				t.Error("a device still lists the workspace the window removed")
			}
		}
		// A device sits in the workspace it made (its seat). That one is gone: what it asks of
		// its place is refused in one sentence until it chooses another, as its app then does.
		if _, err := device.LooseTake(ctx, a, "hello", ""); errWords(err) != "That workspace has been removed. Choose another one." {
			t.Errorf("a device whose workspace was removed was told %q", errWords(err))
		}
		if _, err := device.SwitchWorkspace(ctx, home); err != nil {
			t.Fatalf("a device choosing another workspace: %v", err)
		}
		_, errA = device.RemoveWorkspace(ctx, "no-such-workspace", false)
		_, errB = owner.RemoveWorkspace(ctx, "no-such-workspace", false)
		same("removing a workspace that is not there", nil, nil, errA, errB)
	}
	// The HITL book and its marks.
	{
		want, errA := device.ReadHitlBook(ctx)
		got, errB := owner.ReadHitlBook(ctx)
		same("the HITL book", want, got, errA, errB)
		wantAt, errA := device.HitlCutoff(ctx)
		gotAt, errB := owner.HitlCutoff(ctx)
		same("the book's cutoff", wantAt, gotAt, errA, errB)
		errA = device.HitlMarks(ctx, []map[string]any{{"not": "a mark"}})
		errB = owner.HitlMarks(ctx, []map[string]any{{"not": "a mark"}})
		if errA == nil || errB == nil || errA.Error() != errB.Error() {
			t.Errorf("marks that are none: a device was told %v, the window %v", errA, errB)
		}
		errA = device.HitlMarks(ctx, []map[string]any{})
		errB = owner.HitlMarks(ctx, []map[string]any{})
		same("no marks at all", nil, nil, errA, errB)
		if err := owner.TurnSeen(ctx, a); err != nil {
			t.Errorf("a turn seen at the window: %v", err)
		}
	}
	// Cards handed to the person.
	{
		want, errA := device.Handoffs(ctx)
		got, errB := owner.Handoffs(ctx)
		same("the cards handed over", want, got, errA, errB)
		if err := owner.HandBack(ctx, "no-such-card", "done"); err != nil {
			t.Errorf("handing back a card that was not handed over: %v", err)
		}
	}
	// Loose words: said at the window, a device's pile holds them; taken, it is empty.
	{
		home := list()
		word, err := owner.LooseAdd(ctx, home.ActiveID, "mind the door", "")
		if err != nil || word.Text != "mind the door" {
			t.Fatalf("a loose word at the window: %+v %v", word, err)
		}
		want, errA := device.LooseList(ctx, home.ActiveID)
		got, errB := owner.LooseList(ctx, home.ActiveID)
		same("the loose words", want, got, errA, errB)
		if len(got.Loose) != 1 {
			t.Errorf("the window's pile holds %d words", len(got.Loose))
		}
		// A long word is cut at the words' own limit (20 000 characters) by either, never at a road's.
		for who, m := range map[string]source.LooseBook{"the window": owner, "a device": device} {
			long, err := m.LooseAdd(ctx, home.ActiveID, strings.Repeat("长", 30_000), "")
			if err != nil || len([]rune(long.Text)) != 20_000 {
				t.Errorf("a long loose word from %s: %d characters, %v", who, len([]rune(long.Text)), err)
			}
			if err := m.LooseDrop(ctx, home.ActiveID, long.ID); err != nil {
				t.Errorf("a loose word dropped by %s: %v", who, err)
			}
		}
		// A prompt longer than the old road's 64 KB goes in whole.
		big := strings.Repeat("door ", 40_000)
		take, err := owner.LooseTake(ctx, a, big, "")
		if err != nil || len(take.Texts) != 2 || take.Texts[0] != "mind the door" || len(take.Texts[1]) != len(strings.TrimSpace(big)) {
			t.Errorf("a take at the window: %d texts, %v", len(take.Texts), err)
		}
		if left, _ := device.LooseList(ctx, home.ActiveID); len(left.Loose) != 0 {
			t.Errorf("a device's pile still holds %d words after the take", len(left.Loose))
		}
		_, errA = device.LooseTake(ctx, "no-such-card", "hello", "")
		_, errB = owner.LooseTake(ctx, "no-such-card", "hello", "")
		same("a take for an agent that is not there", nil, nil, errA, errB)
	}
	// Files to other machines, the skin, a served team's door, an artifact's desk.
	{
		want, errA := device.FileMachines(ctx)
		got, errB := owner.FileMachines(ctx)
		same("the machines a file can go to", want, got, errA, errB)

		if held, err := owner.PickSkin(ctx, "phosphor"); err != nil || held != "phosphor" {
			t.Errorf("a skin picked at the window: %q %v", held, err)
		}
		if skin, _ := device.Skin(ctx); skin != "phosphor" {
			t.Errorf("a device reads the skin %q", skin)
		}
		// Not a skin: refused, held "" and no error, by either.
		for who, m := range map[string]source.SkinPicker{"the window": owner, "a device": device} {
			if held, err := m.PickSkin(ctx, "no-such-skin"); held != "" || err != nil {
				t.Errorf("a skin that is none, picked by %s: %q %v", who, held, err)
			}
		}
		if skin, _ := device.Skin(ctx); skin != "phosphor" {
			t.Errorf("after a refusal the machine wears %q", skin)
		}

		wantServe, errA := device.ServeInspect(ctx, "not a link")
		gotServe, errB := owner.ServeInspect(ctx, "not a link")
		same("a served team's link that is none", wantServe, gotServe, errA, errB)

		// A card that shows no artifact: nothing to read by either.
		wantDesk, errA := device.DeskDetail(ctx, a)
		gotDesk, errB := owner.DeskDetail(ctx, a)
		same("the desk of a card with no artifact", wantDesk, gotDesk, errA, errB)
		if errB == nil && string(gotDesk) != "null" {
			t.Errorf("the desk of a card with no artifact: %s", gotDesk)
		}
		_, errA = device.DeskReply(ctx, "a_nosuch00.t0000", "hello")
		_, errB = owner.DeskReply(ctx, "a_nosuch00.t0000", "hello")
		same("a reply in a thread that is not there", nil, nil, errA, errB)
		if errB == nil {
			t.Error("a reply in a thread that is not there was taken")
		}
	}
	// A card made, a note added and a note's words written at the window; a device's canvas has them.
	{
		made, err := owner.CreateTerminal(ctx, map[string]any{"name": "Door three", "preset": "Shell", "command": ""})
		var card struct{ ID, Name string }
		if err != nil || json.Unmarshal(made, &card) != nil || card.ID == "" {
			t.Fatalf("a shell made at the window: %s %v", made, err)
		}
		_, errA := device.CreateTerminal(ctx, map[string]any{"name": "Door four", "preset": "No such preset"})
		_, errB := owner.CreateTerminal(ctx, map[string]any{"name": "Door four", "preset": "No such preset"})
		same("a card of a preset that is not there", nil, nil, errA, errB)

		note := map[string]any{"kind": "note", "id": "door-note-1", "name": "Door note", "customName": nil, "content": "", "locked": false,
			"position": map[string]any{"x": 40, "y": 40}, "size": map[string]any{"width": 320, "height": 240}}
		if _, err := owner.AddNode(ctx, note); err != nil {
			t.Fatalf("a note added at the window: %v", err)
		}
		// Two megabytes of words: a note's own size, whatever the road.
		words := strings.Repeat("the door is open. ", 120_000)
		if err := owner.UpdateNode(ctx, "door-note-1", map[string]any{"content": words}); err != nil {
			t.Fatalf("a long note written at the window: %v", err)
		}
		seen := map[string]bool{}
		for _, n := range canvas().Nodes {
			seen[n.ID] = true
			if n.ID == "door-note-1" && n.Content != words {
				t.Errorf("a device reads %d bytes of the note, the window wrote %d", len(n.Content), len(words))
			}
		}
		if !seen[card.ID] || !seen["door-note-1"] {
			t.Errorf("a device's canvas lacks what the window made: shell %v, note %v", seen[card.ID], seen["door-note-1"])
		}
		errA = device.UpdateNode(ctx, "no-such-card", map[string]any{"name": "x"})
		errB = owner.UpdateNode(ctx, "no-such-card", map[string]any{"name": "x"})
		same("a card that is not there, written", nil, nil, errA, errB)
	}
	// The watch's pairing: the same standing either way but for the road itself (the window's
	// own door is one a password may ride; a plain line is not), a code minted at the window,
	// an invite asked at the machine itself, and a watch forgotten.
	{
		type standing struct {
			Paired   bool            `json:"paired"`
			DeviceID *string         `json:"deviceId"`
			Pending  json.RawMessage `json:"pending"`
			Account  string          `json:"account"`
			Sealed   bool            `json:"sealed"`
			Claims   json.RawMessage `json:"claims"`
		}
		wantRaw, errA := device.WatchState(ctx)
		gotRaw, errB := owner.WatchState(ctx)
		var want, got standing
		if errA == nil && errB == nil {
			want, got = readAs[standing](t, wantRaw, nil), readAs[standing](t, gotRaw, nil)
		}
		if !got.Sealed {
			t.Error("the window's own door is not a road a password may ride: the watch's code would be refused there")
		}
		t.Logf("a road a watch's code may ride: the window's %v, a device's plain line %v", got.Sealed, want.Sealed)
		want.Sealed = got.Sealed
		same("the watch's standing", want, got, errA, errB)
		code, err := owner.WatchCode(ctx)
		var minted struct {
			Code string `json:"code"`
		}
		if err != nil || json.Unmarshal(code, &minted) != nil || len(minted.Code) != 6 {
			t.Errorf("a watch's code at the window: %s %v", code, err)
		}
		wantInvite, errA := device.WatchInvite(ctx, "")
		gotInvite, errB := owner.WatchInvite(ctx, "")
		same("a watch's invite with no account", wantInvite, gotInvite, errA, errB)
		if _, err := owner.WatchForget(ctx); err != nil {
			t.Errorf("a watch forgotten at the window: %v", err)
		}
	}
	// The wall: a workspace's name and mark set at the window, read back by a device.
	{
		home := list().ActiveID
		if home == "" {
			t.Fatalf("the list: %+v", list())
		}
		if err := owner.RenameWorkspace(ctx, home, "Door hall"); err != nil {
			t.Errorf("a workspace renamed at the window: %v", err)
		}
		if err := owner.SetWorkspaceIcon(ctx, home, "🚪"); err != nil {
			t.Errorf("a workspace's mark set at the window: %v", err)
		}
		for _, ws := range list().Workspaces {
			if ws.ID == home && (ws.Name != "Door hall" || ws.Icon != "🚪") {
				t.Errorf("a device reads the workspace as %q %q", ws.Name, ws.Icon)
			}
		}
		errA := device.RenameWorkspace(ctx, "no-such-workspace", "x")
		errB := owner.RenameWorkspace(ctx, "no-such-workspace", "x")
		same("a workspace that is not there, renamed", nil, nil, errA, errB)
		errA = device.SetWorkspaceIcon(ctx, home, "far too long a mark")
		errB = owner.SetWorkspaceIcon(ctx, home, "far too long a mark")
		same("a mark that is none", nil, nil, errA, errB)
		wantShots, errA := device.WorkspaceShots(ctx)
		gotShots, errB := owner.WorkspaceShots(ctx)
		same("the wall's pictures", wantShots, gotShots, errA, errB)
	}
	// The prompt box: the presets a new agent can be made of, a file saved for a prompt, a
	// menu's answer, the machine's voice.
	{
		want, errA := device.ListPresets(ctx)
		got, errB := owner.ListPresets(ctx)
		same("the presets", want, got, errA, errB)
		if len(got) == 0 {
			t.Error("no preset at the window")
		}
		// Thirty megabytes at the window: more than the relay's roads carry, and no road is between.
		big := bytes.Repeat([]byte("door"), 30<<18)
		path, err := owner.SaveAttachment(ctx, "door.bin", big)
		if err != nil || path == "" {
			t.Fatalf("a file saved at the window: %q %v", path, err)
		}
		if kept, err := os.ReadFile(path); err != nil || !bytes.Equal(kept, big) {
			t.Errorf("the machine kept %d bytes of %d at %s (%v)", len(kept), len(big), path, err)
		}
		wantMenu, errA := device.AnswerMenu(ctx, a, source.MenuAnswer{Menu: "no-such-menu", Act: map[string]any{"kind": "row", "index": 0}})
		gotMenu, errB := owner.AnswerMenu(ctx, a, source.MenuAnswer{Menu: "no-such-menu", Act: map[string]any{"kind": "row", "index": 0}})
		same("an answer to a menu that is not on screen", wantMenu, gotMenu, errA, errB)
		wantVoice, errA := device.SpeakAvailable(ctx)
		gotVoice, errB := owner.SpeakAvailable(ctx)
		same("whether the machine has a voice", wantVoice, gotVoice, errA, errB)
	}
	// The sealed slots: their list and the store's own refusals, the same by either. A seal is
	// one store's, told as made by whoever made it; where this machine has no keychain, both
	// are refused in one sentence.
	{
		want, errA := device.SecretList(ctx)
		got, errB := owner.SecretList(ctx)
		same("the sealed slots", want, got, errA, errB)
		_, errA = device.SecretPut(ctx, "Not A Name", "v", false)
		_, errB = owner.SecretPut(ctx, "Not A Name", "v", false)
		same("a seal under a name that is none", nil, nil, errA, errB)
		_, errA = device.SecretPut(ctx, "door-key", "", false)
		_, errB = owner.SecretPut(ctx, "door-key", "", false)
		same("a seal with no value", nil, nil, errA, errB)
		byDevice, errA := device.SecretPut(ctx, "door-key-device", "value", true)
		byWindow, errB := owner.SecretPut(ctx, "door-key-window", "value", true)
		if (errA == nil) != (errB == nil) {
			t.Errorf("a seal: a device was told %v, the window %v", errA, errB)
		}
		if errA == nil && errB == nil {
			if byDevice.Name != "door-key-device" || byWindow.Name != "door-key-window" || byDevice.Served != byWindow.Served {
				t.Errorf("a seal: a device was answered %+v, the window %+v", byDevice, byWindow)
			}
			rows, err := owner.QueryEvents(ctx, map[string]any{"type": "secret.sealed", "limit": 10})
			if err != nil {
				t.Fatal(err)
			}
			by := map[string]string{}
			for _, row := range rows {
				var e struct{ EntityName, Details string }
				_ = json.Unmarshal(row, &e)
				by[e.Details] = e.EntityName
			}
			// Told as made by whoever made it: at this machine, and from another device.
			if by["door-key-window"] == "" || by["door-key-device"] == "" || by["door-key-window"] == by["door-key-device"] {
				t.Errorf("a seal is told as made by %q at the window and by %q from a device", by["door-key-window"], by["door-key-device"])
			}
			t.Logf("a seal is told as made by %q at the window and by %q from a device", by["door-key-window"], by["door-key-device"])
			listed, _ := device.SecretList(ctx)
			names := map[string]bool{}
			for _, slot := range listed {
				names[slot.Name] = true
			}
			if !names["door-key-device"] || !names["door-key-window"] {
				t.Errorf("a device does not list both seals: %+v", listed)
			}
		} else {
			same("a seal where there is no keychain", nil, nil, errors.New(strings.Replace(errWords(errA), "door-key-device", "door-key-window", 1)), errB)
		}
	}
	// The route: the window reads the whole state (each read probes at its own moment). A
	// device on a plain line is shown an address-free state (route/http-view.ts): the
	// provider's data is withheld and said to be. What both are shown is the same, and so is
	// the default cleared and the shared MCP switched.
	{
		type routeRead struct {
			Status    string          `json:"status"`
			AutoGroup bool            `json:"autoGroup"`
			SharedMcp bool            `json:"sharedMcp"`
			Withheld  map[string]bool `json:"withheld"`
			Harnesses []struct {
				ID        string `json:"id"`
				Installed bool   `json:"installed"`
				InDock    bool   `json:"inDock"`
				Routable  bool   `json:"routable"`
			} `json:"harnesses"`
		}
		read := func(raw json.RawMessage) (state routeRead) {
			_ = json.Unmarshal(raw, &state)
			return state
		}
		// shown is what both are shown of a state.
		shown := func(raw json.RawMessage) routeRead {
			state := read(raw)
			state.Withheld = nil
			return state
		}
		want, errA := device.RouteState(ctx)
		got, errB := owner.RouteState(ctx)
		if whole := read(got); whole.Withheld != nil || len(whole.Harnesses) == 0 {
			t.Errorf("the window's route state is not whole: withheld %v, %d harnesses", whole.Withheld, len(whole.Harnesses))
		}
		if !read(want).Withheld["providerData"] {
			t.Errorf("a device on a plain line was shown the provider's data: %s", want)
		}
		same("the route's state, as far as a plain line is shown it", shown(want), shown(got), errA, errB)
		want, errA = device.RouteSetDefault(ctx, nil)
		got, errB = owner.RouteSetDefault(ctx, nil)
		same("the default route, cleared", shown(want), shown(got), errA, errB)
		for _, on := range []bool{true, false} {
			want, errA = device.RouteSetSharedMcp(ctx, on)
			got, errB = owner.RouteSetSharedMcp(ctx, on)
			same(fmt.Sprintf("the shared MCP switched %v", on), shown(want), shown(got), errA, errB)
			if read(got).SharedMcp != on || read(want).SharedMcp != on {
				t.Errorf("the shared MCP reads %v at the window and %v by a device after %v", read(got).SharedMcp, read(want).SharedMcp, on)
			}
		}
	}
	// A prompt's picture: the window reads any image file on this machine, its own disk, and
	// nothing for a file that is not there. A device names no path of the machine's: it is
	// shown nothing by one (mobile-api.ts: trusted is the window alone).
	{
		png, _ := base64.StdEncoding.DecodeString("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==")
		shot := filepath.Join(base, "on-the-desk.png")
		if err := os.WriteFile(shot, png, 0o600); err != nil {
			t.Fatal(err)
		}
		for _, file := range []string{shot, filepath.Join(base, "nothing-here.png")} {
			_, byDevice, errA := device.ReadImage(ctx, source.ImageRef{Path: file})
			_, got, errB := owner.ReadImage(ctx, source.ImageRef{Path: file})
			if errB != nil || (file == shot) != bytes.Equal(got, png) || (file != shot && len(got) != 0) {
				t.Errorf("the picture at %s: the window read %d bytes (%v)", file, len(got), errB)
			}
			if len(byDevice) != 0 {
				t.Errorf("a device read %d bytes of a path it named on the machine's disk (%v)", len(byDevice), errA)
			}
			t.Logf("the picture at %s: %d bytes at the window, %d by a device (%v)", filepath.Base(file), len(got), len(byDevice), errA)
		}
	}
	// A Setup line: one that is on no list is refused by either, and a run nobody started is none.
	{
		wantS, errA := device.SetupLineStart(ctx, a, "rm -rf /", true, false)
		gotS, errB := owner.SetupLineStart(ctx, a, "rm -rf /", true, false)
		same("a setup line that is on no list", wantS, gotS, errA, errB)
		if gotS.OK {
			t.Error("a line on no list was typed at the window")
		}
		wantN, errA := device.SetupLineNow(ctx, a, "no-such-run")
		gotN, errB := owner.SetupLineNow(ctx, a, "no-such-run")
		same("a setup run nobody started", wantN, gotN, errA, errB)
	}
	// A card's turns, its fork and the exact read mark: a shell has no turns and is not forked, by
	// either. The window marks a reply read by the checkpoint it names, as every device does; one
	// that is not there is refused in the same words, and no other is marked in its place.
	{
		want, errA := device.ListTurns(ctx, a)
		got, errB := owner.ListTurns(ctx, a)
		same("a shell's turns", want, got, errA, errB)
		wantH, errA := device.TurnHistory(ctx, a)
		gotH, errB := owner.TurnHistory(ctx, a)
		same("a shell's checkpoints", wantH, gotH, errA, errB)
		for _, id := range []string{a, "no-such-card"} {
			errA = device.ForkTerminal(ctx, id, nil)
			errB = owner.ForkTerminal(ctx, id, nil)
			same("a fork of "+id, nil, nil, errA, errB)
			if errB == nil {
				t.Errorf("a fork of %s was made at the window", id)
			}
		}
		errA = device.ReplySeen(ctx, a, source.TurnRecord{Index: 1, StartedAt: 1})
		errB = owner.ReplySeen(ctx, a, source.TurnRecord{Index: 1, StartedAt: 1})
		same("an exact read of a reply that is not there", nil, nil, errA, errB)
		if errB == nil || errors.Is(errB, source.ErrReplySeenUnsupported) {
			t.Errorf("an exact read of a reply that is not there: %v", errB)
		}
	}
	// WHAT ONLY THE WINDOW HAD (main/owner-routes.ts): every door of the owner's asks it now.
	{
		home := list()
		if home.ActiveID == "" {
			t.Fatalf("the workspaces: %+v", home)
		}
		// Notifications and telemetry: read, switched off by one and read by the other, switched back.
		wantOn, errA := device.NotificationsOn(ctx)
		gotOn, errB := owner.NotificationsOn(ctx)
		same("whether this machine tells the person", wantOn, gotOn, errA, errB)
		for _, on := range []bool{false, true} {
			if err := owner.SetNotifications(ctx, on); err != nil {
				t.Errorf("notifications switched %v at the window: %v", on, err)
			}
			if now, err := device.NotificationsOn(ctx); err != nil || now == nil || *now != on {
				t.Errorf("notifications switched %v at the window read %v by a device (%v)", on, now, err)
			}
		}
		if err := device.SetNotifications(ctx, false); err != nil {
			t.Errorf("notifications switched off by a device: %v", err)
		}
		if now, err := owner.NotificationsOn(ctx); err != nil || now == nil || *now {
			t.Errorf("notifications switched off by a device read %v at the window (%v)", now, err)
		}
		if err := device.SetNotifications(ctx, true); err != nil {
			t.Errorf("notifications switched on by a device: %v", err)
		}
		wantT, errA := device.TelemetryStatus(ctx)
		gotT, errB := owner.TelemetryStatus(ctx)
		same("the usage count's switch", wantT, gotT, errA, errB)
		wantT, errA = device.SetTelemetry(ctx, false)
		gotT, errB = owner.SetTelemetry(ctx, false)
		same("the usage count switched off", wantT, gotT, errA, errB)

		// The served doors another machine took: none, and one that was never served.
		wantD, errA := device.DoorsMoved(ctx)
		gotD, errB := owner.DoorsMoved(ctx)
		same("the doors that moved", wantD, gotD, errA, errB)
		wantBack, errA := device.TakeBackDoor(ctx, "no-such-door")
		gotBack, errB := owner.TakeBackDoor(ctx, "no-such-door")
		same("a door that was never served, taken back", wantBack, gotBack, errA, errB)
		errA = device.ClearMovedDoor(ctx, "no-such-door")
		errB = owner.ClearMovedDoor(ctx, "no-such-door")
		same("a moved door's notice cleared", nil, nil, errA, errB)

		// The Agents page of Routing.
		want, errA := device.RoutingAgentsPage(ctx)
		got, errB := owner.RoutingAgentsPage(ctx)
		same("the Agents page", want, got, errA, errB)

		// Launch settings: the form as it stands, saved as it stands, and the Magpie switches.
		wantL, errA := device.LaunchStatus(ctx)
		gotL, errB := owner.LaunchStatus(ctx)
		same("the launch settings", wantL, gotL, errA, errB)
		if gotL != nil {
			wantSaved, errA := device.SaveLaunch(ctx, gotL.Values)
			gotSaved, errB := owner.SaveLaunch(ctx, gotL.Values)
			same("the launch settings saved as they stand", wantSaved, gotSaved, errA, errB)
		}
		wantLive, errA := device.MagpieLive(ctx)
		gotLive, errB := owner.MagpieLive(ctx)
		same("the Magpie switches", wantLive, gotLive, errA, errB)
		if gotLive != nil && gotLive.Values != nil {
			errA := device.SetMagpieLive(ctx, "magpie", gotLive.Values.Magpie)
			errB := owner.SetMagpieLive(ctx, "magpie", gotLive.Values.Magpie)
			same("a Magpie switch set as it stands", nil, nil, errA, errB)
		}

		// A workspace shared into a sandbox: this one is shared into none, and no such sandbox takes it.
		want, errA = device.SandboxShareList(ctx, home.ActiveID)
		got, errB = owner.SandboxShareList(ctx, home.ActiveID)
		same("the sandboxes a workspace is shared into", want, got, errA, errB)
		want, errA = device.SandboxShareStart(ctx, home.ActiveID, "no-such-device", nil)
		got, errB = owner.SandboxShareStart(ctx, home.ActiveID, "no-such-device", nil)
		same("a share into a sandbox that is not there", want, got, errA, errB)
		want, errA = device.SandboxSharePatch(ctx, home.ActiveID, "no-such-device")
		got, errB = owner.SandboxSharePatch(ctx, home.ActiveID, "no-such-device")
		same("the changes of a share that is not there", want, got, errA, errB)
		want, errA = device.SandboxShareApply(ctx, home.ActiveID, "no-such-device", "no-such-review")
		got, errB = owner.SandboxShareApply(ctx, home.ActiveID, "no-such-device", "no-such-review")
		same("a review that is not there, applied", want, got, errA, errB)

		// WHAT A PLAIN LINE IS NOT SHOWN. The agents' own endpoint and the keys other devices
		// route with name an endpoint, carry a key or spend money: they are read and changed inside
		// a sealed session, or at the machine itself (owner-routes.ts · SEALED_ONLY). The window is
		// the machine itself. A device on a plain line, the owner's token with it, is refused each
		// in that one sentence. (A sealed session is the relay's to make: tests/owner-routes.test.ts
		// holds that the owner inside one is asked the same operation as the window.)
		const sealedOnly = "This is read and changed inside a sealed session only, or at the machine itself."
		plainLine := func(what string, err error) {
			t.Helper()
			if errWords(err) != sealedOnly {
				t.Errorf("%s by a device on a plain line: %q, want the sealed-only refusal", what, errWords(err))
			}
		}
		// The agents' own endpoint: none saved, a form that names no address, simple mode for a shell.
		_, errA = device.AccessState(ctx)
		plainLine("the agents' endpoint", errA)
		gotA, errB := owner.AccessState(ctx)
		if errB != nil || gotA == nil || gotA.Active != nil {
			t.Errorf("the agents' endpoint at the window: %+v %v", gotA, errB)
		}
		form := source.EndpointForm{Protocol: "openai", BaseURL: "", Key: "", Model: ""}
		_, errA = device.AccessSave(ctx, form)
		plainLine("an endpoint saved", errA)
		gotSave, errB := owner.AccessSave(ctx, form)
		if errB != nil || gotSave == nil || gotSave.OK {
			t.Errorf("an endpoint with no address was saved at the window: %+v %v", gotSave, errB)
		}
		_, errA = device.AccessClear(ctx)
		plainLine("the endpoint cleared", errA)
		if _, err := owner.AccessClear(ctx); err != nil {
			t.Errorf("the endpoint cleared at the window: %v", err)
		}
		_, errA = device.SimpleOffer(ctx, a)
		plainLine("whether simple mode would help a shell", errA)
		if offer, err := owner.SimpleOffer(ctx, a); err != nil || offer {
			t.Errorf("simple mode offered to a shell at the window: %v %v", offer, err)
		}
		_, errA = device.UseSimple(ctx, a)
		plainLine("simple mode", errA)
		simple, errB := owner.UseSimple(ctx, a)
		t.Logf("simple mode with no endpoint saved, at the window: %s %v", simple, errB)

		// The keys other devices route with: where this machine has no Magpie, the window is
		// told so in one sentence; a plain line is told nothing of them.
		_, errA = device.ShareList(ctx)
		plainLine("the shared keys", errA)
		_, errA = device.ShareIssue(ctx, "Door phone", 1)
		plainLine("a key made", errA)
		_, errList := owner.ShareList(ctx)
		_, errIssue := owner.ShareIssue(ctx, "Door phone", 1)
		if errIssue == nil || errors.Is(errIssue, source.ErrOlderMachine) || errWords(errIssue) == sealedOnly {
			t.Errorf("a key made at the window where none can be: %v", errIssue)
		}
		for _, act := range []source.ShareAction{source.ShareRevoke, source.ShareResolve, source.ShareClear, source.ShareDone} {
			plainLine("a shared key "+string(act)+"d", device.ShareAct(ctx, act, "no-such-key"))
			if err := owner.ShareAct(ctx, act, "no-such-key"); errors.Is(err, source.ErrOlderMachine) || errWords(err) == sealedOnly {
				t.Errorf("a shared key %sd at the window: %v", act, err)
			}
		}
		t.Logf("the shared keys at the window here: listed %v, made %v", errWords(errList), errWords(errIssue))
	}
	// The event log, asked as the bar and the Activity panel ask it.
	{
		want, errA := device.QueryEvents(ctx, map[string]any{"types": []string{"terminal.created", "workspace.created"}, "limitPerType": 5})
		got, errB := owner.QueryEvents(ctx, map[string]any{"types": []string{"terminal.created", "workspace.created"}, "limitPerType": 5})
		same("the log by types", want, got, errA, errB)
		wantAll, errA := device.MetricEvents(ctx, 0, 50)
		gotAll, errB := owner.MetricEvents(ctx, 0, 50)
		if errA != nil || errB != nil || len(wantAll) != len(gotAll) || len(gotAll) == 0 {
			t.Errorf("the log's last rows: a device has %d (%v), the window %d (%v)", len(wantAll), errA, len(gotAll), errB)
		}
	}
	// The desk: its skin, its load, each terminal's turn, a card closed.
	{
		wantSkin, errA := device.Skin(ctx)
		gotSkin, errB := owner.Skin(ctx)
		same("the skin", wantSkin, gotSkin, errA, errB)
		// Each terminal's turn moves between two reads (a shell's lines): the terminals are the same.
		turnsOf := func(raw json.RawMessage) []string {
			var rows []struct {
				TerminalID string `json:"terminalId"`
			}
			_ = json.Unmarshal(raw, &rows)
			out := make([]string, 0, len(rows))
			for _, r := range rows {
				out = append(out, r.TerminalID)
			}
			sort.Strings(out)
			return out
		}
		wantTurns, errA := device.Activities(ctx)
		gotTurns, errB := owner.Activities(ctx)
		if errA != nil || errB != nil || len(turnsOf(gotTurns)) == 0 || strings.Join(turnsOf(wantTurns), ",") != strings.Join(turnsOf(gotTurns), ",") {
			t.Errorf("every terminal's turn: a device has %v (%v), the window %v (%v)", turnsOf(wantTurns), errA, turnsOf(gotTurns), errB)
		}
		// The load moves between two reads: what it is made of is the same.
		keys := func(raw json.RawMessage) []string {
			var m map[string]json.RawMessage
			_ = json.Unmarshal(raw, &m)
			out := make([]string, 0, len(m))
			for k := range m {
				out = append(out, k)
			}
			sort.Strings(out)
			return out
		}
		wantLoad, errA := device.Gauges(ctx)
		gotLoad, errB := owner.Gauges(ctx)
		if errA != nil || errB != nil || len(keys(gotLoad)) == 0 || strings.Join(keys(wantLoad), ",") != strings.Join(keys(gotLoad), ",") {
			t.Errorf("the machine's load: a device has %v (%v), the window %v (%v)", keys(wantLoad), errA, keys(gotLoad), errB)
		}
		if err := owner.RemoveNode(ctx, b); err != nil {
			t.Errorf("a card closed at the window: %v", err)
		}
		roster, _ := device.Roster(ctx)
		for _, agent := range roster {
			if agent.ID == b && agent.Active {
				t.Error("a device's roster still has the card the window closed")
			}
		}
	}
	// THE WINDOW IS THE MACHINE'S FOCUS, A DEVICE HAS A SEAT. A workspace made or chosen at the
	// window moves the machine, and no seat is handed to it. A device on a machine that keeps
	// several workspaces in front at once (this one does) sits in a place of its own: it stays
	// there when the window moves, and moves nothing when it chooses.
	{
		wantList, errA := device.Workspaces(ctx)
		gotList, errB := owner.Workspaces(ctx)
		same("the workspaces", wantList, gotList, errA, errB)
		home := list().ActiveID
		// focus is the workspace the machine has in front: what its window reads.
		focus := func() string {
			t.Helper()
			raw, err := owner.Workspaces(ctx)
			return readAs[listed](t, raw, err).ActiveID
		}

		fourth := filepath.Join(base, "fourth")
		if err := os.Mkdir(fourth, 0o700); err != nil {
			t.Fatal(err)
		}
		wantCheck, errA := device.CheckWorkspace(ctx, "Door annex", fourth)
		gotCheck, errB := owner.CheckWorkspace(ctx, "Door annex", fourth)
		same("what a new workspace would be told", wantCheck, gotCheck, errA, errB)
		made, err := owner.CreateWorkspace(ctx, "Door annex", fourth, "")
		var annex struct {
			ID   string `json:"id"`
			Seat string `json:"seat"`
		}
		if err != nil || json.Unmarshal(made, &annex) != nil || annex.ID == "" {
			t.Fatalf("a workspace made at the window: %s %v", made, err)
		}
		if annex.Seat != "" || owner.Own().Seat() != "" {
			t.Errorf("the window was handed a seat (%q, %q): it is the machine's focus, not a device's place", annex.Seat, owner.Own().Seat())
		}
		if now := focus(); now != annex.ID {
			t.Errorf("the machine did not move to the workspace its window made: in front is %q, made %q", now, annex.ID)
		}
		if device.Seat() == "" {
			t.Error("a device on a machine with several workspaces in front has no seat")
		} else if now := list().ActiveID; now != home {
			t.Errorf("a device was moved by the window: it sits in %q, sat in %q", now, home)
		}
		// Chosen at the window: the machine goes back, and the answer is the list.
		back, err := owner.SwitchWorkspace(ctx, home)
		var after listed
		if err != nil || json.Unmarshal(back, &after) != nil || after.ActiveID != home {
			t.Errorf("a workspace chosen at the window: %s %v", back, err)
		}
		if now := focus(); now != home || owner.Own().Seat() != "" {
			t.Errorf("the machine's focus after the window chose: %q (want %q), seat %q", now, home, owner.Own().Seat())
		}
		// A device chooses: its own place moves, the machine's focus does not.
		if _, err := device.SwitchWorkspace(ctx, annex.ID); err != nil {
			t.Errorf("a workspace chosen by a device: %v", err)
		}
		if sits, front := list().ActiveID, focus(); sits != annex.ID || front != home {
			t.Errorf("after a device chose: it sits in %q (want %q), the machine has %q in front (want %q)", sits, annex.ID, front, home)
		}
		if _, err := device.SwitchWorkspace(ctx, home); err != nil {
			t.Fatal(err)
		}
		_, errA = device.SwitchWorkspace(ctx, "no-such-workspace")
		_, errB = owner.SwitchWorkspace(ctx, "no-such-workspace")
		same("a workspace that is not there, chosen", nil, nil, errA, errB)
		_, errA = device.CreateWorkspace(ctx, "Door nowhere", filepath.Join(base, "no", "such", "folder", "\x00"), "")
		_, errB = owner.CreateWorkspace(ctx, "Door nowhere", filepath.Join(base, "no", "such", "folder", "\x00"), "")
		same("a workspace in a folder that cannot be", nil, nil, errA, errB)
		if _, err := owner.SwitchWorkspace(ctx, home); err != nil {
			t.Fatal(err)
		}
	}
	// Saved teams: one saved at the window is in a device's list; imported, it is a workspace.
	{
		if err := owner.TeamSave(ctx, "Door crew", []string{a}); err != nil {
			t.Fatalf("a team saved at the window: %v", err)
		}
		wantTeams, errA := device.TeamList(ctx)
		gotTeams, errB := owner.TeamList(ctx)
		same("the saved teams", wantTeams, gotTeams, errA, errB)
		if len(gotTeams) == 0 {
			t.Error("the team saved at the window is not listed")
		}
		wantTpl, errA := device.WorkspaceTemplates(ctx)
		gotTpl, errB := owner.WorkspaceTemplates(ctx)
		same("the templates a workspace can start from", wantTpl, gotTpl, errA, errB)
		wantRoles, errA := device.RoleList(ctx)
		gotRoles, errB := owner.RoleList(ctx)
		same("the roles a fork can give", wantRoles, gotRoles, errA, errB)
		wantServed, errA := device.ServingList(ctx)
		gotServed, errB := owner.ServingList(ctx)
		same("the teams this machine serves", wantServed, gotServed, errA, errB)
		wantOn, errA := device.ServingSessions(ctx)
		gotOn, errB := owner.ServingSessions(ctx)
		same("who is on them", wantOn, gotOn, errA, errB)

		// A template imported: refused in the same words for a team that is not saved; a saved
		// one becomes a workspace.
		errA = device.TemplateImport(ctx, "No such team")
		errB = owner.TemplateImport(ctx, "No such team")
		same("a template that is not saved, imported", nil, nil, errA, errB)
		before := list()
		if err := owner.TemplateImport(ctx, "Door crew"); err != nil {
			t.Errorf("a saved template imported at the window: %v", err)
		}
		if grown := list(); len(grown.Workspaces) != len(before.Workspaces)+1 {
			t.Errorf("the import made %d workspaces", len(grown.Workspaces)-len(before.Workspaces))
		}
		errA = device.TeamFork(ctx, source.TeamForkSpec{NodeIDs: []string{}, Choices: []source.TeamForkChoice{}, Dirs: []string{}})
		errB = owner.TeamFork(ctx, source.TeamForkSpec{NodeIDs: []string{}, Choices: []source.TeamForkChoice{}, Dirs: []string{}})
		same("a fork of nobody", nil, nil, errA, errB)
	}
	// The board's search in agents' turns, and the terminals' login with its restart.
	{
		want, errA := device.SearchTurns(ctx, "door")
		got, errB := owner.SearchTurns(ctx, "door")
		same("a search in agents' turns", want, got, errA, errB)
		wantLogin, errA := device.TerminalSession(ctx)
		gotLogin, errB := owner.TerminalSession(ctx)
		same("the terminals' login", wantLogin, gotLogin, errA, errB)
		if gotLogin == nil {
			t.Error("the window is told nothing of the terminals' login")
		}
		if st, err := owner.TerminalRestart(ctx); err != nil || st == nil {
			t.Errorf("a restart of the terminals at the window: %+v %v", st, err)
		}
	}
}
