package app

// THE AGENTS VIEW'S RIGHT RAIL (owner 2026-12-05): the open workspace's pinned
// cards beside the crew. Cookrew pins the workspace's TODO board there
// (note.cookrew.dev: a page every agent writes its TODO to and holds a line of
// while it works), so the owner watches the crew and what each one holds at
// once. The page takes the owner's pointer and keys as it does in its own sheet.
//
// pinnedCards says WHAT is pinned (browsers and notes), railCards (rail_grid.go)
// in what order; pinned_groups_view.go draws them. Pinning and unpinning are pin.go's.

const (
	todoRailMin      = 360.0
	todoRailMax      = 560.0
	todoRailShare    = 0.4
	railControlSize  = 24
	railControlInset = 4
	railControlGap   = 4
)

// pinnedCards is the open workspace's pinned browsers and notes in the canvas's
// order, when its cards are the ones in memory.
func (s *Store) pinnedCards() []*Card {
	ws, front := s.openWorkspace(), s.frontWorkspace()
	if ws == nil || front == nil || front.ID != ws.ID || s.Workspace == nil {
		return nil
	}
	var out []*Card
	for i := range s.Workspace.Nodes {
		if n := &s.Workspace.Nodes[i]; (n.Kind == "browser" || n.Kind == "note") && n.Pinned {
			out = append(out, n)
		}
	}
	return out
}

// railBox is where the rail is drawn: its controls' size, its box (in the
// stage, or in the sheet under its head), and whether its foot holds the fold
// (the rail beside the crew).
type railBox struct {
	geo        railGeo
	x, y, w, h float64
}

// closeCastUnlessPinned keeps the rail's page WARM while its card stays pinned:
// leaving the Agents view no longer closes the stream, so coming back shows the
// page it was on, with no reload and no blank. It closes only when the card is
// no longer pinned in the open workspace (an unpin, a removed card, another
// workspace, or a page the other cast took over).
func (s *Store) closeCastUnlessPinned() {
	if s.railCast == nil {
		return
	}
	for _, card := range s.pinnedCards() {
		if s.railCast.id == card.ID {
			return
		}
	}
	closeCastAt(&s.railCast)
}
