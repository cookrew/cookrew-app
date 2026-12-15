package app

import (
	"context"
	"regexp"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"

	"github.com/egoist/mygo/ui"
)

// RENAME BY HAND (zoom/NameEdit.tsx, name-edit.ts, name-edit.css): a card's
// name, wherever it is drawn, becomes a field in place on a double-click;
// Enter or blur saves, Esc cancels. The save is cookrewd's one rename path
// (node:rename): a clash is answered in the words `cookrew rename` uses.

const (
	doubleMs = 300 * time.Millisecond
	sayMs    = 4000 * time.Millisecond
	showMs   = 8000 * time.Millisecond
	// agentNameMax is shared/agent-name.ts · AGENT_NAME_MAX.
	agentNameMax = 40
)

// emptyNameError is shared/rename-plan.ts · EMPTY_NAME_ERROR.
const emptyNameError = "A name needs at least one letter or digit."

var (
	controlRun = regexp.MustCompile(`[\x00-\x1f\x7f]+`)
	spaceRun   = regexp.MustCompile(`[` + jsSpace + `]+`)
)

// cleanAgentName is shared/agent-name.ts · cleanAgentName.
func cleanAgentName(raw string) string {
	flat := jsTrim(spaceRun.ReplaceAllString(controlRun.ReplaceAllString(raw, " "), " "))
	runes := []rune(flat)
	if len(runes) > agentNameMax {
		runes = runes[:agentNameMax]
	}
	return jsTrim(string(runes))
}

// commitPlan is name-edit.ts · planCommit: close, refuse (with words) or save (a name).
type commitPlan struct{ kind, text string }

func planCommit(draft, current string) commitPlan {
	name := cleanAgentName(draft)
	if name == "" {
		return commitPlan{"refuse", emptyNameError}
	}
	if name == current {
		return commitPlan{kind: "close"}
	}
	return commitPlan{"save", name}
}

// nameEditState is name-edit.ts · NameEditState.
type nameEditState struct {
	Editing bool    `json:"editing"`
	Draft   string  `json:"draft"`
	Saving  bool    `json:"saving"`
	Error   *string `json:"error"`
	Shown   *string `json:"shown"`
}

type nameAction struct {
	Type     string `json:"type"`
	Name     string `json:"name,omitempty"`
	Draft    string `json:"draft,omitempty"`
	Error    string `json:"error,omitempty"`
	KeepOpen bool   `json:"keepOpen,omitempty"`
}

// nameEditReducer is name-edit.ts · nameEditReducer.
func nameEditReducer(st nameEditState, a nameAction) nameEditState {
	switch a.Type {
	case "start":
		return nameEditState{Editing: true, Draft: a.Name}
	case "type":
		st.Draft, st.Error = a.Draft, nil
		return st
	case "cancel":
		if st.Saving {
			return st
		}
		return nameEditState{}
	case "reset":
		return nameEditState{}
	case "saving":
		st.Saving, st.Error = true, nil
		return st
	case "saved":
		return nameEditState{Shown: ptr(a.Name)}
	case "refused":
		if a.KeepOpen {
			st.Saving, st.Error = false, ptr(a.Error)
			return st
		}
		return nameEditState{Error: ptr(a.Error)}
	case "settled":
		if st.Editing {
			return st
		}
		return nameEditState{}
	}
	return st
}

// The places a card's name is drawn. Each place is a field of its own, as each
// useNameEdit is (NameEdit.tsx): a card open over the crew draws the name twice,
// and one state for both opened two fields, focused the one under the card,
// and closed both on the press into the one in sight.
const (
	nameAtCrew = "crew"    // under the face on the agents stop (ZoomParts.tsx · title)
	nameAtCard = "card"    // the open card (AgentCard.tsx · title)
	nameAtFull = "full"    // the full view's head (StageView.tsx · NameHost menu): ⋯ → Rename lands here
	nameAtBar  = "bar"     // the bar's card (m17_bar.go)
	nameAtDesk = "devices" // the devices stop's pick card (devices_hands.go)
	nameAtPet  = "pet"     // a troop pet's card (pet_cards.go)
)

// nameKey is the state's key: the card and the place.
func nameKey(id, host string) string { return host + "\x00" + id }

// osDoubleClick is the system's double-click window (platform.DefaultDoubleClick;
// macOS: about half a second), longer than doubleMs, the press's wait.
var osDoubleClick = 500 * time.Millisecond

// nameClick is the last click on a name: which card, where, when.
type nameClick struct {
	id, host string
	at       time.Time
}

// nameEdit is one place's field: the reducer's state and NameEdit.tsx's refs.
type nameEdit struct {
	st         nameEditState
	phase      string // idle, editing, saving
	generation int
	clickGen   int
	settleGen  int
	fresh      bool // just opened: the whole name is selected
}

