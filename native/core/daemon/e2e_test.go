//go:build !js

package daemon

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"syscall"
	"testing"
	"time"

	"github.com/cookrew/cookrew-app/native/app"
	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

func checkEndpointFlow(t *testing.T, view *ui.Tester, look, gone func(string)) {
	t.Helper()
	const dummyKey = "local-endpoint-test-key"
	endpoint := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != "POST" || r.URL.Path != "/v1/messages" || r.Header.Get("Authorization") != "Bearer "+dummyKey {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		w.WriteHeader(http.StatusOK)
	}))
	defer endpoint.Close()
	click := func(label string) {
		t.Helper()
		if err := view.Click(label); err != nil {
			t.Fatal(err)
		}
		view.Frame()
	}
	typeIn := func(label, value string) {
		t.Helper()
		field, ok := view.AccessByRole(ui.RoleTextField, label)
		if !ok {
			t.Fatalf("missing input %q", label)
		}
		view.ClickAt(field.Bounds.X+field.Bounds.W/2, field.Bounds.Y+field.Bounds.H/2)
		view.Type(value)
		view.Frame()
	}
	click("Set up")
	look("Check and save")
	click("Check and save")
	look("Address is empty. Type the service’s address.")
	view.Frame()
	address, ok := view.AccessByRole(ui.RoleTextField, "Address")
	if !ok || !address.Focused {
		t.Fatalf("validation did not focus Address: %+v", address)
	}
	typeIn("Address", endpoint.URL)
	typeIn("Key", dummyKey)
	if field, ok := view.AccessByRole(ui.RoleTextField, "Key"); !ok || !field.Password {
		t.Fatal("endpoint key input is not masked")
	}
	typeIn("Model", "sample-model")
	click("Check and save")
	// The isolated daemon runs without Electron safeStorage, and on macOS main refuses to
	// keep a key it cannot seal: the save reaches main and comes back as the TS words.
	look("That could not be saved. Try again.")
	click("Cancel")
	gone("Check and save")
	look("Use your own endpoint")
}

// shellsOf is the pids of the shells a process holds open: on the direct backend a
// terminal's shell is the daemon's own child (node-pty), with no multiplexer between.
func shellsOf(t *testing.T, parent int) []int {
	t.Helper()
	out, err := exec.Command("ps", "-A", "-o", "pid=,ppid=,comm=").Output()
	if err != nil {
		t.Fatalf("ps: %v", err)
	}
	var pids []int
	for _, line := range strings.Split(string(out), "\n") {
		f := strings.Fields(line)
		if len(f) < 3 {
			continue
		}
		pid, _ := strconv.Atoi(f[0])
		ppid, _ := strconv.Atoi(f[1])
		if ppid == parent && strings.HasSuffix(strings.TrimPrefix(filepath.Base(f[2]), "-"), "sh") {
			pids = append(pids, pid)
		}
	}
	return pids
}

