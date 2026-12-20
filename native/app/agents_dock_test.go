package app

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// dockSource is the demo fleet with a shelf of roles, as a Mac with saved roles has.
type dockSource struct{ *m17Fake }

func (dockSource) Roles(context.Context) ([]source.SavedRole, error) {
	sk := []source.RoleSkill{{Name: "qa-pass"}}
	return []source.SavedRole{
		{ID: "qa-lead", Name: "QA Lead", Skills: sk},
		{ID: "release", Name: "Release Manager", Skills: append(sk, source.RoleSkill{Name: "ship"})},
		{ID: "reviewer", Name: "Reviewer", Skills: sk},
		{ID: "designer", Name: "Designer", Legacy: true},
	}, nil
}
func (dockSource) RoleShow(context.Context, string) (source.RoleDetail, error) {
	return source.RoleDetail{}, nil
}
func (dockSource) RoleDistill(context.Context, string) (source.RoleDistilled, error) {
	return source.RoleDistilled{}, nil
}
func (dockSource) RoleSaveDraft(context.Context, source.RoleDraft) (source.RoleSaved, error) {
	return source.RoleSaved{}, nil
}
func (dockSource) RoleGive(context.Context, string, string) (source.SessionRole, error) {
	return source.SessionRole{}, nil
}
func (dockSource) RoleTakeBack(context.Context, string) error { return nil }
func (dockSource) RoleDelete(context.Context, string) error   { return nil }

// The room's folder form: a check that suggests a folder and passes, a create that answers the new workspace.
func (dockSource) CheckWorkspace(_ context.Context, name, dir string) (source.WorkspaceCheck, error) {
	return source.WorkspaceCheck{OK: true, SuggestedDir: "~/rooms"}, nil
}
func (d dockSource) CreateWorkspace(_ context.Context, name, dir, team string) (json.RawMessage, error) {
	d.note("create " + name + " " + dir + " team=" + team)
	return json.RawMessage(`{"id":"ws-made","name":"` + name + `"}`), nil
}
func (dockSource) WorkspaceTemplates(context.Context) ([]source.WorkspaceTemplate, error) {
	return []source.WorkspaceTemplate{{Name: "Old Template"}}, nil
}

type dockRig struct {
	t       *testing.T
	s       *Store
	tt      *ui.Tester
	updates chan func()
}

func newDockRig(t *testing.T, src *m17Fake, w, h int) (*dockRig, func()) {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second*testSlow)
	updates := make(chan func(), 256)
	s := &Store{stop: StopWorkspaces}
	var _ source.RoleBook = dockSource{}
	s.Run(ctx, dockSource{src}, func(fn func()) { updates <- fn })
	r := &dockRig{t: t, s: s, tt: ui.NewTester(s.View, w, h), updates: updates}
	r.settle()
	return r, cancel
}

func (r *dockRig) settle() {
	deadline := time.Now().Add(5 * time.Second * testSlow)
	for time.Now().Before(deadline) {
		select {
		case fn := <-r.updates:
			fn()
		case <-time.After(20 * time.Millisecond):
			if len(r.s.Machines) > 1 && r.s.Machines[0].Snapshot != nil && len(r.updates) == 0 {
				for i := 0; i < 3; i++ {
					r.tt.Frame()
					for len(r.updates) > 0 {
						(<-r.updates)()
					}
				}
				return
			}
		}
	}
}