func (s *Store) nameEditOf(id, host string) *nameEdit {
	if s.cards.names == nil {
		s.cards.names = map[string]*nameEdit{}
	}
	key := nameKey(id, host)
	e := s.cards.names[key]
	if e == nil {
		e = &nameEdit{phase: "idle"}
		s.cards.names[key] = e
	}
	return e
}

// nameOpen is whether id's name at host is a field or says a refusal: the
// place drawing it lifts it over its neighbours (name-edit.css · z-index 5, 44).
func (s *Store) nameOpen(id, host string) bool {
	e := s.cards.names[nameKey(id, host)]
	return e != nil && (e.st.Editing || e.st.Error != nil)
}

func (e *nameEdit) dispatch(s *Store, a nameAction) {
	e.st = nameEditReducer(e.st, a)
	// The saved name until the card wears it; a refusal on a closed field for a moment.
	if !e.st.Editing && (e.st.Shown != nil || e.st.Error != nil) {
		e.settleGen++
		gen, wait := e.settleGen, showMs
		if e.st.Error != nil {
			wait = sayMs
		}
		time.AfterFunc(wait, func() {
			s.update(func() {
				if e.settleGen == gen {
					e.st = nameEditReducer(e.st, nameAction{Type: "settled"})
				}
			})
		})
	}
}

// startRename opens the field of id's name at host (⋯ → Rename, a double-click).
func (s *Store) startRename(id, host, name string) {
	e := s.nameEditOf(id, host)
	if e.phase != "idle" {
		return
	}
	e.phase, e.fresh = "editing", true
	e.generation++
	e.clickGen++
	e.dispatch(s, nameAction{Type: "start", Name: name})
}

func (s *Store) commitRename(id, host, name, how string) {
	e := s.nameEditOf(id, host)
	if e.phase != "editing" {
		return
	}
	plan := planCommit(e.st.Draft, name)
	keepOpen := how == "enter"
	switch plan.kind {
	case "close":
		e.phase = "idle"
		e.dispatch(s, nameAction{Type: "cancel"})
		return
	case "refuse":
		if !keepOpen {
			e.phase = "idle"
		}
		e.dispatch(s, nameAction{Type: "refused", Error: plan.text, KeepOpen: keepOpen})
		return
	}
	e.phase = "saving"
	e.dispatch(s, nameAction{Type: "saving"})
	mine := e.generation
	src, ok := s.src.(source.Renamer)
	save := func(ctx context.Context) (source.RenameOutcome, error) {
		if !ok {
			return source.RenameOutcome{Error: "Restart Cookrew to rename here: this build cannot yet."}, nil
		}
		return src.RenameNode(ctx, id, plan.text)
	}
	cardCall(s, save, func(out source.RenameOutcome, err error) {
		if e.generation != mine || e.phase != "saving" {
			return
		}
		if err != nil {
			out = source.RenameOutcome{Error: err.Error()}
		}
		if out.OK {
			e.phase = "idle"
			e.dispatch(s, nameAction{Type: "saved", Name: out.Name})
			return
		}
		if keepOpen {
			e.phase = "editing"
		} else {
			e.phase = "idle"
		}
		e.dispatch(s, nameAction{Type: "refused", Error: out.Error, KeepOpen: keepOpen})
	})
}

func (s *Store) cancelRename(id, host string) {
	e := s.nameEditOf(id, host)
	if e.phase != "editing" {
		return
	}
	e.phase = "idle"
	e.dispatch(s, nameAction{Type: "cancel"})
}

// nameClickOrDouble is name-edit.ts · clickOrDouble on the name at host. One
// click presses after doubleMs; a double-click renames, even after the press
// fired (the system's window is longer than ours). The browser counts a click
// run by the pointer, not the element: when the press opened the card over
// the name, the second click lands on the card's name, and renames there. MyGo
// counts a run per element, so a second click on another place of the same
// card, inside the system's window, is that double-click.
func (s *Store) nameClickOrDouble(e *nameEdit, id, host, name string, double bool, press func()) {
	last := s.cards.nameClick
	now := time.Now()
	s.cards.nameClick = nameClick{id: id, host: host, at: now}
	if double || (last.id == id && last.host != host && now.Sub(last.at) < osDoubleClick) {
		e.clickGen++
		s.startRename(id, host, name)
		return
	}
	if press == nil || e.phase != "idle" {
		return
	}
	e.clickGen++
	gen := e.clickGen
	time.AfterFunc(doubleMs, func() {
		s.update(func() {
			if e.clickGen == gen {
				press()
			}
		})
	})
}

