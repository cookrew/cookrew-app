package app

import (
	"strings"

	"github.com/egoist/mygo/ui"
)

// ＋ ROOM: New workspace and New device as one (owner 12-09: 「new workspace &
// new device 也要重新设计…合并称为 +room」; templates are gone). A room is
// made where it will live: a folder on the machine the crew shows (this Mac,
// or the one entered), a new cloud sandbox, or a computer, phone or watch
// paired in. The dock turns to the room's page; where is a list, the one
// chosen opens its fields and its primary under it.
//
// The list is three groups (owner 12-19): WORKSPACE, a folder the crew works
// in; COMPUTE DEVICES, machines that run agents (a cloud sandbox, a
// computer); CONTROL DEVICES, a phone or a wearable that drives the crew.

// dockRoom is the room being made.
type dockRoom struct {
	where string // "here" (a folder on the crew's machine), else a device source: cloud | computer | phone | watch
	sent  bool   // its primary was pressed: the page closes when what it made has gone
}

const roomHere = "here"

// roomStore is the store the folder is made on: the machine entered, else this one.
func (s *Store) roomStore() *Store {
	if g := s.p6.guest; g != nil && g.st != nil {
		return g.st
	}
	return s
}

// openRoom turns the dock to a new room: the folder's form on the crew's
// machine, and the device sources read, both at once.
func (s *Store) openRoom() {
	d := &s.adock
	if d.room != nil {
		return
	}
	d.room = &dockRoom{where: roomHere}
	d.open = true
	s.roomStore().startWorkspaceCreate()
	if s.teams.device == nil {
		s.openNewDevice()
	}
}

// openRoomDevice turns the dock to a new room for a device sheet opened elsewhere
// (the header's New device, a tile's): its source chosen.
func (s *Store) openRoomDevice() {
	d := &s.adock
	if d.room != nil || s.teams.device == nil {
		return
	}
	d.room = &dockRoom{where: s.deviceFormOf().selected}
	d.open = true
	s.roomStore().startWorkspaceCreate()
}

// closeRoom leaves the room's page, unless what it sent is still on its way.
func (s *Store) closeRoom() {
	st := s.roomStore()
	if f := st.creating; f != nil {
		if f.busy || f.picking {
			return
		}
		f.cancel()
		st.creating = nil
	}
	if s.teams.device != nil {
		f := s.deviceFormOf()
		if f.busy {
			return
		}
		f.closeIt()
	}
	s.adock.room = nil
}

// pairCodeStands is whether the room's page shows a pair code that is still good, or the
// words that follow it: leaving the page withdraws the code (p5ClearPhonePair), so a press
// elsewhere must not.
func (s *Store) pairCodeStands() bool {
	d := s.teams.device
	if s.adock.room == nil || d == nil || d.pairing == nil {
		return false
	}
	p := d.pairing
	return p.watching() || p.after == "phone-words"
}

// roomSettled closes the page once what it sent is made: the folder's form or
// the device sheet gone after its primary.
func (s *Store) roomSettled() {
	r := s.adock.room
	if r == nil || !r.sent {
		return
	}
	if r.where == roomHere && s.roomStore().creating == nil || r.where != roomHere && s.teams.device == nil {
		s.closeRoom()
	}
}

// dockRoomBody is the room's page in the dock, inner wide.
func (s *Store) dockRoomBody(c *ui.Context, k Ink, inner float32) {
	r := s.adock.room
	if c.Shortcut(0, ui.KeyEscape) {
		s.closeRoom()
		if s.adock.room == nil {
			return
		}
	}
	var dev *deviceForm
	if s.teams.device != nil {
		f := s.deviceFormOf()
		dev = &f
	}
	ui.Column(c).FillWidth().Padding(4, 12, 12, 12).Gap(8).Children(func() {
		ui.Row(c).FillWidth().Height(30).Gap(8).AlignItems(ui.Center).Children(func() {
			ui.Text(c, "‹").Font(Mono).FontSize(16).TextColor(k.Ink).Padding(0, 6).Key("room-back").Label("Back to the machines").
				Cursor(ui.CursorPointer).OnClick(s.closeRoom)
			ui.Text(c, "NEW ROOM").Font(Mono).FontSize(11).LetterSpacing(1.1).TextColor(k.Ink)
		})
		if dev != nil && dev.d.pairing != nil {
			s.p5PairPaneView(c, k, dev.d, dev.d.pairing, inner, func() { dev.closeIt(); s.adock.room = nil })
			return
		}
		roomGroupHead(c, k, "room-group-workspace", "WORKSPACE", "A folder the crew works in")
		s.roomHereRow(c, k, r, inner)
		if dev == nil {
			return
		}
		compute, control := roomDeviceGroups(dev.sources)
		groups := []struct {
			key, title, meta string
			sources          []newSource
		}{
			{"room-group-compute", "COMPUTE DEVICES", "Machines that run agents", compute},
			{"room-group-control", "CONTROL DEVICES", "Phone and wearables that drive the crew", control},
		}
		for _, g := range groups {
			if len(g.sources) == 0 {
				continue
			}
			roomGroupHead(c, k, g.key, g.title, g.meta)
			for _, src := range g.sources {
				s.roomSourceRow(c, k, r, *dev, src, inner)
			}
		}
	})
}

