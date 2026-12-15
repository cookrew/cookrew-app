package app

import (
	"encoding/json"
	"image"
	"os"
	"path/filepath"

	"github.com/egoist/mygo/ui"
	"testing"
	"time"
)

// P6's sheets (artifact/ArtifactSheet.tsx, artifact/FilesSheet.tsx) against
// parity/ref/p6-art-*.png and p6-files-*.png, from native/parity/ref-p6b.mjs.
//
//	go test ./app -run P6SheetsParity -v
func TestP6SheetsParity(t *testing.T) {
	desk := image.Rect(110, 16, 1070, 744) // the panel: min(960) × min(900), 16 in
	file := artifactPayload{Kind: "file", Name: "build-log.zip", Mime: "application/zip"}
	sheet := func(a *artifactSheet) func(s *Store) {
		return func(s *Store) { s.teams.artifact = a }
	}
	for _, tc := range []struct {
		name  string
		phone bool
		open  func(s *Store)
	}{
		{"art-loading", false, sheet(&artifactSheet{title: "build-log.zip", phase: "loading"})},
		{"art-save", false, sheet(&artifactSheet{title: "build-log.zip", phase: "ready", payload: file})},
		{"art-saved", false, sheet(&artifactSheet{title: "build-log.zip", phase: "ready", payload: file, saved: true})},
		{"art-link", false, sheet(&artifactSheet{title: "build-log.zip", phase: "ready",
			payload: artifactPayload{Kind: "link", Name: "build-log.zip", URL: "https://notes.example/release-notes.html"}})},
		{"art-back", false, sheet(&artifactSheet{title: "build-log.zip", phase: "failed", why: fetchFailed, back: func() {}})},
		{"art-save-phone", true, sheet(&artifactSheet{title: "build-log.zip", phase: "ready", payload: file})},
	} {
		t.Run(tc.name, func(t *testing.T) {
			s, settle := p6Store(t, StopAgents)
			tc.open(s)
			w, h, crop := 1180, 760, desk
			if tc.phone {
				w, h, crop = 390, 844, image.Rect(0, 0, 390, 844)
			}
			p6Draw(t, s, settle, tc.name, w, h, crop, 4.5, 0.06)
		})
	}

	// The Files sheet (FilesSheetView): its roots, a folder with its path, every kind of entry and the
	// truncation's words, an empty folder, a failure with Try again, and the folder on a phone.
	root := fileRoot{Name: "Projects", Path: "/Users/me/Projects"}
	folder := filesLocation{Kind: "folder", Root: &root, Folders: []string{"cookrew", "docs"}}
	entries := []fileEntry{{Name: "release-notes.md", Kind: "file"}, {Name: "assets", Kind: "dir"}, {Name: "agent.sock", Kind: "other"}, {Name: "build-log.zip", Kind: "file"}}
	for _, tc := range []struct {
		name  string
		phone bool
		f     *filesSheet
	}{
		{"files-roots", false, &filesSheet{at: filesLocation{Kind: "roots"}, phase: "roots", roots: []fileRoot{root, {Name: "Downloads", Path: "/Users/me/Downloads"}}}},
		{"files-folder", false, &filesSheet{at: folder, phase: "folder", entries: entries, truncated: true}},
		{"files-empty", false, &filesSheet{at: folder, phase: "folder"}},
		{"files-failed", false, &filesSheet{at: filesLocation{Kind: "roots"}, phase: "failed", why: tsw(filesTSX, "The folders could not be loaded from the computer.")}},
		{"files-folder-phone", true, &filesSheet{at: folder, phase: "folder", entries: entries, truncated: true}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			s, settle := p6Store(t, StopAgents)
			s.teams.files = tc.f
			w, h, crop := 1180, 760, desk
			if tc.phone {
				w, h, crop = 390, 844, image.Rect(0, 0, 390, 844)
			}
			p6Draw(t, s, settle, tc.name, w, h, crop, 4.5, 0.06)
			// The listing's own band, where a whole panel's paper would hide a miss.
			band := image.Rect(111, 66, 1069, 330)
			if tc.phone {
				band = image.Rect(0, 49, 390, 310)
			}
			if tc.name != "files-failed" {
				p6Band(t, tc.name, band)
			}
		})
	}
}

