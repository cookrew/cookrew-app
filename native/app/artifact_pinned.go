package app

import (
	"net/url"
	"strings"
	"sync"
)

// WHAT IS PINNED (owner 2026-12-05; 12-25: one artifact card, no panel of its own). A pin is the
// card's own `pinned` (pin.go). The pinned cards stand first in the Shelf, in the order the person
// left them, and the first of them is the card the artifact pane shows when the person opened none
// (artifact_pane.go). Cookrew pins the workspace's TODO board (note.cookrew.dev: a page every agent
// writes its TODO to), so the owner watches the crew and what each one holds at once.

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

// pinnedOrdered is cards in the stored order: those order names first, as it
// names them, then the rest in the canvas's order. A new slice; cards untouched.
func pinnedOrdered(cards []*Card, order []string) []*Card {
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