// roomControlSources are the device sources that drive the crew rather than run it.
var roomControlSources = map[string]bool{"phone": true, "watch": true}

// roomDeviceGroups splits the device sources into compute (they run agents)
// and control (a phone or a wearable), each in the order given.
func roomDeviceGroups(sources []newSource) (compute, control []newSource) {
	for _, src := range sources {
		if roomControlSources[src.ID] {
			control = append(control, src)
		} else {
			compute = append(compute, src)
		}
	}
	return compute, control
}

// roomGroupHead is a group's title over its rows, with a word on what it holds.
func roomGroupHead(c *ui.Context, k Ink, key, title, meta string) {
	ui.Column(c).FillWidth().Padding(6, 0, 0, 0).Gap(2).Key(key).Children(func() {
		ui.Text(c, title).Font(Mono).FontSize(9).LetterSpacing(.9).TextColor(k.Muted)
		ui.Text(c, meta).Font(Sans).FontSize(11).TextColor(k.Muted).SingleLine()
	})
}

// roomChoice is one place a room can live: its mark, name and meta, amber when chosen.
func roomChoice(c *ui.Context, k Ink, key, icon, name, meta string, on bool, pick func(), open func()) {
	bg, edge, col := k.Paper, float32(1), k.Hair2
	if on {
		bg, edge, col = k.GoldSoft, 2, k.SealText
	}
	// The card is the key: the press of its row reaches the card's edges, through its padding
	// (hit_slop.go), and half way down to what a chosen one opens under it.
	m := slop{top: 9, right: 10, bottom: 9, left: 10}
	if on && open != nil {
		m.bottom = 4
	}
	ui.Column(c).FillWidth().Padding(9, 10).Gap(8).Radius(k.R(8)).Background(bg).InsetShadow(0, 0, 0, edge, col).Children(func() {
		// The column stretches it across, slop and all: FillWidth would be the card's content only.
		m.grow(ui.Row(c)).Gap(10).AlignItems(ui.Center).Key(key).Label(name).Cursor(ui.CursorPointer).OnClick(pick).Children(func() {
			ui.Box(c).Size(28, 28).Radius(k.R(7)).Background(k.Card).InsetShadow(0, 0, 0, 1, k.Hair2).AlignItems(ui.Center).Justify(ui.Center).Shrink(0).Children(func() {
				k.CrGlyph(c, icon, k.Ink, 15)
			})
			ui.Column(c).Grow(1).Shrink(1).MinWidth(0).Gap(1).Children(func() {
				ui.Text(c, name).Font(k.face()).FontSize(14).FontWeight(600).TextColor(k.Ink).SingleLine()
				if meta != "" {
					ui.Text(c, meta).Font(Mono).FontSize(9.5).TextColor(k.Muted).Wrap().MaxLines(2)
				}
			})
		})
		if on && open != nil {
			open()
		}
	})
}

// roomHereRow is a folder on the crew's machine: its name, its folder, the check's words, CREATE.
func (s *Store) roomHereRow(c *ui.Context, k Ink, r *dockRoom, inner float32) {
	st := s.roomStore()
	machine := s.machineName()
	if g := s.p6.guest; g != nil {
		machine = g.name
	}
	f := st.creating
	meta := "A workspace in a folder on it"
	if f == nil {
		meta = "Folders cannot be made here"
	}
	roomChoice(c, k, "room-here", "canvas", "On "+machine, meta, r.where == roomHere, func() { r.where = roomHere }, func() {
		if f == nil {
			return
		}
		s.roomFolderFields(c, k, st, f, r, inner-20)
	})
}