// The devices and workspaces stops are gone: the app opens on the crew with
// the dock at its left, every machine's workspaces in it, and the roles on a
// line over the crew. A press on a row opens that workspace's crew; another
// machine's row goes into it; the dock hides to an edge and comes back.
func TestAgentsDockReplacesDevicesAndWorkspaces(t *testing.T) {
	withDock(t)
	r, cancel := newDockRig(t, newM17Fake(t), 1400, 900)
	defer cancel()
	s, tt := r.s, r.tt
	if s.stop != StopAgents {
		t.Fatalf("the app opened on %v, not the crew", s.stop)
	}
	if tt.HasText("WORKSPACES") || tt.HasText("DEVICES") {
		t.Fatalf("the bar still has a devices or workspaces stop: %q", tt.Texts())
	}
	for _, want := range []string{"Workspace Release Room on Studio Mac", "Workspace Docs Site on Studio Mac", "Workspace Nightly Builds on Build Server"} {
		if _, ok := tt.Access(want); !ok {
			t.Fatalf("the dock has no row %q", want)
		}
	}
	// The roles' line stays off the Agents page (owner 12-10); the dock is the page's left.
	// The pointer on the dock opens it into the table, and chooses nothing by itself.
	row, ok := tt.Access("Workspace Docs Site on Studio Mac")
	if !ok {
		t.Fatal("no Docs Site row")
	}
	tt.Move(row.Bounds.X+row.Bounds.W/2, row.Bounds.Y+row.Bounds.H/2)
	r.settle()
	tt.Advance(time.Second)
	r.settle()
	if !s.adock.hot || !tt.HasText("THIS DEVICE") {
		t.Fatalf("the pointer on the dock did not open it into the table")
	}
	if w := s.openWorkspace(); w != nil && w.Name == "Docs Site" {
		t.Fatalf("resting on Docs Site chose it: switching is a press (owner 12-09)")
	}
	// A press on a row of this machine opens its crew.
	if err := tt.Click("Workspace Docs Site on Studio Mac"); err != nil {
		t.Fatal(err)
	}
	r.settle()
	if w := s.openWorkspace(); w == nil || w.Name != "Docs Site" {
		t.Fatalf("a press on Docs Site did not open its crew")
	}
	// A press on another machine's row goes into that machine.
	entered := ""
	s.OpenMachine = func(id string) { entered = id }
	nb, ok := tt.Access("Workspace Nightly Builds on Build Server")
	if !ok {
		t.Fatal("no Nightly Builds row")
	}
	// On its square: a press folds the dock back to its column, so the table's middle is paper after it.
	tt.ClickAt(nb.Bounds.X+12+dockIcon/2, nb.Bounds.Y+nb.Bounds.H/2)
	r.settle()
	if entered == "" && s.p6.guest == nil {
		t.Fatalf("a press on Build Server's row did not go into it")
	}
	s.p6.guest = nil
	tt.Move(900, 500)
	r.settle()
	// The workspaces stop's way (the header's machine, the old stops) opens the dock instead.
	s.goStop(StopDevices)
	r.settle()
	if s.stop != StopAgents || !s.adock.open {
		t.Fatalf("the devices stop's way: stop %v, dock open %v", s.stop, s.adock.open)
	}
	if !tt.HasText("THIS DEVICE") {
		t.Fatalf("the opened dock shows no table: %q", tt.Texts())
	}
	// Hidden, the dock leaves the crew its room and an edge that brings it back.
	if err := tt.Click("Hide the dock"); err != nil {
		t.Fatal(err)
	}
	r.settle()
	if _, ok := tt.Access("Show the dock"); !ok || s.dockReserve(1400) != 0 {
		t.Fatalf("hidden: no edge, or the crew still makes room")
	}
	if err := tt.Click("Show the dock"); err != nil {
		t.Fatal(err)
	}
	r.settle()
	if !s.adock.open {
		t.Fatalf("the edge did not bring the dock out")
	}
}

// A phone has its dock, tucked at the edge: it opens on a tap and chooses on a tap
// (no pointer to rest).
func TestAgentsDockOnAPhone(t *testing.T) {
	withDock(t)
	r, cancel := newDockRig(t, newM17Fake(t), 390, 844)
	defer cancel()
	s, tt := r.s, r.tt
	// A phone's way into the dock is the bar's device step (no tab at its edge).
	if err := tt.Click(s.machineName()); err != nil {
		t.Fatal(err)
	}
	r.settle()
	if err := tt.Click("Workspace Docs Site on Studio Mac"); err != nil {
		t.Fatal(err)
	}
	r.settle()
	if w := s.openWorkspace(); w == nil || w.Name != "Docs Site" || s.adock.open {
		t.Fatalf("a tap on Docs Site did not choose it and close the dock")
	}
}

// On a short phone the opened dock ends above the composer and scrolls inside, so its
// last rows are never under the box (owner 12-20, S24 screenshot).
func TestAgentsDockEndsAboveTheComposer(t *testing.T) {
	withDock(t)
	const w, h = 390, 420
	r, cancel := newDockRig(t, newM17Fake(t), w, h)
	defer cancel()
	s, tt := r.s, r.tt
	if err := tt.Click(s.machineName()); err != nil {
		t.Fatal(err)
	}
	r.settle()
	panel, ok := tt.Access("Machines and workspaces")
	if !ok {
		t.Fatal("the dock did not open")
	}
	if bottom, limit := panel.Bounds.Y+panel.Bounds.H, float32(h)-chatFoot(w); bottom > limit+0.5 {
		t.Fatalf("the dock ends at %.0f, under the composer (which starts at %.0f)", bottom, limit)
	}
}

