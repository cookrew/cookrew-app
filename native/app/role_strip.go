package app

import (
	"strconv"
	"strings"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// roleStripH is the roles' line over the crew, where the dock took their rail's
// place at the left (agents_dock.go): the crew fits under it.
const roleStripH = 52.0

// roleStrip is the saved roles as one line of chips at the top of the crew,
// from left to right; each is pressed to open, or dragged onto a face as in the
// rail (role_rail.go · roleChipHands).
//
// A phone has it too, under the view tools, a line that scrolls sideways; a
// chip there is tapped to open its role and GIVE TO… a face (a finger does not drag).
func (s *Store) roleStrip(c *ui.Context, k Ink, left, right float64, narrow bool) {
	s.roleLoad()
	r := &s.roles
	if d := r.drag; d != nil {
		d.seen = false
	}
	x, y, W := float32(left+16), float32(10), float32(max(0, right-left-16-230))
	if narrow {
		x, y, W = 12, 56, float32(max(0, right-left-24)) // under the view tools (view.go · viewToolsBar)
	}
	top := float32(s.headH())
	strip := ui.ScrollHorizontal(c.Key("role-strip")).Absolute().Left(x).Top(y).Width(W).Height(36).ZIndex(5).Label("Roles")
	// Where a press is in the window: the strip's own place added (the rail stood at 0, 0).
	strip.ObserveInput(func(ev ui.InputEvent) {
		if ev.Kind == ui.InputPointerDown {
			r.pressAt = [2]float32{ev.X + x, ev.Y + y + top}
		}
	})
	strip.Children(func() {
		ui.Row(c).Height(36).Gap(8).AlignItems(ui.Center).Children(func() { s.roleStripRow(c, k) })
	})
	s.roleDragDone()
}

// roleStripRow is the line's content: its word and count, then a chip a role.
func (s *Store) roleStripRow(c *ui.Context, k Ink) {
	r := &s.roles
	ui.Row(c).Gap(5).AlignItems(ui.Baseline).Shrink(0).Children(func() {
		ui.Text(c, k.caps("ROLES")).Font(k.mono()).FontSize(9.5).LetterSpacing(k.track(0.76)).TextColor(k.Ink)
		if len(r.list) > 0 {
			ui.Text(c, strconv.Itoa(len(r.list))).Font(k.mono()).FontSize(9.5).TextColor(k.InkSoft)
		}
	})
	switch {
	case r.err != "" && len(r.list) == 0:
		roleStripHint(c, k, r.err)
	case r.list == nil:
		roleStripHint(c, k, "Reading roles…")
	case len(r.list) == 0:
		roleStripHint(c, k, "No roles yet. Right-click an agent → MAKE ROLE.")
	}
	for _, role := range r.list {
		s.roleStripChip(c, k, role)
	}
}

func roleStripHint(c *ui.Context, k Ink, text string) {
	ui.Text(c, text).Font(k.mono()).FontSize(9.5).TextColor(k.InkSoft).SingleLine().Shrink(1).MinWidth(0)
}

// roleStripChip is a role on the line: its name and how many skills, a pill.
func (s *Store) roleStripChip(c *ui.Context, k Ink, role source.SavedRole) {
	r := &s.roles
	sub := skillCount(len(role.Skills))
	if role.Legacy {
		sub = "PROMPT ONLY"
	}
	chip := ui.Row(c.Key("role-chip-"+role.ID)).Height(30).Padding(0, 12).Gap(7).AlignItems(ui.Center).Radius(k.R(999)).
		Background(k.Card).InsetShadow(0, 0, 0, 1, k.Hair2).Shrink(0).Label("Role " + role.Name + ", " + strings.ToLower(sub))
	if d := r.drag; d != nil && d.moved && d.role.ID == role.ID {
		chip.Opacity(0.45)
	} else if chip.Hovered() {
		chip.InsetShadow(0, 0, 0, 1, k.Rule)
	}
	chip.Children(func() {
		ui.Text(c, role.Name).Font(k.face()).FontSize(13).FontWeight(500).TextColor(k.Ink).NoWrap()
		ui.Text(c, sub).Font(k.mono()).FontSize(8).LetterSpacing(k.track(0.4)).TextColor(k.InkSoft).NoWrap()
	})
	s.roleChipHands(chip, role)
}
