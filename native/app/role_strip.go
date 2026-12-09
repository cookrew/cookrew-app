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
func (s *Store) roleStrip(c *ui.Context, k Ink, left, right float64) {
	s.roleLoad()
	r := &s.roles
	if d := r.drag; d != nil {
		d.seen = false
	}
	x, y := float32(left+16), float32(10)
	top := float32(s.headH())
	strip := ui.Row(c.Key("role-strip")).Absolute().Left(x).Top(y).Width(float32(max(0, right-left-16-230))).Height(36).
		Gap(8).AlignItems(ui.Center).ZIndex(5).Clip().Label("Roles")
	// Where a press is in the window: the strip's own place added (the rail stood at 0, 0).
	strip.ObserveInput(func(ev ui.InputEvent) {
		if ev.Kind == ui.InputPointerDown {
			r.pressAt = [2]float32{ev.X + x, ev.Y + y + top}
		}
	})
	strip.Children(func() {
		ui.Row(c).Gap(5).AlignItems(ui.Baseline).Shrink(0).Children(func() {
			ui.Text(c, "ROLES").Font(Mono).FontSize(9.5).LetterSpacing(0.76).TextColor(k.Ink)
			if len(r.list) > 0 {
				ui.Text(c, strconv.Itoa(len(r.list))).Font(Mono).FontSize(9.5).TextColor(k.InkSoft)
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
	})
	s.roleDragDone()
}

func roleStripHint(c *ui.Context, k Ink, text string) {
	ui.Text(c, text).Font(Mono).FontSize(9.5).TextColor(k.InkSoft).SingleLine().Shrink(1).MinWidth(0)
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
		ui.Text(c, sub).Font(Mono).FontSize(8).LetterSpacing(0.4).TextColor(k.InkSoft).NoWrap()
	})
	s.roleChipHands(chip, role)
}
