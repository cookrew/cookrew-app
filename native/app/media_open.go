package app

import (
	"crypto/sha256"
	"encoding/hex"
	"html"
	"net/url"
	"os"
	"path"
	"path/filepath"
	"runtime"
	"time"
)

// MEDIA, OPENED IN A BROWSER (owner, 2026-12-04; design docs/media-cards-2026-12-04.html, P1): a video or a
// PDF a turn names is drawn as its picture with what it is on it (mediaBadge), and a tap opens it in a Cookrew
// browser card — a PDF at its file:// address, in Chrome's viewer; a video on a player page (below) — given to
// the agent whose turn it is and opened. The agent's own card for that file, when it has one, is opened instead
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

// A VIDEO OPENS ON A PLAYER PAGE (coordinator's QA on the card's Chrome, 2026-12-04): Chrome DOWNLOADS a
// file:// .mov — and a Mac's screen recordings are all .mov — but plays one from a page's <video>, even from
// another folder. So a video's card shows a page of its own, written under the user's cache and named by the
// video's path (so the same video always has the same page, and its card is found again); a PDF opens on its
// own address, in Chrome's viewer. The console (GOOS=js) has no disk to write to: its card keeps the file's.

// playerDir is where the player pages are written.
var playerDir = func() (string, error) {
	cache, err := os.UserCacheDir()
	if err != nil {
		return "", err
	}
	return filepath.Join(cache, "cookrew", "players"), nil
}

// playerPage is the page that plays the video at p: a dark page, its <video> on the file's address, filling it.
func playerPage(p string) string {
	return "<!doctype html>\n<html><head><meta charset=\"utf-8\"><title>" + html.EscapeString(path.Base(p)) + "</title>" +
		"<style>html,body{margin:0;height:100%;background:#111}video{display:block;width:100%;height:100vh;object-fit:contain}</style></head>" +
		"<body><video src=\"" + html.EscapeString(fileURL(p)) + "\" controls autoplay muted></video></body></html>\n"
}

// mediaAddress is where a card shows the file at p: a video's player page (written now), else the file itself.
func mediaAddress(p string) string {
	if runtime.GOOS == "js" || pictureKindOf(p) != "video" {
		return fileURL(p)
	}
	dir, err := playerDir()
	if err != nil {
		return fileURL(p)
	}
	sum := sha256.Sum256([]byte(p))
	page := filepath.Join(dir, hex.EncodeToString(sum[:])+".html")
	if os.MkdirAll(dir, 0o755) != nil || os.WriteFile(page, []byte(playerPage(p)), 0o644) != nil {
		return fileURL(p)
	}
	return fileURL(page)
}

// openMediaCard opens the file at p in a browser card of a's: the one it has for that address, or a new one.
func (s *Store) openMediaCard(a *FleetAgent, p string) {
	if a == nil || p == "" {
		return
	}
	addr := mediaAddress(p)
	for _, t := range s.artsOf(a) {
		if n := s.itemCard(t.ID); n != nil && n.Kind == "browser" && n.URL == addr {
			// A tap floats it over the transcript first; its ⤢ opens it in full (arts_float.go).
			if !s.floatArt(a.ID, t.ID) {
				s.openItem(t.ID)
			}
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
	if st.opening == "" && st.openingAgent == "" {
		return
	}
	if time.Since(st.openingAt) > mediaOpenWait {
		st.opening, st.openingAgent, st.openingFull = "", "", false
		return
	}
	if id := st.openingAgent; id != "" {
		if _, ok := s.agentInFleet(id); ok {
			st.openingAgent = ""
			s.openFull(id)
			return
		}
	} else if _, things, _ := s.itemDeck(); things != nil {
		if _, ok := things[st.opening]; ok {
			id, full := st.opening, st.openingFull
			st.opening, st.openingFull = "", false
			if full || !s.floatArt(s.full, id) {
				s.openItem(id)
			}
			return
		}
	}
	// One wake-up at a time: every build comes here while the card is awaited, and a wake-up
	// for each would queue a no-op update per frame (an animation's 60 a second).
	if s.update != nil && !st.openingPoll {
		st.openingPoll = true
		time.AfterFunc(100*time.Millisecond, func() { s.update(func() { st.openingPoll = false }) })
	}
}