// p6Band checks a band of the picture p6Draw just wrote against its reference,
// on the same budget: a small part read alone, where the panel's plain paper
// would otherwise dilute a miss.
func p6Band(t *testing.T, name string, band image.Rectangle) {
	t.Helper()
	type subImager interface {
		SubImage(image.Rectangle) image.Image
	}
	got, err := readPNG(filepath.Join("..", "parity", "out", "p6-"+name+".png"))
	if err != nil {
		t.Fatal(err)
	}
	parityOnMac(t)
	ref, err := readPNG(filepath.Join("..", "parity", "ref", "p6-"+name+".png"))
	if err != nil {
		t.Fatal(err)
	}
	m, o, _ := compare(got.(subImager).SubImage(band), ref.(subImager).SubImage(band))
	t.Logf("%-16s band %v mean |Δ| %.2f, %.1f%% off", name, band, m, o*100)
	if m > 4.5 || o > 0.06 {
		t.Errorf("%s band %v drifted: mean %.2f, off %.1f%%", name, band, m, o*100)
	}
}

// p6NotLocal opens the crew's first agent in full and takes its card off the
// loaded canvas: what the stage shows while that agent's workspace is not in.
func p6NotLocal(t *testing.T) (*Store, func()) {
	s, settle := p6Store(t, StopAgents)
	ws := s.openWorkspace()
	if ws == nil || len(ws.Agents) == 0 || s.Workspace == nil {
		t.Fatal("no crew or canvas in the fixture")
	}
	id := ws.Agents[0].ID
	s.openFull(id)
	kept := s.Workspace.Nodes[:0:0]
	for _, n := range s.Workspace.Nodes {
		if n.ID != id {
			kept = append(kept, n)
		}
	}
	s.Workspace.Nodes = kept
	return s, settle
}

// TestP6StageWait: the full view's body while its agent is not on the loaded
// canvas (StageTerminal with no local card), against parity/ref/p6-stage-wait.png;
// the box (21,129 1138×524: the sheet's width, owner 12-15, no artifacts column beside it) inside
// its 12 round corners, above the prompt.
func TestP6StageWait(t *testing.T) {
	s, settle := p6NotLocal(t)
	view := ui.NewTester(s.View, 1180, 760)
	view.Frame()
	settle()
	view.Frame()
	if r, ok := view.Find("Stage wait"); !ok || r.X != 21 || r.Y != 129 || r.W != 1138 || r.H != 524 {
		t.Fatalf("the box is at %v (%v), not where its reference was taken", r, ok)
	}
	s2, settle2 := p6NotLocal(t)
	p6Draw(t, s2, settle2, "stage-wait", 1180, 760, image.Rect(29, 137, 951, 480), 4.5, 0.06) // over the dock's waiting card, which is the prompt's
	// No band over its words (owner 12-15): centered in a body 200 wider than the reference's, they stand 100 right.
}