// Put away, the dock comes back under the pointer and stays out while the
// pointer is on it (owner 12-09, video: hidden, it never came back: the dock
// that came out had no hover of its own yet and went at once).
func TestAgentsDockComesBackFromItsEdge(t *testing.T) {
	withDock(t)
	r, cancel := newDockRig(t, newM17Fake(t), 1400, 900)
	defer cancel()
	s, tt := r.s, r.tt
	s.adock.hidden = true
	r.settle()
	edge, ok := tt.Access("Show the dock")
	if !ok || tt.HasText("THIS DEVICE") {
		t.Fatalf("hidden: no edge, or the table still shows")
	}
	tt.Move(edge.Bounds.X+6, edge.Bounds.Y+edge.Bounds.H/2)
	for i := 0; i < 4; i++ {
		r.settle()
	}
	if !tt.HasText("THIS DEVICE") {
		t.Fatalf("the pointer on the edge did not bring the dock out (or it went again)")
	}
	// Into the dock from the edge: it stays out.
	row, _ := tt.Access("Workspace Docs Site on Studio Mac")
	tt.Move(row.Bounds.X+row.Bounds.W/2, row.Bounds.Y+row.Bounds.H/2)
	for i := 0; i < 4; i++ {
		r.settle()
	}
	if !tt.HasText("THIS DEVICE") {
		t.Fatalf("the dock went while the pointer was on it")
	}
	// Away from both: it goes back to its edge, once the linger is over (not at once).
	tt.Move(900, 500)
	r.settle()
	if !tt.HasText("THIS DEVICE") {
		t.Fatalf("the dock folded the instant the pointer left: a lost hover would flicker it")
	}
	tt.Advance(dockLinger + 50*time.Millisecond)
	for i := 0; i < 4; i++ {
		r.settle()
	}
	if tt.HasText("THIS DEVICE") {
		t.Fatalf("the dock stayed out after the pointer left it")
	}
	// A press on the edge opens it.
	tt.ClickAt(edge.Bounds.X+6, edge.Bounds.Y+edge.Bounds.H/2)
	r.settle()
	if !s.adock.open || !tt.HasText("THIS DEVICE") {
		t.Fatalf("a press on the edge did not open the dock")
	}
}

// Inside another machine the window's dock stands over it: every machine, the
// one entered marked, and this one's line the way back (owner 12-09: in a
// sandbox there was no way out).
func TestAgentsDockLeadsOutOfAnEnteredMachine(t *testing.T) {
	withDock(t)
	r, cancel := newDockRig(t, newM17Fake(t), 1400, 900)
	defer cancel()
	s, tt := r.s, r.tt
	var other string
	for _, m := range s.Machines {
		if !m.Local && m.Online {
			other = m.ID
		}
	}
	s.enterMachine(other)
	s.adock.open = true
	r.settle()
	if s.p6.guest == nil {
		t.Fatal("no machine entered")
	}
	if !tt.HasText("YOU ARE HERE") || !tt.HasText("THIS DEVICE") && !tt.HasText("Studio Mac") {
		t.Fatalf("the dock over the machine does not show every machine: %q", tt.Texts())
	}
	if err := tt.Click("Back to Studio Mac"); err != nil {
		t.Fatal(err)
	}
	r.settle()
	if s.p6.guest != nil {
		t.Fatalf("this machine's line did not lead back")
	}
}

// ＋ ROOM is New workspace and New device as one (owner 12-09), made in the
// dock: a folder on this machine by default, its name and folder and CREATE
// ROOM; no templates; the device sources under it; the header's New device
// opens the same page.
func TestAgentsDockMakesARoom(t *testing.T) {
	withDock(t)
	src := newM17Fake(t)
	r, cancel := newDockRig(t, src, 1400, 900)
	defer cancel()
	s, tt := r.s, r.tt
	if err := tt.Click("New room"); err != nil {
		t.Fatal(err)
	}
	r.settle()
	for _, want := range []string{"NEW ROOM", "WORKSPACE", "On Studio Mac", "Create room", "COMPUTE DEVICES", "CONTROL DEVICES"} {
		if !tt.HasText(want) && !tt.HasText(strings.ToUpper(want)) {
			t.Fatalf("the room page has no %q: %q", want, tt.Texts())
		}
	}
	if tt.HasText("Old Template") || tt.HasText("Empty workspace") {
		t.Fatalf("templates are still offered")
	}
	if s.creating == nil {
		t.Fatal("no folder form on this machine")
	}
	if err := tt.Click("Room name"); err != nil {
		t.Fatal(err)
	}
	tt.Type("Launch")
	r.settle()
	if err := tt.Click("Create room"); err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 5; i++ {
		r.settle()
	}
	made := ""
	for _, call := range src.seen() {
		if strings.HasPrefix(call, "create ") {
			made = call
		}
	}
	if made != "create Launch ~/rooms team=" {
		t.Fatalf("the room was not made as a plain workspace: %q", made)
	}
	if s.adock.room != nil || s.creating != nil {
		t.Fatalf("the room page stayed after the room was made")
	}
	// The header's New device (or a tile's) opens the room page on its source.
	s.openNewDevice()
	r.settle()
	if s.adock.room == nil || s.adock.room.where == roomHere {
		t.Fatalf("New device from elsewhere did not open the room page on a device: %+v", s.adock.room)
	}
	if !tt.HasText("A computer") || !tt.HasText("A phone") {
		t.Fatalf("the device sources are not on the room page: %q", tt.Texts())
	}
	if err := tt.Click("Back to the machines"); err != nil {
		t.Fatal(err)
	}
	r.settle()
	if s.adock.room != nil || s.teams.device != nil {
		t.Fatalf("back did not leave the room page")
	}
}

