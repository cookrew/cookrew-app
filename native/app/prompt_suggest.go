package app

import (
	"slices"
	"strings"
	"unicode/utf8"

	"github.com/egoist/mygo/ui"
)

// "@…" and "#…" offer what they could become while the box has the focus: ↑ ↓ move, ⏎ or Tab
// takes one, Esc puts the list away until the words change, a tap takes one and the box keeps
// the focus. What is taken is the whole name and a space; sent, it is said as the command that
// reaches it (prompt_refs.go · saidAs).
//
// ONE PICKER FOR @ AND # (owner 12-17: 「@ 弹窗，第一个图这种形式可以退役掉，统一采用第二个图这种，
// 直接能搜索到对应的agent，也可以选不同的harness；同理把#也改成可以把SHELF里面的artifact给关联到，
// 但是行为不变」). The list looks like the "Send to…" picker (prompt_menus.go · whoPicker): faces,
// names, their state, in groups; the words after the sigil are its search. "@" also offers NEW
// AGENT, one row a harness: taken, the box makes that agent (on the chat page too, where words
// with no @ wait at the foot). "#" lists the Shelf's notes and browsers in the Shelf's order, and
// is still said as the command that reaches the one named.
//
// ONE WAY TO A NEW AGENT (owner 12-18 L302: 「从inputbox开头@和打完一段再@，是两种不同的popout，理应
// 合并，包括说在胶囊中选agents再点new agent，都是走一种交互」): an "@" anywhere in the words, the
// capsule's + NEW and BENCH's + all pick a harness the same way (pickNewHarness). The words typed so
// far stay; the capsule's agents half wears the harness in a dashed ring (dock_merged.go ·
// dockAgentsIcon); Enter or Send makes the agent on the words waiting on the Active board and these.

const (
	// promptSuggestAgents is how many agents an "@" offers at most (the list scrolls).
	promptSuggestAgents = 8
	promptSuggestArts   = 8
	promptSuggestW      = 300.0
)

// promptSuggestion is one row the pending "@…" or "#…" could become.
type promptSuggestion struct {
	name string
	// kind is "agent", "new" (a harness: a new agent of it), or the artifact's ("note", "browser").
	kind               string
	id, status, preset string
	orch               bool
}

// promptSuggest is the list as one frame drew it: the pending name, its options and the one ⏎ takes.
type promptSuggest struct {
	pending *pendingRef
	options []promptSuggestion
	chosen  int
}

func (g promptSuggest) shown() bool { return g.pending != nil && len(g.options) > 0 }

// suggestionsIn is what the words' pending name could become: among the crew (those who need you
// first, then the latest active) and a new agent of each harness, wherever the "@" stands; or
// among the workspace's notes and browsers.
func suggestionsIn(words string, rows []whoRow, arts []promptArtifact, harnesses []string) (*pendingRef, []promptSuggestion) {
	ats := make([]string, len(rows))
	for i, r := range rows {
		ats[i] = r.Name
	}
	hashes := make([]string, len(arts))
	for i, a := range arts {
		hashes[i] = a.Name
	}
	pend := pendingName(words, append(slices.Clone(ats), harnesses...), hashes)
	if pend == nil {
		return nil, nil
	}
	var out []promptSuggestion
	if pend.sigil == "#" {
		for _, i := range suggestionsFor(pend.query, hashes, promptSuggestArts) {
			out = append(out, promptSuggestion{name: arts[i].Name, kind: arts[i].Kind, id: arts[i].ID})
		}
		return pend, out
	}
	for _, i := range suggestionsFor(pend.query, ats, len(ats)) {
		r := rows[i]
		out = append(out, promptSuggestion{name: r.Name, kind: "agent", id: r.ID, status: r.Status, preset: r.Preset, orch: r.Orch})
	}
	// Those who need you first; then the latest active, the matches' own order kept among equals.
	active := map[string]float64{}
	for _, r := range rows {
		active[r.ID] = r.LastActivityAt
	}
	slices.SortStableFunc(out, func(a, b promptSuggestion) int {
		if aw, bw := a.status == "waiting", b.status == "waiting"; aw != bw {
			if aw {
				return -1
			}
			return 1
		}
		switch {
		case active[a.id] > active[b.id]:
			return -1
		case active[a.id] < active[b.id]:
			return 1
		}
		return 0
	})
	out = out[:min(promptSuggestAgents, len(out))]
	for _, i := range suggestionsFor(pend.query, harnesses, len(harnesses)) {
		out = append(out, promptSuggestion{name: harnesses[i], kind: "new"})
	}
	return pend, out
}