// TestP6WallMap: a live screen's shape (WorkspaceMapView) against
// parity/ref/p6-wall-map.png — the nodes of parity/p6-map-nodes.json in a
// .cr-wsw-glass 400×260 at 200,200, on both sides.
func TestP6WallMap(t *testing.T) {
	raw, err := os.ReadFile(filepath.Join("..", "parity", "p6-map-nodes.json"))
	if err != nil {
		t.Fatal(err)
	}
	var nodes []Card
	if err := json.Unmarshal(raw, &nodes); err != nil {
		t.Fatal(err)
	}
	s, settle := p6Store(t, StopAgents)
	s.Workspace = &Workspace{Name: "Map", Nodes: nodes}
	k := InkOf(s.Skin, false)
	glass := func(c *ui.Context) {
		ui.Box(c).Size(1180, 760).Children(func() {
			ui.Column(c).Absolute().Left(200).Top(200).Size(400, 260).Radius(2).Clip().Background(k.Paper).Children(func() {
				if !s.drawWorkspaceMap(c, k) {
					t.Error("nothing drawn for the map's nodes")
				}
			})
		})
	}
	settle()
	view := ui.NewTester(glass, 1180, 760)
	view.Frame()
	view.Frame()
	got := view.Image()
	out := filepath.Join("..", "parity", "out")
	writePNG(t, filepath.Join(out, "p6-wall-map.png"), got)
	parityOnMac(t)
	ref, err := readPNG(filepath.Join("..", "parity", "ref", "p6-wall-map.png"))
	if err != nil {
		t.Fatal(err)
	}
	type subImager interface {
		SubImage(image.Rectangle) image.Image
	}
	crop := image.Rect(200, 200, 600, 460)
	m, o, diff := compare(got.SubImage(crop), ref.(subImager).SubImage(crop))
	writePNG(t, filepath.Join(out, "p6-wall-map-diff.png"), diff)
	t.Logf("wall-map %v mean |Δ| %.2f, %.1f%% off", crop, m, o*100)
	if m > 4.5 || o > 0.06 {
		t.Errorf("wall-map drifted from the renderer: mean %.2f, off %.1f%%", m, o*100)
	}
}

// TestP6Cables: cableEdge against parity/ref/p6-cables.png — CableEdge mounted
// in a 600×400 svg at 100,100 with the same four cables (ref-p6b.mjs · CABLES).
func TestP6Cables(t *testing.T) {
	cables := []struct {
		sx, sy, tx, ty float64
		hot            bool
	}{{40, 60, 200, 60, false}, {60, 160, 560, 220, false}, {80, 320, 300, 260, true}, {400, 40, 560, 120, false}}
	view := ui.NewTester(func(c *ui.Context) {
		ui.Box(c).Size(1180, 760).Children(func() {
			ui.Box(c).Absolute().Left(100).Top(100).Size(600, 400).Background(ui.RGB(244, 239, 228)).Draw(func(p *ui.Painter, r ui.Rect) {
				for _, cb := range cables {
					cableEdge(p, float64(r.X)+cb.sx, float64(r.Y)+cb.sy, float64(r.X)+cb.tx, float64(r.Y)+cb.ty, cb.hot)
				}
			})
		})
	}, 1180, 760)
	view.Frame()
	got := view.Image()
	out := filepath.Join("..", "parity", "out")
	writePNG(t, filepath.Join(out, "p6-cables.png"), got)
	parityOnMac(t)
	ref, err := readPNG(filepath.Join("..", "parity", "ref", "p6-cables.png"))
	if err != nil {
		t.Fatal(err)
	}
	type subImager interface {
		SubImage(image.Rectangle) image.Image
	}
	// Each cable's own band, where the paper would dilute a miss.
	for _, band := range []image.Rectangle{image.Rect(130, 150, 310, 175), image.Rect(150, 250, 670, 350), image.Rect(170, 350, 410, 430), image.Rect(490, 130, 670, 260)} {
		m, o, _ := compare(got.SubImage(band), ref.(subImager).SubImage(band))
		t.Logf("cables %v mean |Δ| %.2f, %.1f%% off", band, m, o*100)
		if m > 4.5 || o > 0.06 {
			t.Errorf("cable %v drifted from the renderer: mean %.2f, off %.1f%%", band, m, o*100)
		}
	}
}

// TestP6MachineGuest: inside another machine (MachineGuestView, entered from the
// devices stop) against parity/ref/p6-guest-*.png — its page asked for, and
// failed (did-fail-load), on a desk; asked for on a phone. The whole stage under
// the header, and the note's own band.
func TestP6MachineGuest(t *testing.T) {
	for _, tc := range []struct {
		name, state string
		phone       bool
		band        image.Rectangle
	}{
		{"guest-opening", "opening", false, image.Rect(500, 312, 680, 362)},
		{"guest-failed", "failed", false, image.Rect(345, 312, 835, 370)},
		{"guest-opening-phone", "opening", true, image.Rect(105, 344, 285, 394)},
	} {
		t.Run(tc.name, func(t *testing.T) {
			s, settle := p6Store(t, StopDevices)
			s.p6.guest = &p6Guest{id: "0b1d2c3e-4f50-4a61-8b72-9c83d4e5f601", name: "Build Box", state: tc.state}
			s.p7Inside = &p7RemoteRoute{device: "Build Box"}
			w, h := 1180, 760
			if tc.phone {
				w, h = 390, 844
			}
			p6Draw(t, s, settle, tc.name, w, h, image.Rect(0, 49, w, h), 4.5, 0.06)
			p6Band(t, tc.name, tc.band)
			if !tc.phone { // the title line inside it (HeaderRoute, P7's drawing)
				p6Band(t, tc.name, image.Rect(0, 0, w, 49))
			}
		})
	}
}

