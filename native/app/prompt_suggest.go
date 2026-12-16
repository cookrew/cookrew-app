package app

import (
	"math"
	"unicode/utf8"

	"github.com/egoist/mygo/ui"
)

// "@…" and "#…" offer the names they could become while the box has the focus
// (GlobalPrompt.tsx · the suggestion list; global-prompt.css · .cr-prompt-suggest):
// six at most over the words, ↑ ↓ move, ⏎ or Tab takes one, Esc puts the list
// away until the words change, a tap takes one and the box keeps the focus.
// What is taken is the whole name and a space; sent, it is said as the command
// that reaches it (prompt_refs.go · saidAs).

// promptSuggestion is one name the pending "@…" or "#…" could become.
type promptSuggestion struct{ name, kind string }

// promptSuggest is the list as one frame drew it: the pending name, its options and the one ⏎ takes.
type promptSuggest struct {
	pending *pendingRef
	options []promptSuggestion
	chosen  int
}

func (g promptSuggest) shown() bool { return g.pending != nil && len(g.options) > 0 }

// suggestionsIn is what the words' pending name could become, among the crew and the workspace's notes and browsers.
func suggestionsIn(words string, rows []whoRow, arts []promptArtifact) (*pendingRef, []promptSuggestion) {
	ats := make([]string, len(rows))
	for i, r := range rows {
		ats[i] = r.Name
	}
	hashes := make([]string, len(arts))
	for i, a := range arts {
		hashes[i] = a.Name
	}
	pend := pendingName(words, ats, hashes)
	if pend == nil {
		return nil, nil
	}
	var out []promptSuggestion
	if pend.sigil == "@" {
		for _, i := range suggestionsFor(pend.query, ats, 6) {
			out = append(out, promptSuggestion{rows[i].Name, "agent"})
		}
	} else {
		for _, i := range suggestionsFor(pend.query, hashes, 6) {
			out = append(out, promptSuggestion{arts[i].Name, arts[i].Kind})
		}
	}
	return pend, out
}

// promptSuggestions is the list for this frame: none without the focus, or once Esc put it away for these words.
func (s *Store) promptSuggestions(focused bool, draft string, rows []whoRow) promptSuggest {
	p := &s.pr
	if !focused {
		return promptSuggest{}
	}
	pend, opts := suggestionsIn(p.shown, rows, s.promptArtifacts())
	if pend == nil {
		p.suggestFor = ""
		return promptSuggest{}
	}
	// Another pending name starts at the first row.
	if key := pend.sigil + pend.query; p.suggestFor != key {
		p.suggestFor, p.suggestSel = key, 0
	}
	if len(opts) == 0 || (p.dismissed && p.dismissedAt == draft) {
		return promptSuggest{}
	}
	return promptSuggest{pending: pend, options: opts, chosen: min(p.suggestSel, len(opts)-1)}
}

// suggestKey takes the list's keys while it shows; the name ⏎ or Tab takes goes in as the field is built next.
func (s *Store) suggestKey(tk ui.TextKey, g promptSuggest, draft string) bool {
	p := &s.pr
	if !g.shown() {
		return false
	}
	switch tk.Key {
	case ui.KeyDown, ui.KeyUp:
		step := 1
		if tk.Key == ui.KeyUp {
			step = -1
		}
		n := len(g.options)
		p.suggestSel = (g.chosen + step + n) % n
		return true
	case ui.KeyEnter, ui.KeyTab:
		p.suggestTake, p.suggestTaking = g.options[g.chosen].name, true
		return true
	case ui.KeyEscape:
		p.dismissed, p.dismissedAt = true, draft
		return true
	}
	return false
}

