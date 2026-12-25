package app

import (
	"context"
	"encoding/json"
	"errors"
	"image/png"
	"os"
	"testing"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// renameSource is the dock's fleet on a source that saves a workspace's name.
type renameSource struct {
	dockSource
	list   *WorkspaceList
	refuse string
}

func (r renameSource) WorkspaceShots(context.Context) (map[string]source.WorkspaceShot, error) {
	return nil, nil
}
func (r renameSource) SetWorkspaceIcon(context.Context, string, string) error { return nil }
func (r renameSource) RenameWorkspace(_ context.Context, id, name string) error {
	r.note("rename " + id + " " + name)
	if r.refuse != "" {
		return errors.New(r.refuse)
	}
	for i := range r.list.Workspaces {
		if r.list.Workspaces[i].ID == id {
			r.list.Workspaces[i].Name = name
		}
	}
	return nil
}
func (r renameSource) Workspaces(context.Context) (json.RawMessage, error) {
	return json.Marshal(r.list)
}

// newRenameRig is the app with the dock, its own machine's workspaces listed as the daemon lists them.
func newRenameRig(t *testing.T, refuse string) (*dockRig, *m17Fake) {
	t.Helper()
	withDock(t)
	fake := newM17Fake(t)
	r, cancel := newDockRig(t, fake, 1400, 900)
	t.Cleanup(cancel)
	list := &WorkspaceList{}
	for _, ws := range r.s.localWorkspaces() {
		list.Workspaces = append(list.Workspaces, WorkspaceMeta{ID: ws.ID, Name: ws.Name, Icon: "🗂"})
	}
	list.ActiveID = r.s.openWorkspace().ID
	r.s.src, r.s.List = renameSource{dockSource{fake}, list, refuse}, *list
	r.settle()
	return r, fake
}

func (r *dockRig) hover(label string) {
	r.t.Helper()
	row, ok := r.tt.Access(label)
	if !ok {
		r.t.Fatalf("no %q: %q", label, r.tt.Texts())
	}
	r.tt.Move(row.Bounds.X+20, row.Bounds.Y+row.Bounds.H/2)
	r.settle()
	r.tt.Advance(time.Second)
	r.settle()
}

func (r *dockRig) click(label string) {
	r.t.Helper()
	if err := r.tt.Click(label); err != nil {
		r.t.Fatal(err)
	}
	r.settle()
}

func (r *dockRig) shoot(name string) {
	dir := os.Getenv("RENAME_SHOTS")
	if dir == "" {
		return
	}
	f, err := os.Create(dir + "/" + name + ".png")
	if err != nil {
		r.t.Fatal(err)
	}
	defer f.Close()
	png.Encode(f, r.tt.Image())
}

// A workspace is renamed from its row in the dock: the sheet stands by itself over the crew,
// not over the old wall, and the new name is on the row once saved. Pressing Rename does not
// also open the workspace.
func TestDockRenamesAWorkspace(t *testing.T) {
	r, fake := newRenameRig(t, "")
	was := r.s.openWorkspace().ID
	docs := ""
	for _, ws := range r.s.localWorkspaces() {
		if ws.Name == "Docs Site" {
			docs = ws.ID
		}
	}
	if docs == "" || docs == was {
		t.Fatalf("Docs Site %q should be a workspace that is not open (%q)", docs, was)
	}
	r.hover("Workspace Docs Site on Studio Mac")
	r.shoot("dock")
	// Two rows offer it: the open one's, and the one under the pointer.
	row, _ := r.tt.Access("Workspace Docs Site on Studio Mac")
	var at *ui.Rect
	n := 0
	for _, a := range r.tt.AccessAll() {
		if a.Name == "Rename" && a.Bounds.H > 20 { // the button, not the word in it
			n++
			if a.Bounds.Y >= row.Bounds.Y && a.Bounds.Y < row.Bounds.Y+row.Bounds.H {
				b := a.Bounds
				at = &b
			}
		}
	}
	if n != 2 || at == nil {
		t.Fatalf("want Rename on the open row and the one under the pointer, got %d (%v)", n, at)
	}
	r.tt.ClickAt(at.X+at.W/2, at.Y+at.H/2)
	r.settle()
	if r.s.wall != nil || r.s.renaming == nil || !r.tt.HasText("RENAME WORKSPACE") {
		t.Fatalf("no rename sheet by itself: wall %v, %q", r.s.wall != nil, r.tt.Texts())
	}
	if r.s.openWorkspace().ID != was {
		t.Fatal("pressing Rename opened the workspace too")
	}
	r.click("Workspace name")
	r.tt.Key(ui.Cmd, ui.KeyA)
	r.tt.Type("Handbook")
	r.shoot("sheet")
	r.click("Save")
	if r.s.renaming != nil {
		t.Fatalf("the sheet stayed: %q", r.s.renaming.problem)
	}
	fake.mu.Lock()
	said := fake.calls[len(fake.calls)-1]
	fake.mu.Unlock()
	if said != "rename "+docs+" Handbook" {
		t.Fatalf("saved %q", said)
	}
	r.hover("Workspace Handbook on Studio Mac")
	r.shoot("renamed")
}

// A refused name is said in the sheet, which stays open; Escape puts it away.
func TestWorkspaceRenameRefusalStays(t *testing.T) {
	r, _ := newRenameRig(t, `Another workspace is already called "Beta".`)
	r.s.openBoardRename()
	r.settle()
	r.click("Workspace name")
	r.tt.Type(" 2")
	r.click("Save")
	if !r.tt.HasText(`Another workspace is already called "Beta".`) {
		t.Fatalf("no refusal said: %q", r.tt.Texts())
	}
	r.tt.Key(0, ui.KeyEscape)
	r.settle()
	if r.s.renaming != nil {
		t.Fatal("Escape kept the sheet")
	}
}

// A machine this window only reads offers no Rename.
func TestDockOffersNoRenameElsewhere(t *testing.T) {
	r, _ := newRenameRig(t, "")
	r.hover("Workspace Nightly Builds on Build Server")
	row, _ := r.tt.Access("Workspace Nightly Builds on Build Server")
	for _, a := range r.tt.AccessAll() {
		if a.Name == "Rename" && a.Bounds.Y >= row.Bounds.Y && a.Bounds.Y < row.Bounds.Y+row.Bounds.H {
			t.Fatal("Rename on a machine this window has not entered")
		}
	}
}

// renamingFar is a machine's source, read as each kind of machine is, that saves names.
type renamingFar struct {
	source.Source
	list *WorkspaceList
	said *[]string
}

func (r renamingFar) WorkspaceShots(context.Context) (map[string]source.WorkspaceShot, error) {
	return nil, nil
}
func (r renamingFar) SetWorkspaceIcon(context.Context, string, string) error { return nil }
func (r renamingFar) RenameWorkspace(_ context.Context, id, name string) error {
	*r.said = append(*r.said, id+" "+name)
	for i := range r.list.Workspaces {
		if r.list.Workspaces[i].ID == id {
			r.list.Workspaces[i].Name = name
		}
	}
	return nil
}
func (r renamingFar) Workspaces(context.Context) (json.RawMessage, error) {
	return json.Marshal(r.list)
}

// The dock's Rename on each kind of machine: this Mac's row and an entered machine's row are
// renamed on the machine they are of, the row wearing the name at once, and Escape in the sheet
// leaves the sheet, not the machine. A room's sandbox is its owner's: its page has no Rename.
func TestDockRenamesOnEverySource(t *testing.T) {
	onEverySource(t, 1440, func(t *testing.T, sw *sourceWorld) {
		withDock(t)
		s, win, tt := sw.s, sw.win, sw.tt
		// The machine of the dock this page is of; an entered one's rows are the window's copy.
		at := 0
		if sw.kind == sourceRemote {
			at = -1
			for i := range win.Machines {
				if m := &win.Machines[i]; !m.Local && m.Snapshot != nil && len(m.Snapshot.Workspaces) > 0 {
					at = i
					break
				}
			}
			if at < 0 {
				t.Fatal("the fixture has no other machine that can be read")
			}
			win.p6.guest.id = win.Machines[at].ID
			// Its own store reads the same workspaces the window does.
			snap := *win.Machines[at].Snapshot
			snap.Workspaces = append([]FleetWorkspace(nil), snap.Workspaces...)
			s.Machines = []Machine{{ID: "this-desktop", Local: true, Online: true, Snapshot: &snap}}
		}
		list, said := &WorkspaceList{}, []string{}
		for _, ws := range s.localWorkspaces() {
			list.Workspaces = append(list.Workspaces, WorkspaceMeta{ID: ws.ID, Name: ws.Name, Icon: "🗂"})
		}
		list.ActiveID = list.Workspaces[0].ID
		s.src, s.List = renamingFar{s.src, list, &said}, *list
		s.Workspace = nil // the list says which is open
		win.adock.open = true
		sw.settle()

		m := &win.Machines[at]
		id := m.Snapshot.Workspaces[0].ID
		label := func() string { return "Workspace " + m.Snapshot.Workspaces[0].Name + " on " + m.nameOf() }
		button := func() (ui.Rect, bool) {
			row, ok := tt.Access(label())
			if !ok {
				return ui.Rect{}, false
			}
			for _, a := range tt.AccessAll() {
				if a.Name == "Rename" && a.Bounds.H > 20 && a.Bounds.Y >= row.Bounds.Y && a.Bounds.Y < row.Bounds.Y+row.Bounds.H {
					return a.Bounds, true
				}
			}
			return ui.Rect{}, false
		}
		if sw.kind == sourceSandbox {
			// The room's page covers the window's dock and has none of its own.
			win.adock.open = false
			sw.settle()
			shelfShot(tt, "rename-dock-"+fileWord(sw.kind)+".png")
			for _, a := range tt.AccessAll() {
				if a.Name == "Rename" {
					t.Fatalf("a member's page offers to rename its owner's workspace, at %v", a.Bounds)
				}
			}
			return
		}
		// Hovered: the row under the pointer has it, whether or not it is the open one.
		row, ok := tt.Access(label())
		if !ok {
			t.Fatalf("no row %q: %q", label(), tt.Texts())
		}
		tt.Move(row.Bounds.X+20, row.Bounds.Y+row.Bounds.H/2)
		sw.settle()
		shelfShot(tt, "rename-dock-"+fileWord(sw.kind)+".png")
		press := func() {
			t.Helper()
			b, ok := button()
			if !ok {
				t.Fatalf("no Rename on %q: %q", label(), tt.Texts())
			}
			tt.ClickAt(b.X+b.W/2, b.Y+b.H/2)
			sw.settle()
			if s.renaming == nil || (s != win && win.renaming != nil) {
				t.Fatal("Rename did not open the sheet of the machine shown")
			}
		}
		press()
		shelfShot(tt, "rename-sheet-"+fileWord(sw.kind)+".png")
		tt.Key(0, ui.KeyEscape)
		sw.settle()
		if s.renaming != nil || !sw.inside() {
			t.Fatalf("Escape: sheet %v, inside %v: want the sheet closed alone", s.renaming != nil, sw.inside())
		}

		win.adock.open = true
		sw.settle()
		press()
		field := keysOf(t, tt, "Workspace name")["Workspace name"]
		tt.ClickAt(field.X+field.W/2, field.Y+field.H/2)
		tt.Key(ui.Cmd, ui.KeyA)
		tt.Type("Handbook")
		tt.Key(0, ui.KeyEnter)
		for range 20 {
			sw.settle()
			if s.renaming == nil {
				break
			}
			time.Sleep(10 * time.Millisecond)
		}
		if s.renaming != nil || len(said) != 1 || said[0] != id+" Handbook" {
			t.Fatalf("sheet %v, saved %q", s.renaming != nil, said)
		}
		win.adock.open = true
		sw.settle()
		if _, ok := tt.Access("Workspace Handbook on " + m.nameOf()); !ok || !sw.inside() {
			t.Fatalf("the dock's row does not wear the new name (inside %v): %q", sw.inside(), tt.Texts())
		}
	})
}
