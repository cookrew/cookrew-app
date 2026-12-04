package app

import (
	"net/url"
	"path"
	"time"
)

// MEDIA, OPENED IN A BROWSER (owner, 2026-12-04; design docs/media-cards-2026-12-04.html, P1): a video or a
// PDF a turn names is drawn as its picture with what it is on it (mediaBadge), and a tap opens it in a Cookrew
// browser card at its file:// address — the daemon's Chrome plays the video and shows the PDF — given to the
// agent whose turn it is and opened. The agent's own card for that file, when it has one, is opened instead
// of a second.

// mediaBadge is what a thumb says it is: ▶ for a video, PDF for a PDF, nothing for a picture.
func mediaBadge(kind string) string {
	switch kind {
	case "video":
		return "▶"
	case "pdf":
		return "PDF"
	}
	return ""
}

// fileURL is a local path as a file:// address (a space as %20).
func fileURL(p string) string { return (&url.URL{Scheme: "file", Path: p}).String() }

// openMediaCard opens the file at p in a browser card of a's: the one it has for that address, or a new one.
func (s *Store) openMediaCard(a *FleetAgent, p string) {
	if a == nil || p == "" {
		return
	}
	addr := fileURL(p)
	for _, t := range s.artsOf(a) {
		if n := s.itemCard(t.ID); n != nil && n.Kind == "browser" && n.URL == addr {
			s.openItem(t.ID)
			return
		}
	}
	nodes, names := s.nodesOf("browser")
	x, y := nextSpot(nodes)
	id := newUUID()
	node := map[string]any{"kind": "browser", "id": id, "name": freeName(path.Base(p), names), "url": addr,
		"position": map[string]any{"x": x, "y": y}, "size": map[string]any{"width": 720, "height": 560}}
	s.storeAndWire(a, node, "browser", func(ok bool) {
		if ok {
			s.deep.arts.opening, s.deep.arts.openingAt = id, time.Now()
		}
	})
}

// mediaOpenWait is how long a card just made is waited for before it is opened.
const mediaOpenWait = 10 * time.Second

// openMadeCard opens the card openMediaCard made once the workspace has it: the item view closes on a card
// it cannot find (item.go · stageItem), and the update carrying the new card can come after the make answers.
func (s *Store) openMadeCard() {
	st := &s.deep.arts
	if st.opening == "" {
		return
	}
	if time.Since(st.openingAt) > mediaOpenWait {
		st.opening = ""
		return
	}
	if _, things, _ := s.itemDeck(); things != nil {
		if _, ok := things[st.opening]; ok {
			id := st.opening
			st.opening = ""
			s.openItem(id)
			return
		}
	}
	if s.update != nil {
		time.AfterFunc(100*time.Millisecond, func() { s.update(func() {}) })
	}
}
