package app

import (
	"context"
	"encoding/json"
	"slices"
	"strings"
	"testing"
	"unicode/utf16"

	"github.com/cookrew/cookrew-app/native/core/source"
)

const lightNoteID = "rr-note"

// longNote is a note whose word to search for and whose secret's slot lie beyond its head.
func longNote(more string) string {
	return "# release-checklist\n\n" + strings.Repeat("a line of the note, as long as lines are\n", 20) +
		"\nzanzibar is the word\n\n🔒 deep-slot\n" + more
}

// lightCanvasOf is the fixture's canvas as a machine sends it to a device: the note cut to its
// head, saying its whole length and which body it is (src/main/canvas-light.ts).
func lightCanvasOf(t *testing.T, raw json.RawMessage, whole string) json.RawMessage {
	t.Helper()
	var doc map[string]any
	if err := json.Unmarshal(raw, &doc); err != nil {
		t.Fatal(err)
	}
	found := false
	for _, n := range doc["nodes"].([]any) {
		node := n.(map[string]any)
		if node["id"] != lightNoteID {
			continue
		}
		found = true
		node["content"] = whole[:512]
		node["contentBytes"] = len(utf16.Encode([]rune(whole)))
		node["contentTag"] = noteTag(whole)
	}
	if !found {
		t.Fatal("the fixture has no such note")
	}
	out, err := json.Marshal(doc)
	if err != nil {
		t.Fatal(err)
	}
	return out
}

func fakeOf(t *testing.T, s *Store) *accountSource {
	t.Helper()
	switch src := s.src.(type) {
	case *accountSource:
		return src
	case remoteLike:
		return src.accountSource
	}
	t.Fatalf("the store reads %T", s.src)
	return nil
}

// The same words are the same body on the machine and here (tests/canvas-tag-stream.test.ts).
func TestANotesTagIsTheMachines(t *testing.T) {
	for words, want := range map[string]string{
		"é \u2028 \"x 你好 🔒 slot":    "_KfksqFHYVRmLRT3",
		strings.Repeat("x", 20_000): "Qui8lrjuyMTl1QNI",
	} {
		if got := noteTag(words); got != want {
			t.Errorf("noteTag = %q, the machine says %q", got, want)
		}
	}
}

// The bodies are read after the document was drawn AND the stream's opening frames are in.
func TestTheBodiesWaitForThePictureAndTheOpening(t *testing.T) {
	fx := loadFixture(t)
	whole := longNote("")
	asks := func(src *accountSource) int {
		src.mu.Lock()
		defer src.mu.Unlock()
		return len(src.bodyAsks)
	}
	for name, order := range map[string][2]func(*Store){
		"opened, then drawn": {func(s *Store) { s.notesLink(true) }, (*Store).notesDrawn},
		"drawn, then opened": {(*Store).notesDrawn, func(s *Store) { s.notesLink(true) }},
	} {
		t.Run(name, func(t *testing.T) {
			ctx, cancel := context.WithCancel(context.Background())
			defer cancel()
			updates := make(chan func(), 8)
			src := &accountSource{fx: fx, bodies: map[string]source.NoteBody{lightNoteID: {Tag: noteTag(whole), Content: whole}}}
			s := &Store{src: src, ctx: ctx, update: func(fn func()) { updates <- fn }}
			s.applyWorkspace(lightCanvasOf(t, fx.Canvas, whole))
			order[0](s)
			if n := asks(src); n != 0 || s.notes.asking {
				t.Fatalf("with one of the two, %d reads were begun", n)
			}
			order[1](s)
			(<-updates)()
			if n := asks(src); n != 1 || !noteIsWhole(s.itemCard(lightNoteID)) || s.itemCard(lightNoteID).Content != whole {
				t.Fatalf("with both: %d reads, whole %v", n, noteIsWhole(s.itemCard(lightNoteID)))
			}
			// The stream went and came back: its opening is waited for again.
			s.Link = "reconnecting"
			s.notesLinkOf()
			src.bodies[lightNoteID] = source.NoteBody{Tag: noteTag(whole + "!"), Content: whole + "!"}
			s.applyWorkspace(lightCanvasOf(t, fx.Canvas, whole+"!"))
			s.notesDrawn()
			if n := asks(src); n != 1 {
				t.Fatalf("a stream that is away was read over: %d reads", n)
			}
		})
	}
}

