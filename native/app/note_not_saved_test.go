package app

import "testing"

// A save the machine refuses must not pass for a kept one: the card showed the
// new words until the next read of the machine put the old ones back, and what
// was typed was gone (console QA, 12-20). The card keeps what the machine
// holds and the editor opens again on the words typed.
func TestARefusedNoteSaveKeepsWhatWasTyped(t *testing.T) {
	r := newCardsRig(t)
	card := r.s.itemCard("rr-note")
	if card == nil {
		t.Fatal("the fixture has no note")
	}
	was := card.Content
	r.s.openItem("rr-note")
	r.src.noteErr = true
	e := &noteEdit{id: "rr-note", draft: was + "\nmore", typed: "typed words"}
	r.s.noteEdit = e
	r.s.saveNote(e, was)
	r.pump("the refusal", func() bool { return r.s.Err != "" })
	if got := r.s.itemCard("rr-note").Content; got != was {
		t.Fatalf("the card shows words the machine never took: %q", got)
	}
	if r.s.noteEdit == nil || r.s.noteEdit.draft != "typed words" || r.s.noteEdit.busy {
		t.Fatalf("the editor did not open again on what was typed: %+v", r.s.noteEdit)
	}

	// A person who moved on is left where they are.
	e2 := r.s.noteEdit
	e2.typed = "again"
	r.s.Err = ""
	r.s.saveNote(e2, was)
	r.s.openItem("")
	r.pump("the second refusal", func() bool { return r.s.Err != "" })
	if r.s.noteEdit != nil {
		t.Fatal("a refused save opened an editor on a card that is no longer in view")
	}
	if got := r.s.itemCard("rr-note").Content; got != was {
		t.Fatalf("the card kept unsaved words: %q", got)
	}
}