// shelfFirst orders the workspace's notes and browsers as the Shelf does (pinned, the agent in
// full's, then the newest change), those the Shelf does not show after them in their own order.
func (s *Store) shelfFirst(arts []promptArtifact) []promptArtifact {
	ws := s.openWorkspace()
	if ws == nil || len(arts) < 2 {
		return arts
	}
	rank := map[string]int{}
	for i, it := range s.shelfOf(ws, s.chatStations(ws)) {
		rank[it.t.ID] = i
	}
	out := slices.Clone(arts)
	slices.SortStableFunc(out, func(a, b promptArtifact) int {
		ra, oka := rank[a.ID]
		rb, okb := rank[b.ID]
		switch {
		case oka && okb:
			return ra - rb
		case oka:
			return -1
		case okb:
			return 1
		}
		return 0
	})
	return out
}

// promptSuggestions is the list for this frame: none without the focus, or once Esc put it away for these words.
func (s *Store) promptSuggestions(focused bool, draft string, rows []whoRow) promptSuggest {
	p := &s.pr
	if !focused {
		return promptSuggest{}
	}
	pend, opts := suggestionsIn(p.toCaret(), rows, s.shelfFirst(s.promptArtifacts()), s.promptHarnesses())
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
		o := g.options[g.chosen]
		p.suggestTake, p.suggestKind, p.suggestTaking = o.name, o.kind, true
		return true
	case ui.KeyEscape:
		p.dismissed, p.dismissedAt = true, draft
		return true
	}
	return false
}

// promptSuggestList draws the picker 6 over the words' field, from its left. The box stands at x, y
// in the stage (w × h); the field's place in it is read from the last frame's layout.
func (s *Store) promptSuggestList(c *ui.Context, k Ink, g promptSuggest, x, y, w, h float64) {
	p := &s.pr
	in, box := p.inRef.Bounds(c), p.boxRef.Bounds(c)
	if !g.shown() || in.W == 0 || box.W == 0 {
		steadyGap(c)
		return
	}
	left, top := float32(x)+in.X-box.X, float32(y)+in.Y-box.Y
	if p.trayUp {
		top -= 32 + 8 // a phone's tray stands over the box: the list stands over it (owner 12-17 L260)
	}
	pw := min(promptSuggestW, float32(w)-16)
	left = max(8, min(left, float32(w)-pw-8))
	label := "Shelf"
	if g.pending.sigil == "@" {
		label = "Send to"
	}
	// prompt-face.css · .pf-who: 300 wide, 440 at most (never past the stage's top), 8 in, 14 round, the sumi lift.
	k.Panel(ui.Column(c.Key("prompt-suggest")).Absolute().Left(left).Bottom(float32(h)-top+6).
		Width(pw).MaxHeight(max(120, min(440, top-12))).Padding(8).Radius(k.R(14)).Background(k.Card).
		InsetShadow(0, 0, 0, 1, k.Hair2).Shadow(0, 10, 28, 0, k.shadow(ui.RGB(40, 30, 15).Alpha(0.1))), "menu").Label(label).
		// A press keeps the words' focus, and the agent they hold (onMouseDown · preventDefault).
		KeepFocus().Children(func() {
		ui.Scroll(c).Grow(1).Shrink(1).MinHeight(0).Children(func() {
			ui.Column(c).Children(func() {
				group := ""
				for i, o := range g.options {
					if t := suggestGroup(o); t != group {
						group = t
						// .pf-who-title: 10px/1.2, .12em, 8 6 4 round it.
						ui.Text(c, Caps(t)).Font(k.metaFace()).FontSize(10).LineHeight(1.2).LetterSpacing(1.2).TextColor(k.Muted).Height(12).Margin(6, 6, 6, 6)
					}
					s.promptSuggestRow(c, k, g, i, o)
				}
			})
		})
	})
}

// suggestGroup is the group a row stands in: needs you, agents, new agent, or the Shelf.
func suggestGroup(o promptSuggestion) string {
	switch {
	case o.kind == "new":
		return "new agent"
	case o.kind != "agent":
		return "shelf"
	case o.status == "waiting":
		return "needs you"
	}
	return "agents"
}

var suggestStatus = map[string]string{"waiting": "needs you", "working": "working", "done": "done", "offline": "offline"}