// promptSuggestList draws the list 6 over the words' field, from its left. The box stands at x, y
// in the stage (w × h); the field's place in it is read from the last frame's layout.
func (s *Store) promptSuggestList(c *ui.Context, k Ink, g promptSuggest, x, y, w, h float64) {
	p := &s.pr
	in, box := p.inRef.Bounds(c), p.boxRef.Bounds(c)
	if !g.shown() || in.W == 0 || box.W == 0 {
		steadyGap(c)
		return
	}
	left, top := float32(x)+in.X-box.X, float32(y)+in.Y-box.Y
	label := "Notes and browsers"
	if g.pending.sigil == "@" {
		label = "Agents"
	}
	// .cr-prompt-menu.cr-prompt-suggest: 220 to 420 wide (24 short of the window), 4 in, 10 round,
	// the card's paper in a hairline ring and the 0 10 30 lift.
	ui.Column(c.Key("prompt-suggest")).Absolute().Left(left).Bottom(float32(h)-top+6).
		MinWidth(220).MaxWidth(min(420, float32(w)-24)).Padding(4).Radius(k.R(10)).Background(k.Card).
		InsetShadow(0, 0, 0, 1, k.Hair2).Shadow(0, 10, 30, 0, k.shadow(ui.RGB(40, 30, 15).Alpha(0.16))).Label(label).
		// A press keeps the words' focus, and the agent they hold (onMouseDown · preventDefault).
		KeepFocus().Children(func() {
		for i, o := range g.options {
			s.promptSuggestRow(c, k, g, i, o)
		}
	})
}

// promptSuggestRow is one name: its mark, the name (cut short with an ellipsis) and its kind in caps.
func (s *Store) promptSuggestRow(c *ui.Context, k Ink, g promptSuggest, i int, o promptSuggestion) {
	p := &s.pr
	icon, fg := o.kind, k.Ink
	if o.kind == "agent" {
		icon = "terminal"
	}
	if i == g.chosen {
		fg = k.Seal
	}
	// .cr-prompt-menu button: 7 10 in, 7 round, 12px/1.2 mono; the one ⏎ takes on the second paper, in the seal.
	// An agent shows who it is and what it is doing now: its face and its state (owner 12-16 UX
	// audit: a terminal mark and AGENT told nothing of who was busy or waiting).
	var who *whoRow
	if o.kind == "agent" {
		for _, r := range s.promptRows() {
			if r.Name == o.name {
				who = &r
				break
			}
		}
	}
	r := tapFeel(ui.Row(c).Padding(7, 10).Gap(8).Radius(k.R(7)).AlignItems(ui.Center).Children(func() {
		if who != nil {
			status := inkStatusOf(who.Status)
			s.inkFace(c, FaceOf(who.ID, who.Preset, status, who.Orch, "mini"), 18, status).Shrink(0)
		} else {
			k.CrGlyph(c, icon, k.InkSoft, 13).Shrink(0)
		}
		ui.Text(c, o.name).Font(Mono).FontSize(12).LineHeight(1.2).TextColor(fg).Grow(1).Shrink(1).MinWidth(0).SingleLine()
		tag, tagCol := Caps(o.kind), k.Muted
		if who != nil {
			if word := StatusWord(who.Status); word != "" {
				tag = word
				if col, _ := stateColor(k, who.Status); who.Status == "waiting" || who.Status == "working" {
					tagCol = col
				}
			}
		}
		ui.Text(c, tag).Font(Mono).FontSize(10).LineHeight(1).LetterSpacing(0.4).TextColor(tagCol).NoWrap().Shrink(0)
	}).Key("suggest-"+o.kind+":"+o.name).Label(o.name+", "+o.kind).OnClick(func() {
		p.suggestTake, p.suggestTaking, p.focus = o.name, true, true
	}), k.Ink, k.R(7))
	// .cr-prompt-menu button:hover: the second paper too.
	if i == g.chosen || r.Hovered() {
		r.Background(k.Paper2)
	}
}

// takeSuggestion makes the pending name the one taken, as an edit of its own (Undo brings back
// what was typed), the caret after it and its space: read against the words as they are now.
func (s *Store) takeSuggestion(in ui.Element, rows []whoRow) {
	p := &s.pr
	if !p.suggestTaking {
		return
	}
	name := p.suggestTake
	p.suggestTaking, p.suggestTake = false, ""
	pend, _ := suggestionsIn(p.shown, rows, s.promptArtifacts())
	if pend == nil {
		return
	}
	// ReplaceText counts runes; the pending name's place is in UTF-16 units.
	at := utf8.RuneCountInString(u16Of(p.shown).slice(0, pend.start))
	in.ReplaceText(at, math.MaxInt, pend.sigil+name+" ")
}
