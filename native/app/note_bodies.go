package app

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"slices"
	"time"

	"github.com/cookrew/cookrew-app/native/core/api"
	"github.com/cookrew/cookrew-app/native/core/source"
)

// THE NOTES' BODIES COME BEHIND THE FIRST PICTURE (src/main/canvas-light.ts; source/note_bodies.go).
//
// A machine's document reaches a device with its long notes cut to their head: nothing drawn at
// first reads further. The bodies are read in one read after the document was drawn and the
// stream's opening frames are in, never before them, and kept by which body they are: a document
// that comes later is filled from what is held, and only a note that changed is read again.
//
// Until a note is whole nothing may be WRONG, only later: the board's search says it is still
// reading the notes, a secret is not made while a slot may lie in a body not read yet, the
// editor does not open, and neither writer of a note (saveNote, addVaultRow) writes from a head.

// noteBodiesWait is how long one read of the bodies may take: most of a megabyte on a slow line.
const noteBodiesWait = 90 * time.Second

// noteBodiesKept is how many workspaces' bodies are held: the open one and the last few visited.
// Going back to one of them reads nothing; one visited longer ago is read again.
const noteBodiesKept = 4

type noteBodies struct {
	// held is the bodies read, by workspace and by note; recent is those workspaces, the open one last.
	held   map[string]map[string]source.NoteBody
	recent []string
	asking bool
	opened bool // the stream's opening frames are in
	drawn  bool // the document was drawn since it came
	// passed: asked for with this tag and not answered with it (the note changed, or went):
	// not asked again until another document comes.
	passed map[string]string
	failed int
}

// noteIsWhole is whether a note's words are all here (shared/wire-canvas.ts · noteIsWhole): false
// for one that came as its head. A note nobody cut always is.
func noteIsWhole(card *Card) bool {
	return card == nil || card.Kind != "note" || card.ContentBytes == 0
}

// notesWhole is whether every note of the open workspace is whole.
func (s *Store) notesWhole() bool {
	if s.Workspace == nil {
		return true
	}
	for i := range s.Workspace.Nodes {
		if !noteIsWhole(&s.Workspace.Nodes[i]) {
			return false
		}
	}
	return true
}

// noteTag is which body these words are, as the machine says it (canvas-light.ts · noteTag).
func noteTag(content string) string {
	sum := sha256.Sum256([]byte(content))
	return base64.RawURLEncoding.EncodeToString(sum[:])[:16]
}

// holdNote keeps words this app wrote itself, so the document that brings them back cut is
// whole at once and they are not read again.
func (s *Store) holdNote(id, words string) {
	s.notes.keep(s.List.ActiveID, id, source.NoteBody{Tag: noteTag(words), Content: words})
}

// keep holds a body under its workspace.
func (n *noteBodies) keep(workspace, id string, body source.NoteBody) {
	if n.held == nil {
		n.held = map[string]map[string]source.NoteBody{}
	}
	if n.held[workspace] == nil {
		n.held[workspace] = map[string]source.NoteBody{}
	}
	n.held[workspace][id] = body
}

// of is the body held for a note, whichever workspace it was read under (a note's id is its own).
func (n *noteBodies) of(id string) (source.NoteBody, bool) {
	for _, bodies := range n.held {
		if body, ok := bodies[id]; ok {
			return body, true
		}
	}
	return source.NoteBody{}, false
}

// visit puts the open workspace last among the recent ones and lets go what the bound no longer
// holds: the bodies of workspaces visited longer ago, and of notes this document no longer has.
func (n *noteBodies) visit(workspace string, has map[string]bool) {
	if i := slices.Index(n.recent, workspace); i >= 0 {
		n.recent = slices.Delete(n.recent, i, i+1)
	}
	n.recent = append(n.recent, workspace)
	if over := len(n.recent) - noteBodiesKept; over > 0 {
		n.recent = slices.Delete(n.recent, 0, over)
	}
	for id := range n.held {
		if !slices.Contains(n.recent, id) {
			delete(n.held, id)
		}
	}
	for id := range n.held[workspace] {
		if !has[id] {
			delete(n.held[workspace], id)
		}
	}
}

// layNotes fills the cut notes of the document from the bodies held. fresh: the document just
// came, so it is drawn before anything more is read for it.
func (s *Store) layNotes(fresh bool) {
	if s.Workspace == nil {
		return
	}
	n := &s.notes
	cut := false
	has := map[string]bool{}
	for i := range s.Workspace.Nodes {
		card := &s.Workspace.Nodes[i]
		has[card.ID] = true
		if noteIsWhole(card) {
			continue
		}
		if body, ok := n.of(card.ID); ok && card.ContentTag != "" && body.Tag == card.ContentTag {
			card.Content, card.ContentBytes = body.Content, 0
			continue
		}
		cut = true
	}
	if fresh {
		n.visit(s.List.ActiveID, has)
		n.passed = nil
		if cut {
			n.drawn = false
		}
	}
}

// notesDrawn is told by every frame painted (view.go): the document is on the screen.
func (s *Store) notesDrawn() {
	if s.notes.drawn {
		return
	}
	s.notes.drawn = true
	s.readNotes()
}

// notesLink follows the stream: its opening frames are in when it says so, and not while it is away.
func (s *Store) notesLink(opened bool) {
	s.notes.opened = opened
	if opened {
		s.readNotes()
	}
}

// readNotes reads the bodies the document left out and this app does not hold, in one read.
func (s *Store) readNotes() {
	n := &s.notes
	if n.asking || !n.drawn || !n.opened || s.ctx == nil || s.Workspace == nil {
		return
	}
	reader, ok := s.src.(source.NoteBodyReader)
	if !ok {
		return
	}
	want := map[string]string{}
	var ids []string
	for i := range s.Workspace.Nodes {
		card := &s.Workspace.Nodes[i]
		// A head with no tag is an older machine's first frame of a switch: its whole one follows.
		if noteIsWhole(card) || card.ContentTag == "" || n.passed[card.ID] == card.ContentTag {
			continue
		}
		want[card.ID] = card.ContentTag
		ids = append(ids, card.ID)
	}
	if len(ids) == 0 {
		return
	}
	n.asking = true
	workspace := s.List.ActiveID
	ctx, cancel := context.WithTimeout(s.ctx, noteBodiesWait)
	go func() {
		bodies, err := reader.NoteBodies(ctx, ids)
		cancel()
		s.update(func() {
			n.asking = false
			if s.ctx.Err() != nil {
				return
			}
			if err != nil {
				s.notesAgain()
				return
			}
			n.failed = 0
			for id, body := range bodies {
				n.keep(workspace, id, body)
			}
			for id, tag := range want {
				if body, _ := n.of(id); body.Tag != tag {
					if n.passed == nil {
						n.passed = map[string]string{}
					}
					n.passed[id] = tag
				}
			}
			s.layNotes(false)
			s.readNotes() // what changed while this read was away
		})
	}()
}

// notesAgain asks once more after a read that failed, later each time.
func (s *Store) notesAgain() {
	n := &s.notes
	n.failed++
	wait := time.Duration(min(1<<min(n.failed, 5), 30)) * time.Second
	time.AfterFunc(wait, func() {
		if s.ctx.Err() == nil {
			s.update(s.readNotes)
		}
	})
}

// notesLinkOf is the stream's state as the notes hear it: away, its opening is to come again.
func (s *Store) notesLinkOf() {
	if s.Link != string(api.Live) {
		s.notes.opened = false
	}
}