// TestP6MachineGuestFlow: a press on another machine's frame goes inside it
// here (no console router): Opening, then — no page can be hosted — the
// failure, and Back to devices comes out; Esc leaves too.
func TestP6MachineGuestFlow(t *testing.T) {
	s, settle := p6Store(t, StopDevices)
	var other *Machine
	for i := range s.Machines {
		if !s.Machines[i].Local && s.Machines[i].Online {
			other = &s.Machines[i]
		}
	}
	if other == nil {
		t.Skip("the fixture has no other machine online")
	}
	s.enterMachine(other.ID)
	if g := s.p6.guest; g == nil || g.state != "opening" {
		t.Fatalf("not inside %s: %+v", other.ID, g)
	}
	view := ui.NewTester(s.View, 1180, 760)
	view.Frame()
	if !view.HasText("Opening " + other.nameOf() + "…") {
		t.Fatal("no opening line")
	}
	deadline := time.Now().Add(5 * testSlow * time.Second)
	for s.p6.guest.state != "failed" && time.Now().Before(deadline) {
		time.Sleep(10 * time.Millisecond)
		settle()
	}
	view.Frame()
	if !view.HasText(other.nameOf() + "’s view could not be opened here.") {
		t.Fatal("the failure is not said")
	}
	if err := view.Click("Back to devices"); err != nil {
		t.Fatal(err)
	}
	view.Frame()
	if s.p6.guest != nil || s.p7Inside != nil || s.stop != StopDevices {
		t.Fatalf("still inside, or not on the devices stop (%v)", s.stop)
	}
	// Opened again: Esc leaves.
	s.enterMachine(other.ID)
	view.Frame()
	view.Key(0, ui.KeyEscape)
	view.Frame()
	if s.p6.guest != nil {
		t.Fatal("Esc did not leave the machine")
	}
}

// TestP6GuestOpenParity: inside another machine with its app standing
// (GuestMachine), against parity/ref/p6-guest-open*.png — the renderer's own
// window entered at Build Box, its guest page the same app on the same fixture
// with its title line hidden (body.cr-guest), on that machine's workspaces and
// in its Release Room. Here the guest is a Store on that fixture too.
func TestP6GuestOpenParity(t *testing.T) {
	for _, tc := range []struct {
		name string
		stop Stop
	}{{"guest-open", StopWorkspaces}} { // the Agents stop's reference is the old crew page (owner 12-15: gone)

		t.Run(tc.name, func(t *testing.T) {
			s, settle := p6Store(t, StopDevices)
			st, settleIn := p6Store(t, tc.stop)
			st.p6.guestIn = true
			st.PathRelayed, st.PathMachines, st.PathDesktop = true, true, "Build Box"
			s.p6.guest = &p6Guest{id: "0b1d2c3e-4f50-4a61-8b72-9c83d4e5f601", name: "Build Box", state: "open", st: st}
			s.p7Inside = &p7RemoteRoute{device: "Build Box"}
			both := func() { settle(); settleIn() }
			p6Draw(t, s, both, tc.name, 1180, 760, image.Rect(0, 0, 1180, 760), 4.5, 0.06)
			p6Band(t, tc.name, image.Rect(0, 0, 1180, 49))     // the window's title line, naming where the guest stands
			p6Band(t, tc.name, image.Rect(0, 49, 1180, 700))   // the guest's stage
			p6Band(t, tc.name, image.Rect(340, 700, 840, 750)) // the guest's own bar
		})
	}
}