// roomFolderFields is the workspace form (workspace_create.go) without its sheet and its templates.
func (s *Store) roomFolderFields(c *ui.Context, k Ink, st *Store, f *workspaceCreate, r *dockRoom, w float32) {
	input := func(key, label, placeholder string, value *string) ui.Element {
		return imeTextInputBase(c.Key(key), value).Label(label).Placeholder(placeholder).PlaceholderColor(k.Muted).
			Height(30).Padding(0, 9).Font(Mono).FontSize(12).TextColor(k.Ink).Background(k.Card).InsetShadow(0, 0, 0, 1, k.Hair2).Radius(k.R(4)).Disabled(f.busy)
	}
	name := input("room-name", "Room name", "room name", &f.name).FillWidth().AutoFocus()
	if name.Changed() {
		st.checkNewWorkspace(f)
	}
	submit := name.Submitted()
	ui.Row(c).FillWidth().Gap(6).Children(func() {
		folder := input("room-dir", "Folder path", "/path/to/folder", &f.dir).Grow(1).MinWidth(0)
		if folder.Changed() {
			f.chosen = true
			st.checkNewWorkspace(f)
		}
		submit = submit || folder.Submitted()
		if st.PickWorkspaceFolder != nil {
			workspaceSheetButton(c, k, "Choose…", false, f.busy || f.picking, func() { st.roomPickFolder(f) })
		}
	})
	if f.checked {
		for _, note := range f.verdict.Notes {
			ui.Text(c, note).Font(Sans).FontSize(12).TextColor(k.Ink).Wrap().Width(w)
		}
	}
	problem := f.problem
	if problem == "" && f.checked {
		problem = f.verdict.Reason
	}
	if problem != "" {
		ui.Text(c, problem).Font(Sans).FontSize(12).TextColor(k.Wait).Wrap().Width(w)
	}
	label := "Create room"
	if f.busy {
		label = "Creating…"
	}
	blocked := f.busy || f.picking || strings.TrimSpace(f.name) == "" || f.checked && !f.verdict.OK
	send := func() {
		if !blocked {
			r.sent = true
			st.submitWorkspace(f)
		}
	}
	p7SheetFootButton(c, k, label, true, blocked, send).FillWidth()
	if submit {
		send()
	}
}

// roomPickFolder asks the system for a folder (the sheet's Choose…).
func (s *Store) roomPickFolder(f *workspaceCreate) {
	f.picking, f.chosen = true, true
	go func() {
		path, err := s.PickWorkspaceFolder()
		s.update(func() {
			if s.creating != f {
				return
			}
			f.picking = false
			if err != nil {
				f.problem = err.Error()
			} else if path != "" {
				f.dir = path
				s.checkNewWorkspace(f)
			}
		})
	}()
}

// roomSourceRow is a new device as the room's place: a cloud sandbox, or a computer, phone or watch paired in.
func (s *Store) roomSourceRow(c *ui.Context, k Ink, r *dockRoom, f deviceForm, src newSource, inner float32) {
	on := r.where == src.ID
	id := src.ID
	roomChoice(c, k, "room-"+id, src.Icon, src.Name, src.Meta, on, func() {
		r.where = id
		f.pick(id)
	}, func() {
		if f.selected != id {
			f.pick(id) // the sheet follows the dock's choice
			return
		}
		if fields := s.deviceFields(c, k, f); fields != nil {
			fields()
		}
		w := inner - 20
		if src.Consequence != "" {
			ui.Text(c, src.Consequence).Font(Sans).FontSize(12).LineHeight(1.4).TextColor(k.Ink).Wrap().Width(w)
		}
		reason := f.problem()
		if reason == "" {
			reason = src.Refusal
		}
		if reason != "" {
			ui.Text(c, reason).Font(Sans).FontSize(12).LineHeight(1.4).TextColor(k.Wait).Wrap().Width(w)
		}
		primary := "Create"
		if src.Primary != "" {
			primary = src.Primary
		}
		blocked := f.busy || src.Refusal != ""
		p7SheetFootButton(c, k, primary, true, blocked, func() {
			if !blocked {
				r.sent = true
				f.submit()
			}
		}).FillWidth()
	})
}