// nameLook is how a name is drawn where it stands.
type nameLook struct {
	font   string
	size   float32
	weight int
	color  ui.Color
	width  float32 // the most the field may take (.cr-name-input · max-width)
}

// nameFieldWidth is .cr-name-input's: as wide as its words (field-sizing:
// content), never under 6ch, never over the place's width, plus the padding
// and border its negative margin gives back.
func nameFieldWidth(c *ui.Context, look nameLook, draft string) float32 {
	span := ui.Span{Font: look.font, Size: look.size, Weight: look.weight}
	span.Text = draft
	words, _ := c.MeasureText(0, span)
	span.Text = "000000"
	six, _ := c.MeasureText(0, span)
	inner := max(words+2, six) // +2: the caret at the end
	if look.width > 0 {
		inner = min(inner, look.width)
	}
	return inner + 2*(5+1)
}

// nameAlertWidth is .cr-name-error's: as wide as its words (max-content), up
// to 320, the padding and border included.
func nameAlertWidth(c *ui.Context, k Ink, say string) float32 {
	words, _ := c.MeasureText(0, ui.Span{Text: say, Font: k.mono(), Size: 11, Weight: 500})
	return min(words+1, 320-2*(7+1)) + 2*(7+1)
}

// nameHostWith draws id's name at host, or its field: one click presses
// (after the double-click window), a double-click renames. draw is the
// caller's own drawing of the name at rest.
func (s *Store) nameHostWith(c *ui.Context, k Ink, host, id, name string, look nameLook, press func(), draw func(shown string) ui.Element) {
	e := s.nameEditOf(id, host)
	if e.st.Shown != nil && *e.st.Shown == name {
		e.st = nameEditReducer(e.st, nameAction{Type: "settled"})
	}
	col := ui.Column(c.Key("name-host-" + host + "-" + id))
	if e.st.Editing || e.st.Error != nil {
		col.ZIndex(5) // over the words beside it, which its refusal falls on
	}
	col.Children(func() {
		if e.st.Editing {
			// .cr-name-input: its margin gives back its padding and border, so the words stay where they stood.
			in := imeTextInputBase(c.Key("rename-"+host+"-"+id), &e.st.Draft).Font(look.font).FontSize(look.size).FontWeight(look.weight).
				TextColor(k.Ink).CaretColor(k.Ink).Background(k.Paper).Border(1, k.Ink).Radius(k.R(4)).Padding(1, 5).Margin(-2, -6).
				Width(nameFieldWidth(c, look, e.st.Draft)).InsetShadow(0, 0, 0, 3, k.Wait.Alpha(0.22)).ReadOnly(e.st.Saving).
				Label("Rename " + name)
			if e.st.Error != nil {
				in.Border(1, k.Wait)
			}
			if e.fresh {
				// Opened: the whole name selected, so typing replaces it.
				e.fresh = false
				in.Focus().SetTextSelection(0, len([]rune(e.st.Draft)))
			}
			if in.Changed() && e.st.Error != nil {
				e.dispatch(s, nameAction{Type: "type", Draft: e.st.Draft})
			}
			switch {
			case in.Submitted():
				s.commitRename(id, host, name, "enter")
			case in.Shortcut(0, ui.KeyEscape):
				s.cancelRename(id, host)
			case in.FocusLeft():
				s.commitRename(id, host, name, "blur")
			}
		} else {
			shown := name
			if e.st.Shown != nil {
				shown = *e.st.Shown
			}
			var t ui.Element
			if draw != nil {
				t = draw(shown)
			} else {
				t = ui.Text(c, shown).Font(look.font).FontSize(look.size).FontWeight(look.weight).TextColor(look.color).SingleLine().Width(look.width)
			}
			t.Key("name-" + id).Tooltip("Double-click to rename")
			switch {
			case t.DoubleClicked():
				s.nameClickOrDouble(e, id, host, name, true, press)
			case t.Clicked():
				s.nameClickOrDouble(e, id, host, name, false, press)
			}
		}
		if e.st.Error != nil {
			// .cr-name-error: said under the name, over what is there, taking no press and no room.
			ui.Text(c, *e.st.Error).Font(k.mono()).FontSize(11).FontWeight(500).LineHeight(1.35).TextColor(k.Wait).Background(k.Paper).
				Border(1, k.Wait.Alpha(0.45)).Radius(k.R(4)).Shadow(0, 2, 8, 0, k.shadow(ui.RGB(0, 0, 0).Alpha(0.18))).Padding(3, 7).Wrap().
				Width(nameAlertWidth(c, k, *e.st.Error)).
				Attach(ui.AnchorBottomLeft, ui.AnchorTopLeft).Top(5).Left(-6).ZIndex(60).PassThrough().Label("alert: " + *e.st.Error)
		}
	})
}