// promptSuggestRow is one row as the "Send to…" picker draws it: its face, the name, its state
// (an artifact's kind) at the right, and ⏎ on the row ⏎ takes, ringed in the ink.
func (s *Store) promptSuggestRow(c *ui.Context, k Ink, g promptSuggest, i int, o promptSuggestion) {
	p := &s.pr
	sub, col := suggestStatus[o.status], k.Muted
	switch {
	case o.kind == "new":
		sub = "new"
	case o.kind != "agent":
		sub = o.kind
	case o.status == "waiting":
		col = k.Wait
	}
	chosen := i == g.chosen
	h := float32(38)
	if k.sorbet != nil && o.kind == "agent" {
		h = 50
	}
	r := tapFeel(ui.Row(c).Height(h).Padding(0, 8, 2, 8).Gap(10).AlignItems(ui.Center).Radius(k.R(9)).Children(func() {
		ui.Box(c).Size(26, 26).Shrink(0).AlignItems(ui.Center).Justify(ui.Center).Children(func() { s.suggestFace(c, k, o) })
		if k.sorbet != nil && o.kind == "agent" {
			sorbetAgentName(c, k, o.name, s.agentMeta(k, o.id, o.preset))
		} else {
			ui.Text(c, o.name).Font(k.face()).FontSize(14).FontWeight(600).LineHeight(1.2).TextColor(k.Ink).Grow(1).Shrink(1).MinWidth(0).SingleLine()
		}
		if sub != "" {
			ui.Text(c, sub).Font(k.metaFace()).FontSize(10.5).LineHeight(1).TextColor(col).NoWrap().Shrink(0)
		}
		if chosen {
			ui.Text(c, "⏎").Font(Mono).FontSize(11).LineHeight(1).TextColor(k.Muted).Margin(0, 0, 0, -4).Shrink(0)
		}
	}).Key("suggest-"+o.kind+":"+o.name).Label(o.name+", "+suggestRowWord(o)).OnClick(func() {
		p.suggestTake, p.suggestKind, p.suggestTaking, p.focus = o.name, o.kind, true, true
	}), k.Ink, k.R(9))
	if r.Hovered() {
		r.Background(k.Paper2)
	}
	if chosen {
		r.InsetShadow(0, 0, 0, 1.5, k.Ink)
	}
}

// suggestRowWord is what a row is, for its label: the agent's state, "new agent", or the artifact's kind.
func suggestRowWord(o promptSuggestion) string {
	switch o.kind {
	case "agent":
		if w := suggestStatus[o.status]; w != "" {
			return "agent, " + w
		}
		return "agent"
	case "new":
		return "new agent"
	}
	return o.kind
}

// suggestFace is a row's 26 face: the agent's, a harness's mark in a dashed ring, or the artifact's tinted initial.
func (s *Store) suggestFace(c *ui.Context, k Ink, o promptSuggestion) {
	switch o.kind {
	case "agent":
		s.inkFace(c, FaceOf(o.id, HarnessOf(o.preset), o.status, o.orch, weightFor(26)), 26, o.status)
	case "new":
		newHarnessRing(c, k, o.name, 26)
	default:
		ui.Box(c).Size(22, 22).Radius(k.R(6)).Background(k.tintFill(o.id)).AlignItems(ui.Center).Justify(ui.Center).Children(func() {
			ui.Text(c, itemInitial(o.name)).Font(Mono).FontSize(10).FontWeight(600).LineHeight(1).TextColor(k.onTint(o.id))
		})
	}
}

// takeSuggestion makes the pending name the one taken, as an edit of its own (Undo brings back
// what was typed), the caret after it and its space: read against the words as they are now, up
// to the caret, so a name taken mid-sentence leaves the words after it where they were (owner
// 12-18 L322: 「@# 要求可以在 inputbox 任意位置唤起」). A harness taken is no name in the words:
// only the "@…" goes, the words around it stay, and the box makes a new agent of it.
func (s *Store) takeSuggestion(in ui.Element, rows []whoRow) {
	p := &s.pr
	if !p.suggestTaking {
		return
	}
	name, kind := p.suggestTake, p.suggestKind
	p.suggestTaking, p.suggestTake, p.suggestKind = false, "", ""
	caret := caretOf(in, p.shown)
	pend, _ := suggestionsIn(wordsTo(p.shown, caret), rows, s.promptArtifacts(), s.promptHarnesses())
	if pend == nil {
		return
	}
	// ReplaceText counts runes; the pending name's place is in UTF-16 units.
	at := utf8.RuneCountInString(u16Of(p.shown).slice(0, pend.start))
	if kind == "new" {
		in.ReplaceText(at, caret, "")
		s.pickNewHarness(name, rows)
		return
	}
	in.ReplaceText(at, caret, takenName(pend.sigil+name, p.shown, caret))
}