// crowdDockWorkspaces gives this machine eight workspaces, as the owner's Mac has.
func crowdDockWorkspaces(src *m17Fake) {
	snap := src.fx.Machines[0].Snapshot
	base := snap.Workspaces[0]
	for i, n := range []string{"Cookrew Dev", "GOAT Team", "Playground", "Baymax Home", "Portfolio", "Dots Crafts"} {
		ws := base
		ws.ID, ws.Name = fmt.Sprintf("crowd-ws-%d", i), n
		ws.Agents = append([]FleetAgent(nil), base.Agents[:1+i%len(base.Agents)]...)
		for j := range ws.Agents {
			ws.Agents[j].ID = fmt.Sprintf("%s-%d", ws.ID, j)
		}
		snap.Workspaces = append(snap.Workspaces, ws)
	}
}

// The package's tests draw the window as it was before the dock (the devices
// and workspaces stops, the roles rail, the sheets): their pictures and flows
// keep that covered, as the console still draws it. The dock's own tests turn
// it on (withDock).
func init() { agentsDockOn = false }

// withDock draws the window with the dock, as the app ships.
func withDock(t *testing.T) {
	t.Helper()
	agentsDockOn = true
	t.Cleanup(func() { agentsDockOn = false })
}

// The room's devices fall in two groups: compute runs agents, control drives the crew.
func TestRoomDeviceGroups(t *testing.T) {
	ids := func(ss []newSource) string {
		var out []string
		for _, s := range ss {
			out = append(out, s.ID)
		}
		return strings.Join(out, ",")
	}
	compute, control := roomDeviceGroups([]newSource{{ID: "cloud"}, {ID: "computer"}, {ID: "phone"}, {ID: "watch"}})
	if ids(compute) != "cloud,computer" || ids(control) != "phone,watch" {
		t.Fatalf("compute %q, control %q", ids(compute), ids(control))
	}
	compute, control = roomDeviceGroups([]newSource{{ID: "cloud"}, {ID: "computer"}, {ID: "phone"}})
	if ids(compute) != "cloud,computer" || ids(control) != "phone" {
		t.Fatalf("no watch: compute %q, control %q", ids(compute), ids(control))
	}
}

// A pair code on the room's page is typed into another page beside the dock: a press there
// does not close the page (which would withdraw the code); once the code has run out it does.
func TestAgentsDockKeepsAPairCodeThroughAPressBeside(t *testing.T) {
	withDock(t)
	src := newM17Fake(t)
	r, cancel := newDockRig(t, src, 1400, 900)
	defer cancel()
	s, tt := r.s, r.tt
	s.openNewDevice()
	r.settle()
	if s.adock.room == nil || s.teams.device == nil {
		t.Fatalf("no room page on a device: %+v", s.adock.room)
	}
	s.adock.open = true
	s.teams.device.pairing = &p5Pairing{kind: "phone", code: "K7QM-3XRA", expiresAt: nowMs() + 5*60*1000, after: "waiting", polling: true}
	r.settle()
	if !s.pairCodeStands() {
		t.Fatal("a good code does not stand")
	}
	if _, ok := tt.Find("Close the dock"); ok {
		t.Fatal("the scrim stands over the page the code is typed into")
	}
	s.dockDismiss()
	r.settle()
	if s.adock.room == nil || s.teams.device == nil || s.teams.device.pairing == nil {
		t.Fatal("a press beside the dock withdrew the pair code")
	}
	s.teams.device.pairing.expiresAt = nowMs() - 1
	r.settle()
	if s.pairCodeStands() {
		t.Fatal("a code that ran out still stands")
	}
	s.dockDismiss()
	r.settle()
	if s.adock.room != nil || s.adock.open {
		t.Fatalf("the dock stayed after its code ran out: %+v open %v", s.adock.room, s.adock.open)
	}
}