// TestRealCookrewd launches the repository's cookrewd, isolated, and reads
// the workspace over the owner link as the desktop app does.
//
//	npm run daemon:build && COOKREW_NATIVE_E2E=1 go test ./core/daemon -run Real -v
func TestRealCookrewd(t *testing.T) {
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

	opts, err := Isolated(base, repo, 18659)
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
	launched := time.Now()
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
	original, err := owner.Workspaces(ctx)
	if err != nil {
		t.Fatal(err)
	}
	var before app.WorkspaceList
	if err := json.Unmarshal(original, &before); err != nil || len(before.Workspaces) != 1 {
		t.Fatalf("initial list: %s (%v)", original, err)
	}
	name := before.Workspaces[0].Name
	dir := filepath.Join(base, "sample")
	if err := os.Mkdir(dir, 0o700); err != nil {
		t.Fatal(err)
	}
	if _, err := d.Link.Invoke(ctx, "workspace:create", "Parity sample", dir); err != nil {
		t.Fatal(err)
	}
	var scout app.Card
	createdScout, err := d.Link.Invoke(ctx, "terminal:create", map[string]string{"name": "Board scout", "preset": "Shell", "command": ""})
	if err != nil {
		t.Fatal(err)
	}
	scoutJSON, _ := json.Marshal(createdScout)
	if err := json.Unmarshal(scoutJSON, &scout); err != nil || scout.ID == "" {
		t.Fatalf("scout card: %s (%v)", createdScout, err)
	}
	// The live view's history and the record's push are the daemon's to answer over the
	// owner link (FEATURE-GAPS A5, A4): pty:seed for a shell on the direct backend has no
	// history to give (false, not "no handler"); the latest watch is taken and let go.
	if ok, err := owner.Seed(ctx, scout.ID, "", "e2e-seed-1", 100); err != nil || ok {
		t.Fatalf("pty:seed on a direct shell: %v, %v", ok, err)
	}
	for _, ch := range []string{"trace:latest-watch", "trace:latest-unwatch"} {
		if _, err := d.Link.Invoke(ctx, ch, scout.ID); err != nil {
			t.Fatalf("%s: %v", ch, err)
		}
	}
	var shells []int
	for deadline := time.Now().Add(10 * time.Second); len(shells) == 0; time.Sleep(100 * time.Millisecond) {
		if shells = shellsOf(t, d.cmd.Process.Pid); len(shells) == 0 && time.Now().After(deadline) {
			t.Fatal("the scout's shell is not the daemon's child")
		}
	}
	if _, err := owner.SwitchWorkspace(ctx, before.ActiveID); err != nil {
		t.Fatal(err)
	}
	switched := time.Now()
	// Nobody looks at Parity sample from here: the session drain releases it 15–20 s on
	// (session-drain.ts), and the liveness sweep runs 30 s after boot. The scout, a shell on
	// the isolated daemon's direct backend, must outlive both (pty.ts · detachWorkspace keeps
	// a direct session, as detach does): the board below finds it, and opens it, only active.
	drained := switched.Add(22 * time.Second)
	if swept := launched.Add(35 * time.Second); swept.After(drained) {
		drained = swept
	}

	store := &app.Store{}
	updates := make(chan func(), 32)
	store.Run(ctx, owner, func(fn func()) {
		select {
		case updates <- fn:
		case <-ctx.Done():
		}
	})
	wait := func(ready func() bool) {
		t.Helper()
		for !ready() {
			select {
			case update := <-updates:
				update()
			case <-ctx.Done():
				t.Fatalf("view did not settle: %s", store.Err)
			}
		}
	}
	// The fleet feed seats both workspaces; the view opens on the tiles.
	wait(func() bool {
		return store.Workspace != nil && len(store.List.Workspaces) == 2 && store.Machines != nil &&
			store.Machines[0].Snapshot != nil && len(store.Machines[0].Snapshot.Workspaces) == 2
	})
	// A fresh daemon opens on the first run: its check of this computer, then the first task.
	stage, err := owner.FirstRunRead(ctx)
	if err != nil {
		t.Fatal(err)
	}
	t.Logf("first run opens at %q", stage)
	if stage == "preflight" || stage == "task" {
		fr := ui.NewTester(store.View, 1180, 2600) // cover all preflight sections in this integration test
		look := func(text string) {
			t.Helper()
			deadline := time.After(30 * time.Second)
			for !fr.HasText(text) {
				select {
				case update := <-updates:
					update()
				case <-time.After(50 * time.Millisecond):
				case <-deadline:
					t.Fatalf("first run: no %q in %q", text, fr.Texts())
				}
				fr.Frame()
			}
		}
		gone := func(text string) {
			t.Helper()
			deadline := time.After(30 * time.Second)
			for fr.HasText(text) {
				select {
				case update := <-updates:
					update()
				case <-time.After(50 * time.Millisecond):
				case <-deadline:
					t.Fatalf("first run: %q stays", text)
				}
				fr.Frame()
			}
		}
		if stage == "preflight" {
			look("Let’s check this computer")
			look("Connect an AI account")
			look("Your computers")
			look("Use your own endpoint")
			checkEndpointFlow(t, fr, look, gone)
			look("Check again")
			gone("Checking…")
			if err := fr.Click("Continue"); err != nil {
				t.Logf("continue: %v; texts %q", err, fr.Texts())
			}
			if fr.HasText("Skip for now") {
				if err := fr.Click("Skip for now"); err != nil {
					t.Fatal(err)
				}
			}
		}
		look("What should your agent do?")
		// Look around first: the canvas, with the way back to the first task.
		if err := fr.Click("Look around first"); err != nil {
			t.Fatal(err)
		}
		gone("What should your agent do?")
		if err := fr.Click("Back to getting started"); err != nil {
			t.Fatal(err)
		}
		look("What should your agent do?")
		if err := fr.Click("Look around first"); err != nil {
			t.Fatal(err)
		}
		gone("What should your agent do?")
	}
	if store.Workspace.Name != name {
		t.Fatalf("opened on %q, want %q", store.Workspace.Name, name)
	}
	view := ui.NewTester(store.View, 1180, 760)
	// A toast stands over the ⋯ menu's top rows while one shows (agent-roster.css: 120 over 60),
	// as in the renderer: the menu is used with the column clear.
	clearToasts := func() {
		for i := 0; i < 8; i++ {
			if err := view.Click("Dismiss"); err != nil {
				return
			}
			view.Frame()
		}
	}
	if !view.HasText("Parity sample") || !view.HasText(name) {
		t.Fatalf("tiles: %q", view.Texts())
	}
	for time.Now().Before(drained) {
		select {
		case update := <-updates:
			update()
		case <-time.After(100 * time.Millisecond):
		}
		view.Frame()
	}
	for _, pid := range shells {
		if syscall.Kill(pid, 0) != nil {
			t.Fatalf("the scout's shell (pid %d) did not outlive Parity sample's drain", pid)
		}
	}
	// The normal header entry reads the global roster before the destination canvas is loaded.
	if err := view.Click("Search the board"); err != nil {
		t.Fatal(err)
	}
	view.Type("Board scout")
	// The board opens on the loaded workspace (agent-facets.ts · defaultFilter, owner ruling
	// 2026-09-06) and searches what that shows: the scout, in Parity sample, is one CLEAR away.
	view.Frame()
	if err := view.Click("CLEAR"); err != nil {
		t.Fatalf("%v: %q", err, view.Texts())
	}
	settle := func(what string, ready func() bool) {
		t.Helper()
		deadline := time.After(30 * time.Second)
		for view.Frame(); !ready(); view.Frame() {
			select {
			case update := <-updates:
				update()
			case <-time.After(50 * time.Millisecond):
			case <-deadline:
				t.Fatalf("%s: err %q, workspace %v, texts %q", what, store.Err, store.Workspace != nil && store.Workspace.Name != "", view.Texts())
			}
		}
	}
	// The scout row: its harness chip (AgentRow.tsx's cr-chip) is only drawn once the roster has answered,
	// in caps (.cr-chip's text-transform; p7Chip draws Caps and carries no label).
	settle("the roster row", func() bool {
		return view.HasText("Board scout") && view.HasText("SHELL")
	})
	if err := view.Click("Board scout"); err != nil {
		t.Fatal(err)
	}
	settle("the scout's card", func() bool {
		return store.Workspace != nil && store.Workspace.Name == "Parity sample" && view.HasText("Board scout's card") && store.List.ActiveID != before.ActiveID
	})
	// A press outside the card closes it, as on the crew.
	view.ClickAt(20, 300)
	view.Frame()
	// The zoom walks between its stops on the wall clock (m15_tween.go), asking for frames until
	// it rests. The dock is pressed at rest: pressed mid-walk, "workspaces" was lost in 2 of 10
	// fast runs (the stage stayed on the crew, and the same press again worked), and in none of
	// 10 pressed at rest. Suspected: the walk's m15-next box, drawn before the dock only while
	// moving (view.go), shifts the dock under a press whose release lands after the walk ends.
	rest := func() {
		t.Helper()
		deadline := time.Now().Add(5 * time.Second)
		for view.Frame(); view.FramePending(); view.Frame() {
			if time.Now().After(deadline) {
				t.Fatalf("the stage never rests: %q", view.Texts())
			}
			time.Sleep(16 * time.Millisecond)
		}
	}
	// toTiles goes to the workspaces from the dock, and through one tile's door once it shows.
	toTiles := func(door string) {
		t.Helper()
		rest()
		if err := view.Click("workspaces"); err != nil {
			t.Fatal(err)
		}
		poll := time.After(10 * time.Second)
		for view.Frame(); ; view.Frame() {
			if _, ok := view.Find(door); ok {
				if err := view.Click(door); err != nil {
					t.Fatal(err)
				}
				return
			}
			select {
			case update := <-updates:
				update()
			case <-time.After(50 * time.Millisecond):
			case <-poll:
				t.Fatalf("no %q: %q", door, view.Texts())
			}
		}
	}
	// A tile's agents door brings its workspace to the front (the desktop's focus) and opens its crew.
	toTiles("Open Parity sample agents")
	wait(func() bool {
		return store.Workspace != nil && store.Workspace.Name == "Parity sample" && store.List.ActiveID != before.ActiveID
	})
	view = ui.NewTester(store.View, 1180, 760)
	if !view.HasText("PARITY SAMPLE") {
		t.Fatalf("crew: %q", view.Texts())
	}
	// Back to the tiles from the dock, and into the first workspace. Its tile has no
	// artifacts door: a workspace with nothing in it offers none (WorkspaceTile.tsx ·
	// itemsDoor), and since the tile's fan (29bd36ad) the native one is the same —
	// before, its folder opened an empty artifacts stop. So through its agents door.
	toTiles("Open " + name + " agents")
	wait(func() bool { return store.Workspace != nil && store.Workspace.Name == name })
	if store.List.ActiveID != before.ActiveID {
		t.Fatalf("active workspace after back: %q", store.List.ActiveID)
	}

	rest()
	if err := view.Click("workspaces"); err != nil {
		t.Fatal(err)
	}
	if err := view.Click("New workspace"); err != nil {
		t.Fatal(err)
	}
	if err := view.Click("Workspace name"); err != nil {
		t.Fatal(err)
	}
	view.Type("Created from MyGo")
	if err := view.Click("Folder path"); err != nil {
		t.Fatal(err)
	}
	createdDir := filepath.Join(base, "created")
	if err := os.Mkdir(createdDir, 0o700); err != nil {
		t.Fatal(err)
	}
	view.Type(createdDir)
	view.Key(0, ui.KeyEnter)
	wait(func() bool {
		view.Frame()
		return store.Workspace != nil && store.Workspace.Name == "Created from MyGo" && view.HasText("CREATED FROM MYGO")
	})
	if len(store.List.Workspaces) != 3 {
		t.Fatalf("created workspace list: %+v", store.List)
	}
	// The wall opens on the previous workspace (openingPick); ← is the live one.
	if err := view.Click("More"); err != nil {
		t.Fatal(err)
	}
	clearToasts()
	clearToasts()
	if err := view.Click("Workspaces…"); err != nil {
		t.Fatal(err)
	}
	view.Key(0, ui.KeyLeft)
	view.Frame()
	for _, label := range []string{"Rename…", "Workspace name"} {
		if err := view.Click(label); err != nil {
			t.Fatal(err)
		}
	}
	view.Key(ui.Super, ui.KeyA)
	view.Type("Renamed in MyGo")
	for _, label := range []string{"Icon 🚀", "Save"} {
		if err := view.Click(label); err != nil {
			t.Fatal(err)
		}
	}
	wait(func() bool {
		view.Frame()
		return view.HasText("🚀 RENAMED IN MYGO") && !view.HasText("RENAME WORKSPACE")
	})
	if err := view.Click("Back"); err != nil {
		t.Fatal(err)
	}
	if !view.HasText("RENAMED IN MYGO") {
		t.Fatalf("renamed workspace: %q", view.Texts())
	}

	// The directories panel: a brief, and a second directory (the console's path field; no picker in tests).
	// The wall opens on the previous workspace (openingPick); ← is the live one.
	if err := view.Click("More"); err != nil {
		t.Fatal(err)
	}
	clearToasts()
	clearToasts()
	if err := view.Click("Workspaces…"); err != nil {
		t.Fatal(err)
	}
	view.Key(0, ui.KeyLeft)
	view.Frame()
	for _, label := range []string{"Directories", "Workspace brief"} {
		if err := view.Click(label); err != nil {
			t.Fatal(err)
		}
	}
	view.Type("Ports the app to MyGo")
	view.Frame()
	view.Key(0, ui.KeyEnter)
	wait(func() bool {
		view.Frame()
		for _, ws := range store.List.Workspaces {
			if ws.Brief == "Ports the app to MyGo" {
				return true
			}
		}
		return false
	})
	// The save is done when its own answer lands, after the feed's: let the updates go quiet.
	for quiet := false; !quiet; {
		select {
		case update := <-updates:
			update()
		case <-time.After(500 * time.Millisecond):
			quiet = true
		}
	}
	extra := filepath.Join(base, "extra")
	if err := os.Mkdir(extra, 0o700); err != nil {
		t.Fatal(err)
	}
	view.Frame() // the field was drawn disabled while the brief saved
	if err := view.Click("Directory path"); err != nil {
		t.Fatal(err)
	}
	view.Type(extra)
	view.Frame()
	view.Key(0, ui.KeyEnter)
	deadline := time.After(15 * time.Second)
	for added := false; !added; {
		select {
		case update := <-updates:
			update()
		case <-time.After(50 * time.Millisecond):
		case <-deadline:
			t.Fatalf("directory add: list %+v texts %q", store.List.Workspaces, view.Texts())
		}
		view.Frame()
		for _, ws := range store.List.Workspaces {
			if ws.Name == "Renamed in MyGo" && ws.Brief == "Ports the app to MyGo" && len(ws.Dirs) == 2 && view.HasText("2 directories · 0 agents") {
				added = true
			}
		}
	}

	// poll is wait that also looks again on a timer: a frame can change the view with no update.
	poll := func(what string, ready func() bool) {
		t.Helper()
		deadline := time.After(20 * time.Second)
		for {
			view.Frame()
			if ready() {
				return
			}
			select {
			case update := <-updates:
				update()
			case <-time.After(50 * time.Millisecond):
			case <-deadline:
				t.Fatalf("%s: %q", what, view.Texts())
			}
		}
	}
	// Removing the live workspace: the sheet says what goes, the app leaves it for another first.
	// Done is disabled until the add's own answer lands, which can come after the list's event.
	poll("the panel closes", func() bool { view.Click("Done"); view.Frame(); return !view.HasText("DONE") })
	// The wall opens on the previous workspace (openingPick); ← is the live one.
	if err := view.Click("More"); err != nil {
		t.Fatal(err)
	}
	clearToasts()
	clearToasts()
	if err := view.Click("Workspaces…"); err != nil {
		t.Fatal(err)
	}
	view.Key(0, ui.KeyLeft)
	view.Frame()
	for _, label := range []string{"Remove…"} {
		if err := view.Click(label); err != nil {
			t.Fatal(err)
		}
	}
	poll("the plan", func() bool { return view.HasText("No agents to stop.") })
	if err := view.Click("Remove"); err != nil {
		t.Fatal(err)
	}
	poll("the removal", func() bool {
		return len(store.List.Workspaces) == 2 && store.Workspace != nil && store.Workspace.Name != "Renamed in MyGo"
	})

	// The account (M01), read over the owner link. An isolated daemon has no
	// account and its registry is a closed port, so nothing here can reach a real one.
	status, err := owner.AccountStatus(ctx)
	if err != nil {
		t.Fatalf("account:status: %v", err)
	}
	if status.Username != "" || status.Locked {
		t.Fatalf("an isolated daemon has an account: %+v", status)
	}
	t.Logf("account:status %+v", status)
	if raw, err := owner.AccountCall(ctx, "requests"); err != nil || !json.Valid(raw) || !bytes.Contains(raw, []byte(`"pending"`)) {
		t.Fatalf("account:requests: %s (%v)", raw, err)
	}
	// Seats are wired before any account: an empty surface, not a refusal.
	if raw, err := owner.AccountCall(ctx, "seats"); err != nil || !bytes.Contains(raw, []byte(`"serving":[]`)) || !bytes.Contains(raw, []byte(`"held":[]`)) {
		t.Fatalf("account:seats with no account: %s (%v)", raw, err)
	}
	if raw, err := owner.AccountCall(ctx, "check", "some-name"); err != nil || string(raw) != `"unknown"` {
		t.Fatalf("account:check against a closed registry: %s (%v)", raw, err)
	}
	// The avatar is the one door: no account wears the dashed "?" and its sentence.
	const noAccount = "Sign in — or create an account. Serve teams and reach this Mac from anywhere. Everything here works without one."
	poll("the wall closes", func() bool {
		if view.HasText("REMOVING…") {
			return false
		}
		if view.HasText("PICK ·") {
			view.Key(0, ui.KeyEscape)
			return false
		}
		return true
	})
	poll("the avatar", func() bool { return view.HasText("?") })
	if err := view.Click(noAccount); err != nil {
		t.Fatalf("avatar: %v; %q", err, view.Texts())
	}
	poll("the account sheet", func() bool {
		return view.HasText("Your Cookrew account") && view.HasText("SIGN IN") && view.HasText("CREATE ACCOUNT")
	})
	if err := view.Click("CREATE ACCOUNT"); err != nil {
		t.Fatal(err)
	}
	poll("the create side", func() bool {
		return view.HasText("Your browser opens the Cookrew sign-in page to choose your name and how you sign in.")
	})
	if err := view.Click("NOT NOW"); err != nil {
		t.Fatal(err)
	}
	poll("the sheet closes", func() bool { return !view.HasText("Your Cookrew account") })
	// Launch settings over the owner link: a draft, discarded, then saved into the isolated HOME.
	poll("the remove sheet closes", func() bool { return !view.HasText("REMOVING…") && !view.HasText("Remove workspace") })
	// The wall's hint, drawn as its keys (WallHUD): PICK · is the wall's alone.
	for view.HasText("PICK ·") {
		view.Key(0, ui.KeyEscape)
		view.Frame()
	}
	view = ui.NewTester(store.View, 1180, 2400)
	view.Frame()
	if err := view.Click("More"); err != nil {
		t.Fatalf("%v: %q", err, view.Texts())
	}
	clearToasts()
	view.Frame()
	if err := view.Click("Launch settings"); err != nil {
		t.Fatal(err)
	}
	poll("launch settings", func() bool {
		return view.HasText("Terminal host") && view.HasText("Use Magpie") && view.HasText("DEVICES")
	})
	if err := view.Click("Run workspaces independently"); err != nil {
		t.Fatal(err)
	}
	poll("the draft", func() bool { return view.HasText("1 change") })
	if err := view.Click("Discard"); err != nil {
		t.Fatal(err)
	}
	poll("discarded", func() bool { return !view.HasText("1 change") })
	if err := view.Click("Run workspaces independently"); err != nil {
		t.Fatal(err)
	}
	view.Frame()
	if err := view.Click("Save"); err != nil {
		t.Fatal(err)
	}
	poll("saved", func() bool { return view.HasText("Saved. Restart Cookrew to use these.") })
	saved, err := d.Link.Invoke(ctx, "launch-settings:status")
	if err != nil {
		t.Fatal(err)
	}
	if values, _ := saved.(map[string]any)["values"].(map[string]any); values == nil || values["multiInstance"] != false {
		t.Fatalf("main kept %v", saved)
	}
	view.Key(0, ui.KeyEscape)
	view.Frame()
	// Routing draws Share with my devices from route:share-list.
	for _, label := range []string{"More", "Routing"} {
		if err := view.Click(label); err != nil {
			t.Fatal(err)
		}
		view.Frame()
	}
	poll("share", func() bool { return view.HasText("SHARE WITH MY DEVICES") })
}
