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
// source on its owner link: the channels, and the own door beside them.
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

// errWords is an error as a person reads it: through the door a refusal is the machine's
// words alone, as its channel said them.
func errWords(err error) string {
	if err == nil {
		return ""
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
	// A Stop where no turn runs: a shell at rest, and a card that is not there.
	for _, id := range []string{a, "no-such-card"} {
		want, errA := viaChannel[source.StopAnswer](t, ctx, owner, "turn:stop", id)
		got, errB := owner.StopTurn(ctx, id)
		same("a Stop on "+id, want, got, errA, errB)
		if got != source.NotRunning {
			t.Errorf("a Stop on %s through the door said %q, want %q", id, got, source.NotRunning)
		}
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
	// A card's route, its launch check and its folder's trust.
	{
		want, errA := raw("terminal:route", a)
		got, errB := owner.TerminalRoute(ctx, a)
		same("a card's route", want, got, errA, errB)
		want, errA = raw("terminal:route-set", "no-such-card", "direct")
		got, errB = owner.TerminalRouteSet(ctx, "no-such-card", "direct")
		same("a route set on a card that is not there", want, got, errA, errB)
		want, errA = raw("agents:launch-check", a)
		got, errB = owner.LaunchCheck(ctx, a)
		same("a card's launch check", want, got, errA, errB)
		// The first yes trusts the folder; from then on both say it already is.
		if _, err := raw("agents:trust-folder", a); err != nil {
			t.Errorf("trusting a shell's folder by the channel: %v", err)
		}
		want, errA = raw("agents:trust-folder", a)
		got, errB = owner.TrustFolder(ctx, a)
		same("trusting a folder already trusted", want, got, errA, errB)
	}
	// A rename by hand: a clash is the same sentence, a free name is taken and the canvas wears it.
	{
		want, errA := viaChannel[source.RenameOutcome](t, ctx, owner, "node:rename", a, "Door two")
		got, errB := owner.RenameNode(ctx, a, "Door two")
		if errA != nil || errB != nil || want.OK || got.OK || want.Error == "" || want.Error != got.Error {
			t.Errorf("a name another card has: the channel said %+v %v, the door %+v %v", want, errA, got, errB)
		}
		if out, err := owner.RenameNode(ctx, a, "Door first"); err != nil || !out.OK {
			t.Errorf("a free name through the door: %+v %v", out, err)
		}
		roster, _ := viaChannel[[]source.RosterAgent](t, ctx, owner, "agents:list")
		named := false
		for _, agent := range roster {
			named = named || (agent.ID == a && agent.Name == "Door first")
		}
		if !named {
			t.Errorf("the roster does not wear the door's rename: %+v", roster)
		}
	}
	// Saved roles: one saved through the door is the channel's list, shown, and deleted.
	{
		// A plain shell has no role to save: refused in the same words either way.
		_, errA := raw("role:save", map[string]string{"nodeId": a, "name": "Door keeper", "rolePrompt": "Keep the door."})
		errB := owner.SaveRole(ctx, source.RoleSave{NodeID: a, Name: "Door keeper", RolePrompt: "Keep the door."})
		same("a role saved from a plain shell", nil, nil, errA, errB)
		if errB == nil {
			t.Error("a plain shell was saved as a role")
		}
		saved, err := owner.RoleSaveDraft(ctx, source.RoleDraft{Name: "Door keeper", Summary: "Keeps the door.", Prompt: "Keep the door.", Skills: []source.RoleSkill{}})
		if err != nil || !saved.OK || saved.Role == nil {
			t.Fatalf("a role's draft saved through the door: %+v %v", saved, err)
		}
		want, errA := viaChannel[[]source.SavedRole](t, ctx, owner, "role:list")
		got, errB := owner.Roles(ctx)
		same("the saved roles", want, got, errA, errB)
		if len(got) == 0 {
			t.Error("the role saved through the door is not in the list")
		}
		wantShow, errA := viaChannel[source.RoleDetail](t, ctx, owner, "role:show", "Door keeper")
		gotShow, errB := owner.RoleShow(ctx, "Door keeper")
		same("a saved role shown", wantShow, gotShow, errA, errB)
		_, errA = raw("role:show", "No such role")
		_, errB = owner.RoleShow(ctx, "No such role")
		same("a role that is not saved", nil, nil, errA, errB)
		_, errA = raw("role:give", map[string]string{"role": "No such role", "terminalId": a})
		_, errB = owner.RoleGive(ctx, "No such role", a)
		same("giving a role that is not saved", nil, nil, errA, errB)
		_, errA = raw("role:take-back", a)
		errB = owner.RoleTakeBack(ctx, a)
		same("taking back a role a card was not given", nil, nil, errA, errB)
		if err := owner.RoleDelete(ctx, "Door keeper"); err != nil {
			t.Errorf("a role deleted through the door: %v", err)
		}
		if left, _ := viaChannel[[]source.SavedRole](t, ctx, owner, "role:list"); len(left) != len(got)-1 {
			t.Errorf("the channel still lists the deleted role: %+v", left)
		}
	}
	// A workspace's folders and brief, and a workspace removed.
	{
		list := func() (out struct {
			Workspaces []struct {
				ID, Name, Dir, Brief string
				Dirs                 []string
			} `json:"workspaces"`
			ActiveID string `json:"activeId"`
		}) {
			t.Helper()
			out, err := viaChannel[struct {
				Workspaces []struct {
					ID, Name, Dir, Brief string
					Dirs                 []string
				} `json:"workspaces"`
				ActiveID string `json:"activeId"`
			}](t, ctx, owner, "workspace:list")
			if err != nil {
				t.Fatal(err)
			}
			return out
		}
		home := list().ActiveID
		second := filepath.Join(base, "second")
		if err := os.Mkdir(second, 0o700); err != nil {
			t.Fatal(err)
		}
		if err := owner.AddWorkspaceDir(ctx, home, second); err != nil {
			t.Errorf("a folder added through the door: %v", err)
		}
		if err := owner.SetWorkspaceBrief(ctx, home, "Mind the door."); err != nil {
			t.Errorf("a brief set through the door: %v", err)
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
				t.Errorf("the channel reads the brief %q", ws.Brief)
			}
		}
		if !found {
			t.Errorf("the channel does not list the folder the door added: %+v", list().Workspaces)
		}
		if err := owner.SetPrimaryDir(ctx, home, second); err != nil {
			t.Errorf("a first folder set through the door: %v", err)
		}
		for _, ws := range list().Workspaces {
			if ws.ID == home && ws.Dir != second {
				t.Errorf("the channel reads the first folder %q", ws.Dir)
			}
		}
		_, errA := raw("workspace:dir:add", home, filepath.Join(base, "not-there"))
		errB := owner.AddWorkspaceDir(ctx, home, filepath.Join(base, "not-there"))
		same("a folder that is not there", nil, nil, errA, errB)
		_, errA = raw("workspace:dir:remove", "no-such-workspace", second)
		errB = owner.RemoveWorkspaceDir(ctx, "no-such-workspace", second)
		same("a folder taken off a workspace that is not there", nil, nil, errA, errB)
		_, errA = raw("terminal:setCwd", a, filepath.Join(base, "not-there"))
		errB = owner.SetTerminalCwd(ctx, a, filepath.Join(base, "not-there"))
		same("a card moved to a folder that is not there", nil, nil, errA, errB)
		errB = owner.SetTerminalDir(ctx, a, filepath.Join(base, "not-there"))
		same("a card's directory set to a folder that is not there", nil, nil, errA, errB)

		// Another workspace, made by the channel and removed through the door.
		third := filepath.Join(base, "third")
		if err := os.Mkdir(third, 0o700); err != nil {
			t.Fatal(err)
		}
		if _, err := raw("workspace:create", "Door spare", third); err != nil {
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
		wantPlan, errA := raw("workspace:removePlan", spare)
		gotPlan, errB := owner.WorkspaceRemovePlan(ctx, spare)
		var planned source.WorkspaceRemovePlan
		if errA == nil {
			if err := json.Unmarshal(wantPlan, &planned); err != nil {
				t.Fatal(err)
			}
		}
		same("what removing a workspace would do", planned, gotPlan, errA, errB)
		if _, err := owner.RemoveWorkspace(ctx, spare, false); err != nil {
			t.Errorf("a workspace removed through the door: %v", err)
		}
		for _, ws := range list().Workspaces {
			if ws.ID == spare {
				t.Error("the channel still lists the workspace the door removed")
			}
		}
		_, errA = raw("workspace:remove", "no-such-workspace", map[string]bool{"worktree": false})
		_, errB = owner.RemoveWorkspace(ctx, "no-such-workspace", false)
		same("removing a workspace that is not there", nil, nil, errA, errB)
	}
	// The HITL book and its marks.
	{
		want, errA := raw("hitl:book")
		got, errB := owner.ReadHitlBook(ctx)
		same("the HITL book", want, got, errA, errB)
		wantAt, errA := viaChannel[float64](t, ctx, owner, "hitl:cutoff")
		gotAt, errB := owner.HitlCutoff(ctx)
		same("the book's cutoff", wantAt, gotAt, errA, errB)
		_, errA = raw("hitl:marks", map[string]any{"marks": "not a list"})
		errB = owner.HitlMarks(ctx, []map[string]any{{"not": "a mark"}})
		if errA == nil || errB == nil || errA.Error() != errB.Error() {
			t.Errorf("marks that are none: the channel said %v, the door %v", errA, errB)
		}
		_, errA = raw("hitl:marks", map[string]any{"marks": []any{}})
		errB = owner.HitlMarks(ctx, []map[string]any{})
		same("no marks at all", nil, nil, errA, errB)
		if err := owner.TurnSeen(ctx, a); err != nil {
			t.Errorf("a turn seen through the door: %v", err)
		}
	}
	// Cards handed to the person.
	{
		want, errA := raw("browser:handoffs")
		got, errB := owner.Handoffs(ctx)
		same("the cards handed over", want, got, errA, errB)
		if err := owner.HandBack(ctx, "no-such-card", "done"); err != nil {
			t.Errorf("handing back a card that was not handed over: %v", err)
		}
	}
	// Loose words: said through the door, the channel's pile holds them; taken, it is empty.
	{
		home, _ := viaChannel[struct {
			ActiveID string `json:"activeId"`
		}](t, ctx, owner, "workspace:list")
		word, err := owner.LooseAdd(ctx, home.ActiveID, "mind the door", "")
		if err != nil || word.Text != "mind the door" {
			t.Fatalf("a loose word through the door: %+v %v", word, err)
		}
		want, errA := viaChannel[source.LoosePile](t, ctx, owner, "loose:list", home.ActiveID)
		got, errB := owner.LooseList(ctx, home.ActiveID)
		same("the loose words", want, got, errA, errB)
		if len(got.Loose) != 1 {
			t.Errorf("the pile through the door holds %d words", len(got.Loose))
		}
		// A long word is the words' own limit on both roads (20 000 characters), never the road's.
		long, err := owner.LooseAdd(ctx, home.ActiveID, strings.Repeat("长", 30_000), "")
		if err != nil || len([]rune(long.Text)) != 20_000 {
			t.Errorf("a long loose word through the door: %d characters, %v", len([]rune(long.Text)), err)
		}
		if err := owner.LooseDrop(ctx, home.ActiveID, long.ID); err != nil {
			t.Errorf("a loose word dropped through the door: %v", err)
		}
		// A prompt longer than the old road's 64 KB goes in whole.
		big := strings.Repeat("door ", 40_000)
		take, err := owner.LooseTake(ctx, a, big, "")
		if err != nil || len(take.Texts) != 2 || take.Texts[0] != "mind the door" || len(take.Texts[1]) != len(strings.TrimSpace(big)) {
			t.Errorf("a take through the door: %d texts, %v", len(take.Texts), err)
		}
		if left, _ := viaChannel[source.LoosePile](t, ctx, owner, "loose:list", home.ActiveID); len(left.Loose) != 0 {
			t.Errorf("the channel's pile still holds %d words after the take", len(left.Loose))
		}
		_, errA = raw("loose:take", "no-such-card", "hello", "")
		_, errB = owner.LooseTake(ctx, "no-such-card", "hello", "")
		same("a take for an agent that is not there", nil, nil, errA, errB)
	}
	// Files to other machines, the skin, a served team's door, an artifact's desk.
	{
		want, errA := viaChannel[[]source.FtpMachine](t, ctx, owner, "ftp:machines")
		got, errB := owner.FileMachines(ctx)
		same("the machines a file can go to", want, got, errA, errB)

		if held, err := owner.PickSkin(ctx, "phosphor"); err != nil || held != "phosphor" {
			t.Errorf("a skin picked through the door: %q %v", held, err)
		}
		if skin, _ := viaChannel[string](t, ctx, owner, "skin:get"); skin != "phosphor" {
			t.Errorf("the channel reads the skin %q", skin)
		}
		// Not a skin: refused, held "" and no error, as the channel's null read.
		if held, err := owner.PickSkin(ctx, "no-such-skin"); held != "" || err != nil {
			t.Errorf("a skin that is none: %q %v", held, err)
		}
		if skin, _ := viaChannel[string](t, ctx, owner, "skin:get"); skin != "phosphor" {
			t.Errorf("after a refusal the machine wears %q", skin)
		}

		wantServe, errA := raw("serve:inspect", "not a link")
		gotServe, errB := owner.ServeInspect(ctx, "not a link")
		same("a served team's link that is none", wantServe, gotServe, errA, errB)

		// A card that shows no artifact: nothing to read on either road.
		if raw, err := owner.DeskDetail(ctx, a); err == nil && string(raw) != "null" {
			t.Errorf("the desk of a card with no artifact: %s", raw)
		}
		_, errA = raw("artifact:reply", "a_nosuch00.t0000", "hello")
		_, errB = owner.DeskReply(ctx, "a_nosuch00.t0000", "hello")
		if (errA != nil) || errB == nil {
			// The channel answers {ok:false,error}; the door says the same words as an error.
			t.Errorf("a reply in a thread that is not there: the channel said %v, the door %v", errA, errB)
		}
	}
	// A card made, a note added and a note's words written through the door.
	{
		made, err := owner.CreateTerminal(ctx, map[string]any{"name": "Door three", "preset": "Shell", "command": ""})
		var card struct{ ID, Name string }
		if err != nil || json.Unmarshal(made, &card) != nil || card.ID == "" {
			t.Fatalf("a shell made through the door: %s %v", made, err)
		}
		_, errA := raw("terminal:create", map[string]string{"name": "Door four", "preset": "No such preset"})
		_, errB := owner.CreateTerminal(ctx, map[string]any{"name": "Door four", "preset": "No such preset"})
		same("a card of a preset that is not there", nil, nil, errA, errB)

		note := map[string]any{"kind": "note", "id": "door-note-1", "name": "Door note", "customName": nil, "content": "", "locked": false,
			"position": map[string]any{"x": 40, "y": 40}, "size": map[string]any{"width": 320, "height": 240}}
		if _, err := owner.AddNode(ctx, note); err != nil {
			t.Fatalf("a note added through the door: %v", err)
		}
		// Two megabytes of words: more than the route took before, and what the channel always took.
		words := strings.Repeat("the door is open. ", 120_000)
		if err := owner.UpdateNode(ctx, "door-note-1", map[string]any{"content": words}); err != nil {
			t.Fatalf("a long note written through the door: %v", err)
		}
		canvas, err := viaChannel[struct {
			Nodes []struct{ ID, Kind, Name, Content string } `json:"nodes"`
		}](t, ctx, owner, "workspace:get")
		if err != nil {
			t.Fatal(err)
		}
		seen := map[string]bool{}
		for _, n := range canvas.Nodes {
			seen[n.ID] = true
			if n.ID == "door-note-1" && n.Content != words {
				t.Errorf("the channel reads %d bytes of the note, the door wrote %d", len(n.Content), len(words))
			}
		}
		if !seen[card.ID] || !seen["door-note-1"] {
			t.Errorf("the channel's canvas lacks what the door made: shell %v, note %v", seen[card.ID], seen["door-note-1"])
		}
		_, errA = raw("node:update", "no-such-card", map[string]any{"name": "x"})
		errB = owner.UpdateNode(ctx, "no-such-card", map[string]any{"name": "x"})
		same("a card that is not there, written", nil, nil, errA, errB)
	}
	// The watch's pairing: the same standing either way, a code as the channel mints one, an
	// invite asked at the machine itself, and a watch forgotten.
	{
		type standing struct {
			Paired   bool            `json:"paired"`
			DeviceID *string         `json:"deviceId"`
			Pending  json.RawMessage `json:"pending"`
			Account  string          `json:"account"`
			Sealed   bool            `json:"sealed"`
			Claims   json.RawMessage `json:"claims"`
		}
		want, errA := viaChannel[standing](t, ctx, owner, "watch:state")
		gotRaw, errB := owner.WatchState(ctx)
		var got standing
		if errB == nil {
			if err := json.Unmarshal(gotRaw, &got); err != nil {
				t.Fatal(err)
			}
		}
		same("the watch's standing", want, got, errA, errB)
		if !got.Sealed {
			t.Error("the window's own door is not a road a password may ride: the watch's code would be refused there")
		}
		code, err := owner.WatchCode(ctx)
		var minted struct {
			Code string `json:"code"`
		}
		if err != nil || json.Unmarshal(code, &minted) != nil || len(minted.Code) != 6 {
			t.Errorf("a watch's code through the door: %s %v", code, err)
		}
		wantInvite, errA := raw("watch:invite", "")
		gotInvite, errB := owner.WatchInvite(ctx, "")
		same("a watch's invite with no account", wantInvite, gotInvite, errA, errB)
		if _, err := owner.WatchForget(ctx); err != nil {
			t.Errorf("a watch forgotten through the door: %v", err)
		}
	}
	// The wall: a workspace's name and mark through the door, read back by the channel.
	{
		list, err := viaChannel[struct {
			Workspaces []struct{ ID, Name, Icon string } `json:"workspaces"`
			ActiveID   string                            `json:"activeId"`
		}](t, ctx, owner, "workspace:list")
		if err != nil || list.ActiveID == "" {
			t.Fatalf("the list: %+v %v", list, err)
		}
		if err := owner.RenameWorkspace(ctx, list.ActiveID, "Door hall"); err != nil {
			t.Errorf("a workspace renamed through the door: %v", err)
		}
		if err := owner.SetWorkspaceIcon(ctx, list.ActiveID, "🚪"); err != nil {
			t.Errorf("a workspace's mark set through the door: %v", err)
		}
		after, _ := viaChannel[struct {
			Workspaces []struct{ ID, Name, Icon string } `json:"workspaces"`
		}](t, ctx, owner, "workspace:list")
		for _, ws := range after.Workspaces {
			if ws.ID == list.ActiveID && (ws.Name != "Door hall" || ws.Icon != "🚪") {
				t.Errorf("the channel reads the workspace as %q %q", ws.Name, ws.Icon)
			}
		}
		_, errA := raw("workspace:rename", "no-such-workspace", "x")
		errB := owner.RenameWorkspace(ctx, "no-such-workspace", "x")
		same("a workspace that is not there, renamed", nil, nil, errA, errB)
		_, errA = raw("workspace:icon", list.ActiveID, "far too long a mark")
		errB = owner.SetWorkspaceIcon(ctx, list.ActiveID, "far too long a mark")
		same("a mark that is none", nil, nil, errA, errB)
		wantShots, errA := viaChannel[map[string]source.WorkspaceShot](t, ctx, owner, "workspace:shots")
		gotShots, errB := owner.WorkspaceShots(ctx)
		same("the wall's pictures", wantShots, gotShots, errA, errB)
	}
	// The prompt box: the presets a new agent can be made of, a file saved for a prompt, a
	// menu's answer, the machine's voice.
	{
		want, errA := viaChannel[[]source.Preset](t, ctx, owner, "preset:list")
		got, errB := owner.ListPresets(ctx)
		same("the presets", want, got, errA, errB)
		if len(got) == 0 {
			t.Error("no preset through the door")
		}
		// Thirty megabytes: more than the relay's roads carry, and what the window's channel took.
		big := bytes.Repeat([]byte("door"), 30<<18)
		path, err := owner.SaveAttachment(ctx, "door.bin", big)
		if err != nil || path == "" {
			t.Fatalf("a file saved through the door: %q %v", path, err)
		}
		if kept, err := os.ReadFile(path); err != nil || !bytes.Equal(kept, big) {
			t.Errorf("the machine kept %d bytes of %d at %s (%v)", len(kept), len(big), path, err)
		}
		wantMenu, errA := viaChannel[source.MenuResult](t, ctx, owner, "menu:answer", a, map[string]any{"menu": "no-such-menu", "act": map[string]any{"kind": "row", "index": 0}})
		gotMenu, errB := owner.AnswerMenu(ctx, a, source.MenuAnswer{Menu: "no-such-menu", Act: map[string]any{"kind": "row", "index": 0}})
		same("an answer to a menu that is not on screen", wantMenu, gotMenu, errA, errB)
		wantVoice, errA := viaChannel[bool](t, ctx, owner, "speak:available")
		gotVoice, errB := owner.SpeakAvailable(ctx)
		same("whether the machine has a voice", wantVoice, gotVoice, errA, errB)
	}
	// The sealed slots: their list, the store's own refusals, and a seal told as made at this
	// machine by either road (where this machine has no keychain, both are refused in one sentence).
	{
		want, errA := viaChannel[[]source.SecretListing](t, ctx, owner, "secret:list")
		got, errB := owner.SecretList(ctx)
		same("the sealed slots", want, got, errA, errB)
		_, errA = viaChannel[source.SecretListing](t, ctx, owner, "secret:put", "Not A Name", "v", false)
		_, errB = owner.SecretPut(ctx, "Not A Name", "v", false)
		same("a seal under a name that is none", nil, nil, errA, errB)
		_, errA = viaChannel[source.SecretListing](t, ctx, owner, "secret:put", "door-key", "", false)
		_, errB = owner.SecretPut(ctx, "door-key", "", false)
		same("a seal with no value", nil, nil, errA, errB)
		byChannel, errA := viaChannel[source.SecretListing](t, ctx, owner, "secret:put", "door-key-channel", "value", true)
		byDoor, errB := owner.SecretPut(ctx, "door-key-door", "value", true)
		if (errA == nil) != (errB == nil) {
			t.Errorf("a seal: the channel said %v, the door %v", errA, errB)
		}
		if errA == nil && errB == nil {
			if byChannel.Name != "door-key-channel" || byDoor.Name != "door-key-door" || byChannel.Served != byDoor.Served {
				t.Errorf("a seal: the channel answered %+v, the door %+v", byChannel, byDoor)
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
			if by["door-key-channel"] == "" || by["door-key-channel"] != by["door-key-door"] {
				t.Errorf("a seal is told as made by %q through the channel and by %q through the door", by["door-key-channel"], by["door-key-door"])
			}
			t.Logf("a seal by either road is told as made by %q", by["door-key-door"])
		} else {
			same("a seal where there is no keychain", nil, nil, errA, errors.New(strings.Replace(errWords(errB), "door-key-door", "door-key-channel", 1)))
		}
	}
	// The route: the whole state as the window's channel read it (the door names its schema,
	// and each read probes at its own moment), the default cleared and the shared MCP switched.
	{
		still := func(raw json.RawMessage) map[string]any {
			var state map[string]any
			_ = json.Unmarshal(raw, &state)
			delete(state, "schemaVersion")
			delete(state, "checkedAt")
			return state
		}
		want, errA := raw("route:state")
		got, errB := owner.RouteState(ctx)
		same("the route's state", still(want), still(got), errA, errB)
		if state := still(got); state["withheld"] != nil || state["harnesses"] == nil {
			t.Errorf("the window's route state is not whole: withheld %v, harnesses %v", state["withheld"], state["harnesses"] != nil)
		}
		want, errA = raw("route:set-default", nil)
		got, errB = owner.RouteSetDefault(ctx, nil)
		same("the default route, cleared", still(want), still(got), errA, errB)
		for _, on := range []bool{true, false} {
			want, errA = raw("route:set-shared-mcp", on)
			got, errB = owner.RouteSetSharedMcp(ctx, on)
			same(fmt.Sprintf("the shared MCP switched %v", on), still(want), still(got), errA, errB)
			if state := still(got); state["sharedMcp"] != on {
				t.Errorf("the shared MCP through the door reads %v after %v", state["sharedMcp"], on)
			}
		}
	}
	// A prompt's picture: any image file on this machine, as the window's channel read it, and
	// nothing for a file that is not there.
	{
		png, _ := base64.StdEncoding.DecodeString("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==")
		shot := filepath.Join(base, "on-the-desk.png")
		if err := os.WriteFile(shot, png, 0o600); err != nil {
			t.Fatal(err)
		}
		for _, file := range []string{shot, filepath.Join(base, "nothing-here.png")} {
			want, errA := viaChannel[*struct {
				Mime  string
				Bytes []byte
			}](t, ctx, owner, "image:read", map[string]any{"path": file})
			_, got, errB := owner.ReadImage(ctx, source.ImageRef{Path: file})
			var wantBytes []byte
			if want != nil {
				wantBytes = want.Bytes
			}
			if errA != nil || errB != nil || !bytes.Equal(wantBytes, got) {
				t.Errorf("the picture at %s: the channel read %d bytes (%v), the door %d (%v)", file, len(wantBytes), errA, len(got), errB)
			}
			if file == shot && !bytes.Equal(got, png) {
				t.Errorf("the door read %d bytes of the picture's %d", len(got), len(png))
			}
			t.Logf("the picture at %s: %d bytes by either road", filepath.Base(file), len(got))
		}
	}
	// A Setup line: one that is on no list is refused by either road, and a run nobody started is none.
	{
		ask := map[string]any{"terminalId": a, "line": "rm -rf /", "enter": true, "fresh": false}
		wantS, errA := viaChannel[source.SetupStart](t, ctx, owner, "setup-line:start", ask)
		gotS, errB := owner.SetupLineStart(ctx, a, "rm -rf /", true, false)
		same("a setup line that is on no list", wantS, gotS, errA, errB)
		if gotS.OK {
			t.Error("a line on no list was typed through the door")
		}
		wantN, errA := viaChannel[*source.SetupNow](t, ctx, owner, "setup-line:now", a, "no-such-run")
		gotN, errB := owner.SetupLineNow(ctx, a, "no-such-run")
		same("a setup run nobody started", wantN, gotN, errA, errB)
	}
	// A card's turns, its fork and the exact read mark: a shell has no turns and is not forked, by
	// either road. The window marks a reply read by the checkpoint it names now, as every device
	// does; one that is not there is refused, and no other is marked in its place.
	{
		want, errA := viaChannel[[]source.TurnRecord](t, ctx, owner, "turn:history", a)
		got, errB := owner.ListTurns(ctx, a)
		same("a shell's turns", want, got, errA, errB)
		wantH, errA := viaChannel[[]source.Checkpoint](t, ctx, owner, "turn:history", a)
		gotH, errB := owner.TurnHistory(ctx, a)
		same("a shell's checkpoints", wantH, gotH, errA, errB)
		for _, id := range []string{a, "no-such-card"} {
			_, errA = raw("terminal:fork", id, nil)
			errB = owner.ForkTerminal(ctx, id, nil)
			same("a fork of "+id, nil, nil, errA, errB)
			if errB == nil {
				t.Errorf("a fork of %s went through the door", id)
			}
		}
		err := owner.ReplySeen(ctx, a, source.TurnRecord{Index: 1, StartedAt: 1})
		if err == nil || errors.Is(err, source.ErrReplySeenUnsupported) {
			t.Errorf("an exact read of a reply that is not there: %v", err)
		}
		t.Logf("an exact read of a reply that is not there: %v", err)
	}
	// WHAT ONLY THE WINDOW HAD (main/owner-routes.ts): each asked by its channel and by its route.
	{
		home, err := viaChannel[struct {
			ActiveID string `json:"activeId"`
		}](t, ctx, owner, "workspace:list")
		if err != nil || home.ActiveID == "" {
			t.Fatalf("the workspaces: %+v %v", home, err)
		}
		// Notifications and telemetry: read, switched off, switched back.
		wantOn, errA := viaChannel[*bool](t, ctx, owner, "notify:get")
		gotOn, errB := owner.NotificationsOn(ctx)
		same("whether this machine tells the person", wantOn, gotOn, errA, errB)
		for _, on := range []bool{false, true} {
			if err := owner.SetNotifications(ctx, on); err != nil {
				t.Errorf("notifications switched %v through the door: %v", on, err)
			}
			if now, _ := viaChannel[bool](t, ctx, owner, "notify:get"); now != on {
				t.Errorf("notifications switched %v through the door read %v by the channel", on, now)
			}
		}
		wantT, errA := viaChannel[*source.TelemetryStatus](t, ctx, owner, "telemetry:status")
		gotT, errB := owner.TelemetryStatus(ctx)
		same("the usage count's switch", wantT, gotT, errA, errB)
		wantT, errA = viaChannel[*source.TelemetryStatus](t, ctx, owner, "telemetry:set", false)
		gotT, errB = owner.SetTelemetry(ctx, false)
		same("the usage count switched off", wantT, gotT, errA, errB)

		// The served doors another machine took: none, and one that was never served.
		wantD, errA := viaChannel[[]source.MovedDoor](t, ctx, owner, "serving:moved")
		gotD, errB := owner.DoorsMoved(ctx)
		same("the doors that moved", wantD, gotD, errA, errB)
		wantBack, errA := viaChannel[struct{ OK bool }](t, ctx, owner, "serving:take-back", "no-such-door")
		gotBack, errB := owner.TakeBackDoor(ctx, "no-such-door")
		same("a door that was never served, taken back", wantBack.OK, gotBack, errA, errB)
		_, errA = raw("serving:moved-clear", "no-such-door")
		errB = owner.ClearMovedDoor(ctx, "no-such-door")
		same("a moved door's notice cleared", nil, nil, errA, errB)

		// The Agents page of Routing.
		want, errA := raw("agents:page")
		got, errB := owner.RoutingAgentsPage(ctx)
		same("the Agents page", want, got, errA, errB)

		// Launch settings: the form as it stands, saved as it stands, and the Magpie switches.
		wantL, errA := viaChannel[*source.LaunchStatus](t, ctx, owner, "launch-settings:status")
		gotL, errB := owner.LaunchStatus(ctx)
		same("the launch settings", wantL, gotL, errA, errB)
		if gotL != nil {
			wantSaved, errA := viaChannel[struct {
				OK     bool
				Status *source.LaunchStatus
			}](t, ctx, owner, "launch-settings:save", gotL.Values)
			gotSaved, errB := owner.SaveLaunch(ctx, gotL.Values)
			same("the launch settings saved as they stand", wantSaved.Status, gotSaved, errA, errB)
		}
		wantLive, errA := viaChannel[*source.MagpieValues](t, ctx, owner, "launch-settings:live")
		gotLive, errB := owner.MagpieLive(ctx)
		var gotValues *source.MagpieValues
		if gotLive != nil {
			gotValues = gotLive.Values
		}
		same("the Magpie switches", wantLive, gotValues, errA, errB)
		if gotValues != nil {
			wantSet, errA := viaChannel[source.AccountFlowAnswer](t, ctx, owner, "launch-settings:set-live", map[string]bool{"magpie": gotValues.Magpie})
			errB := owner.SetMagpieLive(ctx, "magpie", gotValues.Magpie)
			if errA != nil || (wantSet.Err("x") == nil) != (errB == nil) {
				t.Errorf("a Magpie switch set as it stands: the channel said %+v %v, the door %v", wantSet, errA, errB)
			}
		}

		// A workspace shared into a sandbox: this one is shared into none, and no such sandbox takes it.
		want, errA = raw("share:list", home.ActiveID)
		got, errB = owner.SandboxShareList(ctx, home.ActiveID)
		same("the sandboxes a workspace is shared into", want, got, errA, errB)
		want, errA = raw("share:start", home.ActiveID, "no-such-device", map[string]any{})
		got, errB = owner.SandboxShareStart(ctx, home.ActiveID, "no-such-device", nil)
		same("a share into a sandbox that is not there", want, got, errA, errB)
		want, errA = raw("share:patch", home.ActiveID, "no-such-device")
		got, errB = owner.SandboxSharePatch(ctx, home.ActiveID, "no-such-device")
		same("the changes of a share that is not there", want, got, errA, errB)
		want, errA = raw("share:apply", home.ActiveID, "no-such-device", "no-such-review")
		got, errB = owner.SandboxShareApply(ctx, home.ActiveID, "no-such-device", "no-such-review")
		same("a review that is not there, applied", want, got, errA, errB)

		// The agents' own endpoint: none saved, a form that names no address, simple mode for a shell.
		wantA, errA := viaChannel[*source.AccessState](t, ctx, owner, "access:state")
		gotA, errB := owner.AccessState(ctx)
		same("the agents' endpoint", wantA, gotA, errA, errB)
		form := source.EndpointForm{Protocol: "openai", BaseURL: "", Key: "", Model: ""}
		wantSave, errA := viaChannel[*source.AccessAnswer](t, ctx, owner, "access:save", form)
		gotSave, errB := owner.AccessSave(ctx, form)
		same("an endpoint with no address", wantSave, gotSave, errA, errB)
		if gotSave == nil || gotSave.OK {
			t.Errorf("an endpoint with no address was saved through the door: %+v", gotSave)
		}
		wantA, errA = viaChannel[*source.AccessState](t, ctx, owner, "access:clear")
		gotA, errB = owner.AccessClear(ctx)
		same("the endpoint cleared", wantA, gotA, errA, errB)
		wantOffer, errA := viaChannel[bool](t, ctx, owner, "access:simple-offer", a)
		gotOffer, errB := owner.SimpleOffer(ctx, a)
		same("whether simple mode would help a shell", wantOffer, gotOffer, errA, errB)
		want, errA = raw("access:simple", map[string]any{"terminalId": a})
		got, errB = owner.UseSimple(ctx, a)
		same("simple mode with no endpoint saved", want, got, errA, errB)

		// The keys other devices route with: where this machine has no Magpie, each is refused in one sentence.
		wantList, errA := viaChannel[struct {
			OK  bool
			Why string
		}](t, ctx, owner, "route:share-list")
		gotList, errB := owner.ShareList(ctx)
		if errA != nil || wantList.OK != (errB == nil) || (!wantList.OK && wantList.Why != errWords(errB)) {
			t.Errorf("the shared keys: the channel said %+v %v, the door %+v %v", wantList, errA, gotList, errB)
		}
		wantIssue, errA := viaChannel[struct {
			OK  bool
			Why string
		}](t, ctx, owner, "route:share-issue", map[string]any{"device": "Door phone", "dailyUsd": 1})
		_, errB = owner.ShareIssue(ctx, "Door phone", 1)
		if errA != nil || wantIssue.OK || errB == nil || wantIssue.Why != errWords(errB) {
			t.Errorf("a key made where none can be: the channel said %+v %v, the door %v", wantIssue, errA, errB)
		}
		for _, act := range []source.ShareAction{source.ShareRevoke, source.ShareResolve, source.ShareClear, source.ShareDone} {
			wantAct, errA := viaChannel[struct {
				OK  bool
				Why string
			}](t, ctx, owner, "route:share-"+string(act), "no-such-key")
			errB := owner.ShareAct(ctx, act, "no-such-key")
			if errA != nil || wantAct.OK != (errB == nil) || (!wantAct.OK && wantAct.Why != "" && wantAct.Why != errWords(errB)) {
				t.Errorf("a shared key %sd: the channel said %+v %v, the door %v", act, wantAct, errA, errB)
			}
		}
		t.Logf("the shared keys here: %v", errWords(errB))
	}
	// The event log, asked as the bar and the Activity panel ask it.
	{
		want, errA := viaChannel[[]json.RawMessage](t, ctx, owner, "events:query", map[string]any{"types": []string{"terminal.created", "workspace.created"}, "limitPerType": 5})
		got, errB := owner.QueryEvents(ctx, map[string]any{"types": []string{"terminal.created", "workspace.created"}, "limitPerType": 5})
		same("the log by types", want, got, errA, errB)
		wantAll, errA := viaChannel[[]json.RawMessage](t, ctx, owner, "events:query", map[string]any{"since": 0, "limit": 50})
		gotAll, errB := owner.MetricEvents(ctx, 0, 50)
		var gotRows []json.RawMessage
		if raw, err := json.Marshal(gotAll); err == nil {
			_ = json.Unmarshal(raw, &gotRows)
		}
		if errA != nil || errB != nil || len(wantAll) != len(gotRows) || len(gotRows) == 0 {
			t.Errorf("the log's last rows: the channel has %d (%v), the door %d (%v)", len(wantAll), errA, len(gotRows), errB)
		}
	}
	// The desk: its skin, its load, each terminal's turn, a card closed.
	{
		wantSkin, errA := viaChannel[string](t, ctx, owner, "skin:get")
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
		wantTurns, errA := raw("activity:list")
		gotTurns, errB := owner.Activities(ctx)
		if errA != nil || errB != nil || len(turnsOf(gotTurns)) == 0 || strings.Join(turnsOf(wantTurns), ",") != strings.Join(turnsOf(gotTurns), ",") {
			t.Errorf("every terminal's turn: the channel has %v (%v), the door %v (%v)", turnsOf(wantTurns), errA, turnsOf(gotTurns), errB)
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
		wantLoad, errA := raw("zoom-fleet:gauges")
		gotLoad, errB := owner.Gauges(ctx)
		if errA != nil || errB != nil || len(keys(gotLoad)) == 0 || strings.Join(keys(wantLoad), ",") != strings.Join(keys(gotLoad), ",") {
			t.Errorf("the machine's load: the channel has %v (%v), the door %v (%v)", keys(wantLoad), errA, keys(gotLoad), errB)
		}
		if err := owner.RemoveNode(ctx, b); err != nil {
			t.Errorf("a card closed through the door: %v", err)
		}
		roster, _ := viaChannel[[]source.RosterAgent](t, ctx, owner, "agents:list")
		for _, agent := range roster {
			if agent.ID == b && agent.Active {
				t.Error("the channel's roster still has the card the door closed")
			}
		}
	}
	// THE WINDOW IS THE MACHINE'S FOCUS. A workspace made, chosen or forked through the window's
	// own door moves the machine, as its channels did: no seat is handed to it, where every
	// other device is given one and moves nothing.
	{
		type listed struct {
			Workspaces []struct{ ID, Name string } `json:"workspaces"`
			ActiveID   string                      `json:"activeId"`
		}
		list := func() listed {
			t.Helper()
			out, err := viaChannel[listed](t, ctx, owner, "workspace:list")
			if err != nil {
				t.Fatal(err)
			}
			return out
		}
		wantList, errA := raw("workspace:list")
		gotList, errB := owner.Workspaces(ctx)
		same("the workspaces", wantList, gotList, errA, errB)
		home := list().ActiveID

		fourth := filepath.Join(base, "fourth")
		if err := os.Mkdir(fourth, 0o700); err != nil {
			t.Fatal(err)
		}
		wantCheck, errA := viaChannel[source.WorkspaceCheck](t, ctx, owner, "workspace:check", "Door annex", fourth)
		gotCheck, errB := owner.CheckWorkspace(ctx, "Door annex", fourth)
		same("what a new workspace would be told", wantCheck, gotCheck, errA, errB)
		made, err := owner.CreateWorkspace(ctx, "Door annex", fourth, "")
		var annex struct {
			ID   string `json:"id"`
			Seat string `json:"seat"`
		}
		if err != nil || json.Unmarshal(made, &annex) != nil || annex.ID == "" {
			t.Fatalf("a workspace made through the door: %s %v", made, err)
		}
		if annex.Seat != "" || owner.Own().Seat() != "" {
			t.Errorf("the window was handed a seat (%q, %q): it is the machine's focus, not a device's place", annex.Seat, owner.Own().Seat())
		}
		if now := list().ActiveID; now != annex.ID {
			t.Errorf("the machine did not move to the workspace its window made: in front is %q, made %q", now, annex.ID)
		}
		// Chosen through the door: the machine goes back, and the answer is the list.
		back, err := owner.SwitchWorkspace(ctx, home)
		var after listed
		if err != nil || json.Unmarshal(back, &after) != nil || after.ActiveID != home {
			t.Errorf("a workspace chosen through the door: %s %v", back, err)
		}
		if now := list().ActiveID; now != home || owner.Own().Seat() != "" {
			t.Errorf("the machine's focus after the window chose: %q (want %q), seat %q", now, home, owner.Own().Seat())
		}
		_, errA = raw("workspace:switch", "no-such-workspace")
		_, errB = owner.SwitchWorkspace(ctx, "no-such-workspace")
		same("a workspace that is not there, chosen", nil, nil, errA, errB)
		_, errA = raw("workspace:create", "Door nowhere", filepath.Join(base, "no", "such", "folder", "\x00"))
		_, errB = owner.CreateWorkspace(ctx, "Door nowhere", filepath.Join(base, "no", "such", "folder", "\x00"), "")
		same("a workspace in a folder that cannot be", nil, nil, errA, errB)
		if _, err := owner.SwitchWorkspace(ctx, home); err != nil {
			t.Fatal(err)
		}
	}
	// Saved teams: one saved through the door is the channel's list; imported, it is a workspace.
	{
		if err := owner.TeamSave(ctx, "Door crew", []string{a}); err != nil {
			t.Fatalf("a team saved through the door: %v", err)
		}
		wantTeams, errA := viaChannel[[]source.TeamMeta](t, ctx, owner, "team:list")
		gotTeams, errB := owner.TeamList(ctx)
		same("the saved teams", wantTeams, gotTeams, errA, errB)
		if len(gotTeams) == 0 {
			t.Error("the team saved through the door is not listed")
		}
		wantTpl, errA := viaChannel[[]source.WorkspaceTemplate](t, ctx, owner, "team:list")
		gotTpl, errB := owner.WorkspaceTemplates(ctx)
		same("the templates a workspace can start from", wantTpl, gotTpl, errA, errB)
		wantRoles, errA := viaChannel[[]source.AgentRole](t, ctx, owner, "role:list")
		gotRoles, errB := owner.RoleList(ctx)
		same("the roles a fork can give", wantRoles, gotRoles, errA, errB)
		wantServed, errA := viaChannel[[]source.ServedTeam](t, ctx, owner, "serving:list")
		gotServed, errB := owner.ServingList(ctx)
		same("the teams this machine serves", wantServed, gotServed, errA, errB)
		wantOn, errA := viaChannel[[]source.ServingSession](t, ctx, owner, "serving:sessions")
		gotOn, errB := owner.ServingSessions(ctx)
		same("who is on them", wantOn, gotOn, errA, errB)

		// A template imported through the door: the route that never was. Refused in the
		// channel's words for a team that is not saved; a saved one becomes a workspace.
		_, errA = raw("template:import", "No such team")
		errB = owner.TemplateImport(ctx, "No such team")
		same("a template that is not saved, imported", nil, nil, errA, errB)
		before, _ := viaChannel[struct {
			Workspaces []struct{ ID string } `json:"workspaces"`
		}](t, ctx, owner, "workspace:list")
		if err := owner.TemplateImport(ctx, "Door crew"); err != nil {
			t.Errorf("a saved template imported through the door: %v", err)
		}
		grown, _ := viaChannel[struct {
			Workspaces []struct{ ID string } `json:"workspaces"`
		}](t, ctx, owner, "workspace:list")
		if len(grown.Workspaces) != len(before.Workspaces)+1 {
			t.Errorf("the import made %d workspaces", len(grown.Workspaces)-len(before.Workspaces))
		}
		_, errA = raw("team:fork", map[string]any{"nodeIds": []string{}, "choices": []any{}, "dirs": []string{}, "worktree": false})
		errB = owner.TeamFork(ctx, source.TeamForkSpec{NodeIDs: []string{}, Choices: []source.TeamForkChoice{}, Dirs: []string{}})
		same("a fork of nobody", nil, nil, errA, errB)
	}
	// What only the machine's own window had: the board's search in agents' turns, and the
	// terminals' login with its restart.
	{
		want, errA := viaChannel[[]source.BoardTurn](t, ctx, owner, "turn:search", "door", 100)
		got, errB := owner.SearchTurns(ctx, "door")
		same("a search in agents' turns", want, got, errA, errB)
		wantLogin, errA := viaChannel[*source.TerminalSession](t, ctx, owner, "terminals:session")
		gotLogin, errB := owner.TerminalSession(ctx)
		same("the terminals' login", wantLogin, gotLogin, errA, errB)
		if gotLogin == nil {
			t.Error("the door says nothing of the terminals' login")
		}
		if st, err := owner.TerminalRestart(ctx); err != nil || st == nil {
			t.Errorf("a restart of the terminals through the door: %+v %v", st, err)
		}
	}
}
