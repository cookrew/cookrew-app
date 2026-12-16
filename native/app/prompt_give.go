package app

import (
	"context"
	"math"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/transfer"
	"github.com/egoist/mygo/ui"
)

// WHAT IS DRAGGED IN FROM ANOTHER APP (owner, 2026-12-08): files already went
// into the prompt; now words do too, and any agent's face takes the same.
//   - Words (selected text, a link) dropped on the box or the folded face are
//     written into the draft, where the caret would end: they wait there, nothing is sent.
//   - A picture handed over as its bytes (a PNG, as a screenshot tool drags one)
//     is saved and rides at the end, as a pasted one does.
//   - Files (a picture, a video, any document) go in as the paperclip's picks do (prompt_drop.go).
//   - Dropped on an agent's face, wherever it is drawn (the crew, the bar, a
//     workspace's tile, its card, its full view), the box opens on that agent
//     with the drop in its draft. Still nothing is sent: Enter does that.

// giveDrop is what the box, the folded face and every agent's face take from another app.
var giveDrop = transfer.DropOptions{Formats: []transfer.Format{transfer.FileList, transfer.PNG, transfer.Text, transfer.URIList}}

// dropped is a drop from another app as the prompt takes it: files, else pictures, else words.
type dropped struct {
	files    []string
	pictures [][]byte // PNG
	words    string
}

func (d dropped) empty() bool { return len(d.files) == 0 && len(d.pictures) == 0 && d.words == "" }

// droppedOf reads a drop: its files first (a Finder drag also offers their names as text),
// then pictures handed over as bytes, then its words, then the links it carries.
func droppedOf(data transfer.Data) dropped {
	if files, err := data.Files(); err == nil && len(files) > 0 {
		return dropped{files: files}
	}
	var out dropped
	for _, item := range data.Items() {
		if b, err := item.Read(transfer.PNG); err == nil && len(b) > 0 {
			out.pictures = append(out.pictures, b)
		}
	}
	if len(out.pictures) > 0 {
		return out
	}
	if b, err := data.Read(transfer.Text); err == nil {
		out.words = oneLineWords(string(b))
	}
	if out.words == "" {
		if urls, err := data.URLs(); err == nil {
			out.words = oneLineWords(strings.Join(urls, " "))
		}
	}
	return out
}

// oneLineWords is dropped words as the one-line box holds them: its lines joined by a
// space, as a paste into a one-line field joins them, the ends trimmed.
func oneLineWords(text string) string {
	lines := strings.FieldsFunc(text, jsLineTerm)
	kept := lines[:0]
	for _, l := range lines {
		if l = strings.TrimFunc(l, isJSSpace); l != "" {
			kept = append(kept, l)
		}
	}
	return strings.Join(kept, " ")
}

// withDroppedWords writes words at the end of the draft's words, a space apart, the pictures still riding after.
func withDroppedWords(draft, words string) string {
	if words == "" {
		return draft
	}
	shown := shownWords(draft)
	gap := ""
	if rs := []rune(shown); len(rs) > 0 && !isJSSpace(rs[len(rs)-1]) {
		gap = " "
	}
	return withShownWords(draft, shown+gap+words)
}

// dropOffersFiles says whether a drag over the box carries files or pictures (DROP TO ATTACH),
// or only words (DROP INTO THE PROMPT).
func dropOffersFiles(o transfer.Offer) bool {
	return slices.Contains(o.Formats, transfer.FileList) || slices.Contains(o.Formats, transfer.PNG)
}

// takesDrops makes el take what is dragged in from another app, handing a drop to give.
// It reports whether a drag is over el now, and whether that drag carries files.
// el must be keyed already: a key set after the read loses the drop (prompt_box.go).
func takesDrops(el ui.Element, give func(dropped)) (over, files bool) {
	offer, over := ui.DataDragOver(el, giveDrop)
	if drop, ok := ui.DropData(el, giveDrop); ok {
		if d := droppedOf(drop.Data); !d.empty() {
			give(d)
		}
	}
	return over, over && dropOffersFiles(offer)
}