// Until a note's words are all here nothing is wrong, only later; and what is held is not read again.
func TestACutNoteIsNeverWrittenAndItsBodyComesBehind(t *testing.T) {
	onEverySource(t, 1280, func(t *testing.T, sw *sourceWorld) {
		s, src := sw.s, fakeOf(t, sw.s)
		fx := loadFixture(t)
		whole := longNote("")
		reads := func() [][]string {
			src.mu.Lock()
			defer src.mu.Unlock()
			return slices.Clone(src.bodyAsks)
		}
		patches := func() int {
			src.mu.Lock()
			defer src.mu.Unlock()
			return len(src.patches)
		}
		says := func(words string) bool {
			return slices.ContainsFunc(sw.tt.Texts(), func(text string) bool { return strings.Contains(text, words) })
		}
		src.mu.Lock()
		src.bodies = map[string]source.NoteBody{lightNoteID: {Tag: noteTag(whole), Content: whole}}
		src.mu.Unlock()

		s.applyWorkspace(lightCanvasOf(t, fx.Canvas, whole))
		sw.settle() // drawn; the stream's opening frames are not in
		card := s.itemCard(lightNoteID)
		if card == nil || noteIsWhole(card) || s.notesWhole() || len(reads()) != 0 {
			t.Fatalf("before the opening is in: whole %v, reads %v", noteIsWhole(card), reads())
		}

		// The note says its rest is coming, and no editor opens on its head.
		s.openItem(lightNoteID)
		sw.settle()
		if !says("Reading the rest of this note") {
			t.Fatalf("a head is shown as the whole note: %q", sw.tt.Texts())
		}
		// Neither writer writes from a head.
		was := patches()
		edit := &noteEdit{id: lightNoteID, draft: "typed over a head"}
		s.noteEdit = edit
		s.saveNote(edit, card.Content)
		vault := s.vaultOf(lightNoteID)
		vault.add.raw = "new-key"
		s.addVaultRow(vault, nil, card)
		sw.settle()
		if patches() != was || s.noteEdit != edit || vault.add.error == "" {
			t.Fatalf("a head was written back: %d patches, editor %v, vault says %q", patches()-was, s.noteEdit != nil, vault.add.error)
		}
		s.noteEdit = nil
		// No second note is made for a slot that lies in a body not read yet.
		s.openItem("")
		s.makeRoomSecret("deep-slot")
		if !strings.Contains(s.deep.arts.roomErr, "Still reading") || s.item != "" {
			t.Fatalf("a secret was looked for in heads: %q, open %q", s.deep.arts.roomErr, s.item)
		}
		s.deep.arts.roomErr = ""
		// The board's search says it is still reading, and never that nothing matches.
		s.openBoard()
		s.board.query = "zanzibar"
		sw.settle()
		if !says("Still reading this workspace's notes") || says("Nothing matches") {
			t.Fatalf("the search found less and did not say so: %q", sw.tt.Texts())
		}

		// The opening is in: one read, of this note.
		s.notesLink(true)
		sw.settle()
		if got := reads(); len(got) != 1 || !slices.Equal(got[0], []string{lightNoteID}) {
			t.Fatalf("reads: %v", got)
		}
		if card = s.itemCard(lightNoteID); !noteIsWhole(card) || card.Content != whole || !s.notesWhole() {
			t.Fatal("the body did not come")
		}
		if says("Still reading this workspace's notes") || says("Nothing matches") {
			t.Fatalf("the search does not find the word in the body: %q", sw.tt.Texts())
		}
		s.closeBoard()
		s.makeRoomSecret("deep-slot")
		if s.item != lightNoteID {
			t.Fatalf("the slot's own note was not opened: %q (%q)", s.item, s.deep.arts.roomErr)
		}
		sw.settle()
		if says("Reading the rest of this note") {
			t.Fatal("a whole note still says its rest is coming")
		}

		// The same document again (a stream that came back): whole at once, nothing read.
		s.applyWorkspace(lightCanvasOf(t, fx.Canvas, whole))
		if !s.notesWhole() {
			t.Fatal("a body that is held was let go")
		}
		// Words written here come back cut: they are held already.
		words := longNote("and one more line\n")
		edit = &noteEdit{id: lightNoteID, draft: words}
		s.noteEdit = edit
		s.saveNote(edit, whole)
		sw.settle()
		if patches() != was+1 {
			t.Fatalf("a whole note was not saved: %d patches", patches()-was)
		}
		s.applyWorkspace(lightCanvasOf(t, fx.Canvas, words))
		sw.settle()
		if !s.notesWhole() || s.itemCard(lightNoteID).Content != words || len(reads()) != 1 {
			t.Fatalf("its own words were read again: %v", reads())
		}

		// Changed elsewhere: that note is read again, once it was drawn.
		other := longNote("written on another device\n")
		src.mu.Lock()
		src.bodies[lightNoteID] = source.NoteBody{Tag: noteTag(other), Content: other}
		src.mu.Unlock()
		s.applyWorkspace(lightCanvasOf(t, fx.Canvas, other))
		if s.notesWhole() || len(reads()) != 1 {
			t.Fatalf("before it was drawn: whole %v, reads %v", s.notesWhole(), reads())
		}
		sw.settle()
		if got := reads(); len(got) != 2 || s.itemCard(lightNoteID).Content != other {
			t.Fatalf("a changed note: reads %v", got)
		}

		// The machine answers another body than the document names (it changed again meanwhile): asked once, not in a loop.
		s.applyWorkspace(lightCanvasOf(t, fx.Canvas, longNote("a third\n")))
		sw.settle()
		sw.settle()
		if got := reads(); len(got) != 3 || s.notesWhole() {
			t.Fatalf("a body that is not the document's: reads %v, whole %v", got, s.notesWhole())
		}
	})
}

