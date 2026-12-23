package app

import (
	"net/url"
	"strings"
	"sync"
)

// THE RAIL AS A GRID (owner 2026-12-07): every pinned card shows at once, in
// two columns of equal cells, each live where it can be (a Mac shows every
// pinned browser in its own web view; elsewhere the front one streams and the
// rest show their thumbs). The owner moves a card by dragging its grip, left
// and right between the columns, up and down between the rows; the order is
// kept per workspace (railPref.Order). A row at the rail's foot opens the
// workspace's other artifacts.
//
// This file is the grid's arithmetic, kept pure: which column a cell is in,
// its box, the slot a pointer drops on, and the order after a move.

func clampInt(v, lo, hi int) int { return max(lo, min(hi, v)) }

// railOrdered is cards in the stored order: those order names first, as it
// names them, then the rest in the canvas's order. A new slice; cards untouched.
func railOrdered(cards []*Card, order []string) []*Card {
	out := make([]*Card, 0, len(cards))
	taken := make(map[string]bool, len(cards))
	byID := make(map[string]*Card, len(cards))
	for _, c := range cards {
		byID[c.ID] = c
	}
	for _, id := range order {
		if c, ok := byID[id]; ok && !taken[id] {
			out = append(out, c)
			taken[id] = true
		}
	}
	for _, c := range cards {
		if !taken[c.ID] {
			out = append(out, c)
			taken[c.ID] = true
		}
	}
	return out
}

func cardIDs(cards []*Card) []string {
	out := make([]string, len(cards))
	for i, c := range cards {
		out[i] = c.ID
	}
	return out
}

// railCards is the open workspace's pinned cards in the rail's order.
func (s *Store) railCards() []*Card {
	pinned := railOrdered(s.pinnedCards(), s.railPrefOf(s.railWorkspace()).Order)
	// On the new Agents page the panel holds the room's coboard by default, pinned or not (owner
	// 12-10: 「默认pinned artifacts只保留coboard」); the head's +N shows the other pins.
	if s.chatPageOn() && !s.rail.allPins {
		if b := s.roomCoboard(); b != nil {
			return []*Card{b}
		}
	}
	return pinned
}

// roomCoboard is the open room's coboard, the Note host's shared sheet (/d/<room>), as a browser card.
func (s *Store) roomCoboard() *Card {
	if s.Workspace == nil {
		return nil
	}
	var found *Card
	for i := range s.Workspace.Nodes {
		n := &s.Workspace.Nodes[i]
		if n.Kind == "browser" && isCoboardURL(n.URL) && (found == nil || n.Pinned && !found.Pinned) {
			found = n
		}
	}
	return found
}

// isCoboardURL is a coboard's page: /d/<room> on this Mac's Note host or on note.cookrew.dev.
func isCoboardURL(raw string) bool {
	// Asked of every browser card several times a frame: an address written plainly (no %)
	// that names none of the hosts, or has no /d/ in it, is not parsed to say no, and one
	// that is parsed is parsed once.
	if !strings.Contains(raw, "%") && !(strings.Contains(raw, "/d/") &&
		(strings.Contains(raw, "127.0.0.1") || strings.Contains(raw, "localhost") || strings.Contains(raw, "note.cookrew.dev"))) {
		return false
	}
	coboardURLs.Lock()
	defer coboardURLs.Unlock()
	is, known := coboardURLs.read[raw]
	if !known {
		if coboardURLs.read == nil || len(coboardURLs.read) >= coboardURLsKept {
			coboardURLs.read = map[string]bool{}
		}
		is = parsesAsCoboardURL(raw)
		coboardURLs.read[raw] = is
	}
	return is
}

// coboardURLs is what the addresses parsed so far are; it starts over past coboardURLsKept.
var coboardURLs struct {
	sync.Mutex
	read map[string]bool
}

const coboardURLsKept = 4096

func parsesAsCoboardURL(raw string) bool {
	u, err := url.Parse(raw)
	if err != nil {
		return false
	}
	host := u.Hostname()
	if host != "127.0.0.1" && host != "localhost" && host != "note.cookrew.dev" {
		return false
	}
	parts := strings.Split(strings.Trim(u.Path, "/"), "/")
	return len(parts) == 2 && parts[0] == "d" && parts[1] != ""
}

// otherPins is how many pinned cards the coboard default leaves out.
func (s *Store) otherPins() int {
	b := s.roomCoboard()
	n := 0
	for _, c := range s.pinnedCards() {
		if b == nil || c.ID != b.ID {
			n++
		}
	}
	return n
}

// railFrontID is the browser that holds the app's one cast in the rail: the
// one tapped live (railFront) while it is a pinned browser, else the first
// browser in the rail's order; "" with none pinned. A file artifact is no page
// and never holds it (file_face.go).
func railFrontID(cards []*Card, tapped string) string {
	first := ""
	for _, c := range cards {
		if c.Kind != "browser" || isFileCard(c) {
			continue
		}
		if c.ID == tapped {
			return c.ID
		}
		if first == "" {
			first = c.ID
		}
	}
	return first
}
