package app

import (
	"github.com/egoist/mygo/ui"
)

// A CELL'S MOVE GRIP (owner 2026-12-07): the third control in a pinned cell's
// gutter. Dragged, it moves its card to the slot the pointer lets go over:
// across to the other column, or up and down the rows; the target cell is
// outlined while it is dragged. Focused, the arrow keys do the same a slot
// (left, right) or a row (up, down) at a time. The order is written once, as
// the card lands (rail_grid.go · moveRailCard).

// railGripAt is the grip's top left in the grid: the third control down the
// gutter, or across it in a short cell.
func railGripAt(d railCellDraw, row bool) (float32, float32) {
	step := 2 * (d.geo.ctl + railControlGap)
	if row {
		return d.cell.x + railControlInset + step, d.cell.y + railControlInset
	}
	return d.cell.x + railControlInset, d.cell.y + railControlInset + step
}

// railMoveGrip is the cell's grip: six dots, the hand's cursor.
func (s *Store) railMoveGrip(c *ui.Context, k Ink, d railCellDraw, row bool) {
	ws, id := s.railWorkspace(), d.cell.card.ID
	ox, oy := railGripAt(d, row)
	slotOf := func(ev ui.InputEvent) int {
		return railSlotAt(ox+ev.X, oy+ev.Y, d.n, d.cols, d.gw, d.gh)
	}
	moving := s.rail.move != nil && s.rail.move.ws == ws && s.rail.move.id == id
	cursor, col := ui.CursorGrab, k.InkSoft
	if moving {
		cursor, col = ui.CursorGrabbing, k.Seal
	}
	grip := ui.Box(c.Key("rail-move-"+id)).Size(d.geo.ctl, d.geo.ctl).Radius(k.R(6)).Cursor(cursor).
		Role(ui.RoleButton).Focusable().Label("Move " + d.t.Title).Tooltip("Drag to move it; arrow keys move it too").
		HandleInput(func(ev ui.InputEvent) bool {
			switch ev.Kind {
			case ui.InputPointerDown:
				s.rail.move = &railMove{ws: ws, id: id, ox: ox, oy: oy, slot: d.slot}
				return true
			case ui.InputPointerMove:
				if m := s.rail.move; m != nil && m.ws == ws && m.id == id {
					next := *m
					next.slot = slotOf(ev)
					s.rail.move = &next
					return true
				}
			case ui.InputPointerUp:
				if m := s.rail.move; m != nil && m.ws == ws && m.id == id {
					s.rail.move = nil
					if to := slotOf(ev); to != d.slot {
						s.moveRailCard(id, to)
					}
					return true
				}
			case ui.InputKeyDown:
				if to, ok := railKeySlot(d.slot, d.cols, ev.Key); ok {
					s.moveRailCard(id, to)
					return true
				}
			}
			return false
		})
	if grip.Focused() {
		s.ak.ownArrows = true // its arrows are its own (agent_keys.go · akKeys)
	}
	k.focusMarks(grip, grip.Focused()).Draw(func(p *ui.Painter, r ui.Rect) {
		dot := max(2, r.W/12)
		for i := 0; i < 6; i++ {
			x := r.X + r.W/2 + (float32(i%2)-0.5)*dot*2.5 - dot/2
			y := r.Y + r.H/2 + float32(i/2-1)*dot*2.5 - dot/2
			p.Fill(ui.Rect{X: x, Y: y, W: dot, H: dot}, col, dot/2)
		}
	})
}

// railDropMark outlines the cell a dragged card would land on.
func (s *Store) railDropMark(c *ui.Context, k Ink, draws []railCellDraw) {
	m := s.rail.move
	if m == nil || m.ws != s.railWorkspace() || m.slot < 0 || m.slot >= len(draws) {
		return
	}
	cell := draws[m.slot].cell
	ui.Box(c.Key("rail-drop")).Absolute().Left(cell.x+1).Top(cell.y+1).Size(cell.w-2, cell.h-2).
		Border(2, k.Seal).Radius(k.R(6)).ZIndex(8).PassThrough()
}