// The bodies held are the open workspace's and the last few visited; a note that went is let go.
func TestTheBodiesHeldAreBounded(t *testing.T) {
	var n noteBodies
	body := source.NoteBody{Tag: "t", Content: "words"}
	for _, workspace := range []string{"w1", "w2", "w3", "w4", "w5"} {
		n.keep(workspace, "note-of-"+workspace, body)
		n.keep(workspace, "gone-from-"+workspace, body)
		n.visit(workspace, map[string]bool{"note-of-" + workspace: true})
	}
	if _, ok := n.of("note-of-w1"); ok || len(n.held) != noteBodiesKept {
		t.Fatalf("a workspace visited five ago is still held: %d workspaces", len(n.held))
	}
	if _, ok := n.of("note-of-w2"); !ok {
		t.Fatal("a workspace visited lately was let go")
	}
	if _, ok := n.of("gone-from-w5"); ok {
		t.Fatal("a note the document no longer has is still held")
	}
	// Back at one of them: it is the newest, and the oldest of the rest goes.
	n.visit("w2", map[string]bool{"note-of-w2": true})
	n.keep("w6", "note-of-w6", body)
	n.visit("w6", map[string]bool{"note-of-w6": true})
	if _, ok := n.of("note-of-w2"); !ok {
		t.Fatal("the workspace gone back to was let go")
	}
	if _, ok := n.of("note-of-w3"); ok {
		t.Fatal("the oldest was kept over the one gone back to")
	}
}
