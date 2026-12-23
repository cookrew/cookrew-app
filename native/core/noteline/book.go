// Package noteline is the phone app's line of notifications to one machine (src/main/note-line.ts):
// what a phone has told, compared with what stands there, and the line that is kept to it.
package noteline

import "slices"

// Note is one thing that wants the owner (note-line.ts · LineNote).
type Note struct {
	Tag         string `json:"tag"`
	Title       string `json:"title"`
	Place       string `json:"place"`
	Text        string `json:"text"`
	WorkspaceID string `json:"workspaceId"`
	AgentID     string `json:"agentId"`
	ItemID      string `json:"itemId"`
	Quiet       bool   `json:"quiet"`
	At          int64  `json:"at"`
}

// Standing is what a line opens with.
type Standing struct {
	Boot  string `json:"boot"`
	Notes []Note `json:"notes"`
}

// Book is what this phone has told of one machine, kept past the app's own end. A value: each step
// answers the next one.
type Book struct {
	Boot  string   `json:"boot"`
	At    int64    `json:"at"` // the newest note taken; 0 before the first look
	Shown []string `json:"shown,omitempty"`
}

// Stand compares what stands on the machine with the book: news to show, what it still shows and
// must stand again (an update of the app takes its notifications down), and what is over. The first
// look tells nothing: what already waited is in the app. Out of a machine that started again since,
// what is missing is only not known there, so nothing is over.
func (b Book) Stand(s Standing) (next Book, show, again []Note, over []string) {
	next = Book{Boot: s.Boot, At: max(b.At, 1)}
	standing := map[string]bool{}
	for _, n := range s.Notes {
		standing[n.Tag] = true
		next.At = max(next.At, n.At)
		switch {
		case b.At == 0:
		case n.At > b.At:
			show = append(show, n)
			next.Shown = append(next.Shown, n.Tag)
		case slices.Contains(b.Shown, n.Tag):
			again = append(again, n)
			next.Shown = append(next.Shown, n.Tag)
		}
	}
	for _, tag := range b.Shown {
		if standing[tag] {
			continue
		}
		if s.Boot == b.Boot {
			over = append(over, tag)
		} else {
			next.Shown = append(next.Shown, tag)
		}
	}
	return next, show, again, over
}

// Hear takes one note; false when it was taken before.
func (b Book) Hear(n Note) (Book, bool) {
	if n.At <= b.At {
		return b, false
	}
	return Book{Boot: b.Boot, At: n.At, Shown: append(b.without(n.Tag), n.Tag)}, true
}

// Clear ends one; false when it does not stand here.
func (b Book) Clear(tag string) (Book, bool) {
	return Book{Boot: b.Boot, At: b.At, Shown: b.without(tag)}, slices.Contains(b.Shown, tag)
}

// Looked is the owner in the app: nothing stands in the phone's notifications.
func (b Book) Looked() Book { return Book{Boot: b.Boot, At: b.At} }

func (b Book) without(tag string) []string {
	out := make([]string, 0, len(b.Shown)+1)
	for _, t := range b.Shown {
		if t != tag {
			out = append(out, t)
		}
	}
	return out
}
