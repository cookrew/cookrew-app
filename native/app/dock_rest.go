package app

import "github.com/egoist/mygo/ui"

// THE REST OF THE ARTIFACTS, IN THE CAPSULE'S LIST (owner 12-24). The list held only what
// needed the person or had changed; a page nobody had touched was a further page away (ALL ›,
// then the Shelf). Now the open workspace's other artifacts follow, in the Shelf's order.

// dockRestItems is the open workspace's artifacts the list does not already show.
func (s *Store) dockRestItems(d dockPendingData) []chatShelfItem {
	ws := s.openWorkspace()
	if ws == nil {
		return nil
	}
	shown := make(map[string]bool, len(d.asks)+len(d.items))
	for _, h := range d.asks {
		shown[h.CardID] = true
	}
	for _, a := range d.items {
		shown[a.ID] = true
	}
	var rest []chatShelfItem
	for _, it := range s.shelfOf(ws, s.chatStations(ws)) {
		if !shown[it.t.ID] {
			rest = append(rest, it)
		}
	}
	return rest
}

// dockSection is a section's name in the list.
func dockSection(c *ui.Context, k Ink, words string) {
	ui.Text(c, words).Font(Mono).FontSize(9.5).LetterSpacing(1).TextColor(k.Muted).Padding(8, 14, 2, 14).IgnoreInput(true)
}

// dockRestRow is one of them: a press opens it in full.
func (s *Store) dockRestRow(c *ui.Context, k Ink, it chatShelfItem) {
	t := it.t
	kind := map[bool]string{true: "Browser", false: "Note"}[t.Kind == "browser"]
	sub := kind
	if ws := s.openWorkspace(); ws != nil && it.owner != "" {
		if a := agentIn(ws, it.owner); a != nil {
			sub += " · " + a.Name
		}
	}
	s.dockRow(c, k, "dock-rest-"+t.ID, kind+": "+t.Title, t.Title, sub, "", false, func() {
		ui.Box(c).Size(36, 24).Radius(k.R(4)).Clip().Children(func() { p6ItemPage(c, k, t.ID, t.Kind) })
	}, func() {
		s.p6.pending = ""
		s.openItem(t.ID)
	})
}
