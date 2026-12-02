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

// nameEdit is one card's field: the reducer's state and NameEdit.tsx's refs.
type nameEdit struct {
	st         nameEditState
	phase      string // idle, editing, saving
	generation int
	clickGen   int
	settleGen  int
	fresh      bool // just opened: the whole name is selected
}

func (s *Store) nameEditOf(id string) *nameEdit {
	if s.cards.names == nil {
		s.cards.names = map[string]*nameEdit{}
	}
	e := s.cards.names[id]
	if e == nil {
		e = &nameEdit{phase: "idle"}
		s.cards.names[id] = e
	}
	return e
}

func (e *nameEdit) dispatch(s *Store, name string, a nameAction) {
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

// startRename opens id's field (⋯ → Rename, a double-click).
func (s *Store) startRename(id, name string) {
	e := s.nameEditOf(id)
	if e.phase != "idle" {
		return
	}
	e.phase, e.fresh = "editing", true
	e.generation++
	e.clickGen++
	e.dispatch(s, name, nameAction{Type: "start", Name: name})
}

func (s *Store) commitRename(id, name, how string) {
	e := s.nameEditOf(id)
	if e.phase != "editing" {
		return
	}
	plan := planCommit(e.st.Draft, name)
	keepOpen := how == "enter"
	switch plan.kind {
	case "close":
		e.phase = "idle"
		e.dispatch(s, name, nameAction{Type: "cancel"})
		return
	case "refuse":
		if !keepOpen {
			e.phase = "idle"
		}
		e.dispatch(s, name, nameAction{Type: "refused", Error: plan.text, KeepOpen: keepOpen})
		return
	}
	e.phase = "saving"
	e.dispatch(s, name, nameAction{Type: "saving"})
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
			e.dispatch(s, name, nameAction{Type: "saved", Name: out.Name})
			return
		}
		if keepOpen {
			e.phase = "editing"
		} else {
			e.phase = "idle"
		}
		e.dispatch(s, name, nameAction{Type: "refused", Error: out.Error, KeepOpen: keepOpen})
	})
}

func (s *Store) cancelRename(id, name string) {
	e := s.nameEditOf(id)
	if e.phase != "editing" {
		return
	}
	e.phase = "idle"
	e.dispatch(s, name, nameAction{Type: "cancel"})
}

// nameLook is how a name is drawn where it stands.
type nameLook struct {
	font   string
	size   float32
	weight int
	color  ui.Color
	width  float32
}

// nameHost draws id's name, or its field: one click presses (after the
// double-click window), a double-click renames.
func (s *Store) nameHost(c *ui.Context, k Ink, id, name string, look nameLook, press func()) {
	s.nameHostWith(c, k, id, name, look, press, nil)
}

// nameHostWith is nameHost with the caller's own drawing of the name at rest.
func (s *Store) nameHostWith(c *ui.Context, k Ink, id, name string, look nameLook, press func(), draw func(shown string) ui.Element) {
	e := s.nameEditOf(id)
	if e.st.Shown != nil && *e.st.Shown == name {
		e.st = nameEditReducer(e.st, nameAction{Type: "settled"})
	}
	// A name the caller draws sizes to its words (the crew centres it); the field keeps look.width.
	col := ui.Column(c)
	if draw == nil {
		col.Width(look.width)
	}
	col.Children(func() {
		if e.st.Editing {
			in := imeTextInputBase(c.Key("rename-"+id), &e.st.Draft).Font(look.font).FontSize(look.size).FontWeight(look.weight).
				TextColor(k.Ink).CaretColor(k.Ink).Background(k.Paper).Border(1, k.Ink).Radius(4).Padding(1, 5).Width(look.width).
				InsetShadow(0, 0, 0, 3, k.Wait.Alpha(0.22)).Label("Rename " + name)
			if e.st.Error != nil {
				in.Border(1, k.Wait)
			}
			if e.fresh {
				// Opened: the whole name selected, so typing replaces it.
				e.fresh = false
				in.Focus().SetTextSelection(0, len([]rune(e.st.Draft)))
			}
			if in.Changed() && e.st.Error != nil {
				e.dispatch(s, name, nameAction{Type: "type", Draft: e.st.Draft})
			}
			switch {
			case in.Submitted():
				s.commitRename(id, name, "enter")
			case in.Shortcut(0, ui.KeyEscape):
				s.cancelRename(id, name)
			case in.FocusLeft():
				s.commitRename(id, name, "blur")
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
				e.clickGen++
				s.startRename(id, name)
			case t.Clicked() && press != nil && e.phase == "idle":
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
		}
		if e.st.Error != nil {
			ui.Text(c, *e.st.Error).Font(Mono).FontSize(11).FontWeight(500).LineHeight(1.35).TextColor(k.Paper).Background(k.Wait).
				Radius(4).Padding(3, 7).Wrap().MaxWidth(320).Margin(5, 0, 0, -6).Label("alert: " + *e.st.Error)
		}
	})
}