// atAgent puts "@name" in the box at its caret, as the "@" picker's agent row does, and gives
// the box the focus.
func (s *Store) atAgent(name string) {
	name = strings.TrimSpace(name)
	if name == "" {
		return
	}
	p := &s.pr
	p.atTake = "@" + name
	p.open, p.focus, p.who, p.tuneOpen = true, true, false, false
}

// takeAt puts a long press's "@name" in at the caret, a space before it unless the words there
// end with one, and after it unless they go on with one.
func (s *Store) takeAt(in ui.Element) {
	p := &s.pr
	if p.atTake == "" {
		return
	}
	name := p.atTake
	p.atTake = ""
	caret := caretOf(in, p.shown)
	in.ReplaceText(caret, caret, atInsert(name, p.shown, caret))
}

// atInsert is name as it goes in at caret in words: spaced from the words on both sides.
func atInsert(name, words string, caret int) string {
	rs := []rune(words)
	if caret > 0 && caret <= len(rs) && !isJSSpace(rs[caret-1]) {
		name = " " + name
	}
	return takenName(name, words, caret)
}

// takenName is the name as it goes in at the caret: a space after it, unless the words after the
// caret start with one already.
func takenName(name, words string, caret int) string {
	rs := []rune(words)
	if caret < len(rs) && isJSSpace(rs[caret]) {
		return name
	}
	return name + " "
}

// caretOf is the field's caret in runes, or the words' end while it selects (or is not built yet).
func caretOf(in ui.Element, words string) int {
	n := utf8.RuneCountInString(words)
	a, b := in.TextSelection()
	if a != b || b < 0 || b > n {
		return n
	}
	return b
}

// wordsTo is the words up to the caret (runes): where an "@…" or "#…" on its way is read.
func wordsTo(words string, caret int) string {
	rs := []rune(words)
	if caret < 0 || caret >= len(rs) {
		return words
	}
	return string(rs[:caret])
}

// toCaret is the box's words up to its caret as the field was last built; words the field has not
// been built with yet are read to their end.
func (p *promptBox) toCaret() string {
	if p.caretFor != p.shown {
		return p.shown
	}
	return wordsTo(p.shown, p.caret)
}

// pickNewHarness is "@" → NEW AGENT → harness, and the capsule's or BENCH's + NEW → harness: the
// box lets go of its agent (as the "Send to…" picker's new rows do) and its words make an agent of
// that harness, on the chat page too.
func (s *Store) pickNewHarness(h string, rows []whoRow) {
	p := &s.pr
	p.standIn = ""
	if viewed := s.promptViewed(rows); viewed != "" {
		s.letGo(viewed)
	}
	p.harness, p.newPick, p.focus, p.open = h, true, true, true
}

// pickNewFromList is a harness row of a list's + NEW: the list goes and the box takes the pick,
// as "@" would; the agent is made when the words are sent.
func (s *Store) pickNewFromList(h string) {
	if s.chatSheet == "bench" {
		s.chatSheet = "" // a phone's BENCH page: back to the chat page, whose box takes the words
	}
	_, rows := s.promptTo()
	s.pickNewHarness(h, rows)
}

// newPickHarness is the harness the capsule's agents half wears while a new agent is picked for
// the chat page's box, or "".
func (s *Store) newPickHarness() string {
	if !s.pr.newPick || !s.oneBarOn() || s.barAgent() != nil {
		return ""
	}
	return s.promptHarness()
}

// newHarnessRing is a harness's mark in a dashed ring, d across: a new agent not made yet, in the
// pickers, the lists' + NEW rows and the capsule's agents half alike.
func newHarnessRing(c *ui.Context, k Ink, h string, d float32) ui.Element {
	inner := d * 0.72
	return ui.Box(c).Size(d, d).Shrink(0).Radius(k.R(d / 2)).AlignItems(ui.Center).Justify(ui.Center).IgnoreInput(true).Children(func() {
		p2DashedRing(c, d, 1.5, k.Muted).Absolute().Left(0).Top(0)
		if HarnessGlyph(c, h, min(p2LogoSize, inner)) {
			return
		}
		if f := p2GlyphFace(HarnessOf(h)); f != nil {
			Avatar(c, f, inner)
		} else {
			newFace(c, h, inner)
		}
	})
}

// newPickPlaceholder is the box's hint once "@" picked a new agent's harness.
func newPickPlaceholder(harness string, narrow bool) string {
	if narrow {
		return "Task for the new " + harness + "…"
	}
	return "Describe a task for the new " + strings.TrimSpace(harness) + " agent…"
}