// giveDropped puts a drop into the draft of to (named name): files and pictures attached,
// words written in. Nothing is sent.
func (s *Store) giveDropped(to, name string, d dropped) {
	switch {
	case len(d.files) > 0:
		s.promptDropped(to, name, d.files)
	case len(d.pictures) > 0:
		if to != "" && s.p2ServedOf(to) != nil {
			s.promptError("Screenshots stay on this machine: " + name + " runs elsewhere.")
			return
		}
		s.attachPictures(to, d.pictures)
	case d.words != "":
		// The box showing this draft takes them in its input, the caret after them; else the draft does.
		if cur, _ := s.promptTo(); s.pr.open && cur == to && s.pr.bufFor == to {
			s.pr.dropWords, s.pr.dropFor = withDroppedWords(s.pr.dropWords, d.words), to
			return
		}
		dr := s.promptDraft(to)
		*dr = withDroppedWords(*dr, d.words)
	}
}

// takeDroppedWords puts words dropped on the box into its input (in, showing to's draft) as an
// edit of its own: at the end of the words, a space apart, the caret after them; Undo takes them out.
// Words for a draft the box no longer shows go into that draft.
func (s *Store) takeDroppedWords(in ui.Element, to string) {
	p := &s.pr
	words, at := p.dropWords, p.dropFor
	if words == "" {
		return
	}
	p.dropWords, p.dropFor = "", ""
	if at != to {
		dr := s.promptDraft(at)
		*dr = withDroppedWords(*dr, words)
		return
	}
	gap := ""
	if rs := []rune(p.shown); len(rs) > 0 && !isJSSpace(rs[len(rs)-1]) {
		gap = " "
	}
	in.ReplaceText(utf8.RuneCountInString(p.shown), math.MaxInt, gap+words)
}

// attachPictures saves pictures handed over as PNG bytes and puts them in the draft of to.
func (s *Store) attachPictures(to string, images [][]byte) {
	stamp := strconv.FormatInt(time.Now().UnixMilli(), 10)
	s.attachInto(to, func(ctx context.Context, pr source.Prompting) ([]string, error) {
		var paths []string
		for i, b := range images {
			st := stamp
			if len(images) > 1 {
				st += "-" + strconv.Itoa(i+1)
			}
			p, err := saveAttachment(ctx, pr, imageAttachmentName("image/png", st), b)
			if err != nil {
				return paths, err
			}
			paths = append(paths, p)
		}
		return paths, nil
	})
}

// agentTakesDrops makes an agent's face (el, keyed) take a drop from another app for that
// agent: the box opens on it with the drop in its draft (giveToAgent). It reports whether a
// drag is over the face now, for its ring.
func (s *Store) agentTakesDrops(el ui.Element, id, name string) bool {
	over, _ := takesDrops(el, func(d dropped) { s.giveToAgent(id, name, d) })
	return over
}

// giveToAgent aims the box at agent id, opens it, and puts the drop in its draft. An agent of
// another workspace of this machine brings its crew up first: the box speaks to the crew in front.
func (s *Store) giveToAgent(id, name string, d dropped) {
	if s.roomChatOn() {
		// The room's box shows the room's draft (room_chat.go): the drop goes there, with the agent's @.
		s.roomAddress(id)
		s.openPrompt()
		s.giveDropped("", name, d)
		return
	}
	if !slices.ContainsFunc(s.promptRows(), func(r whoRow) bool { return r.ID == id }) {
		if ws := s.workspaceOfAgent(id); ws != "" {
			s.openCrew(ws)
		}
	}
	s.pickAgent(id)
	s.openPrompt()
	s.giveDropped(id, name, d)
}

// workspaceOfAgent is the id of this machine's workspace agent id is in ("" when none is).
func (s *Store) workspaceOfAgent(id string) string {
	for _, ws := range s.localWorkspaces() {
		for _, a := range ws.Agents {
			if a.ID == id {
				return ws.ID
			}
		}
	}
	return ""
}
