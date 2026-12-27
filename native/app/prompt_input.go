package app

import (
	"math"

	"github.com/egoist/mygo/ui"
)

// The box's words and its tray (GlobalPrompt.tsx · the input; PromptExtras.tsx;
// VoiceBar.tsx · TermKeys; extras-pref.ts).

func (s *Store) promptInput(c *ui.Context, k Ink, to, name string, row whoRow, menu *WaitChoice, waiting bool, d *string, svc ui.Services, sug promptSuggest, rows []whoRow) {
	p := &s.pr
	ph := ""
	if s.listening() {
		ph = earSays("mac", p.ear.phase, p.ear.heard)
	}
	// A SHARED CARD (GlobalPrompt.tsx, dev 0.6.109): the box says it is the room's —
	// why words cannot be said, or the room's hint. Asked every frame: the box
	// holds the room while it shows its card (useCardRoom; p7_room_store.go).
	if hint := s.p4BoxHint(to, name); ph == "" {
		ph = hint
	}
	if ph == "" {
		var agent *placeholderAgent
		if to != "" {
			agent = &placeholderAgent{Name: name, Status: row.Status, Shell: s.recordless(&FleetAgent{ID: to})}
		}
		ws := ""
		if f := s.frontWorkspace(); f != nil {
			ws = f.Name
		}
		item := ""
		if it := s.attachedItem(to); it != nil {
			item = it.Name
		}
		ph = promptPlaceholder(agent, s.stopWord(), ws, item, waiting && menu == nil, hasWordsRow(menu))
		if p.narrow && agent != nil && s.barAgent() != nil && ph == "Reply to "+name+"…" {
			ph = "Reply…" // the capsule wears the agent's face (plan B, L279); the name ran past a phone's box
		}
		if p.narrow && ph == forNew {
			ph = forNewNarrow // the desk's words ran past a phone's box (owner 12-17 L260)
		}
		if agent == nil && s.looseOn() {
			// Sorbet calls the waiting words ideas ("@ an agent to send 2 ideas together"), desk and phone alike.
			switch {
			case p.narrow && k.sorbet != nil:
				ph = loosePlaceholderSorbetNarrow
			case p.narrow:
				ph = loosePlaceholderNarrow
			case k.sorbet != nil:
				ph = loosePlaceholderSorbet
			default:
				ph = loosePlaceholder
			}
		}
		if agent == nil && p.newPick {
			ph = newPickPlaceholder(s.promptHarness(), p.narrow)
		}
	}
	fs := float32(13)
	if k.sorbet != nil {
		fs = 15
	}
	ph = s.fitPlaceholder(c, k, ph, fs)
	key, label := "prompt-new", "Prompt for a new agent"
	if to != "" {
		key, label = "prompt-"+to, "Prompt "+name
	} else if s.looseOn() && !p.newPick {
		label = "Message the agents"
	}
	// The words wrap at the box's width and the box grows with them, a line at a time up to
	// promptLinesMax, past which they scroll (owner 12-18 L322: 「inputbox文本框中自动换行」): a
	// text area one line high while the words fit, its line centred in the 32 the field always had.
	padV := max(0, (promptLineH-fs*promptLineLH)/2)
	in := imeTextAreaBase(c.Key(key), &p.shown).Ref(&p.inRef).Placeholder(ph).Font(Mono).FontSize(fs).LineHeight(promptLineLH).
		TextColor(k.Ink).PlaceholderColor(k.Muted).CaretColor(k.Ink).Grow(1).Shrink(1).MinWidth(80).MinHeight(promptLineH).
		Lines(1, promptLinesMax(p.narrow)).Padding(padV, 4).Label(label).
		Tooltip("Paste or drop a screenshot: it goes into the prompt").ReadOnly(s.listening())
	if p.narrow {
		in.MinWidth(60).Padding(padV, 4, padV, 6) // global-prompt.css · max-width 700: 0 4 0 6, 60 at least
	}
	if k.sorbet != nil {
		in.Font(k.Face)
	}
	p.composing = in.Composing()
	s.takeSuggestion(in, rows)
	s.takeAt(in)
	s.takeDroppedWords(in, to)
	s.takeStarterWords(in)
	in.OnPaste(func(string) bool { return s.takeClipboardPictures(svc, to) })
	draft := *d
	in.OnTextKey(func(tk ui.TextKey) bool {
		// The "@…" / "#…" list takes its keys first (GlobalPrompt.tsx · suggesting).
		if s.suggestKey(tk, sug, draft) {
			return true
		}
		switch tk.Key {
		case ui.KeyEnter:
			// Enter while listening closes the ear: the words land, the next Enter sends them.
			if s.listening() {
				s.toggleEar(to)
				return true
			}
			// Enter sends, as the one-line field's did; Shift+Enter breaks the line.
			if tk.Mods == 0 {
				p.enterSend = true
				return true
			}
		case ui.KeyEscape:
			// The picker closes first, then the menu's Esc, then the box folds.
			if p.who || p.tuneOpen {
				p.who, p.tuneOpen = false, false
				return true
			}
			if to != "" && tk.Text() == "" && s.waitKeyed(to, "Escape") {
				return true
			}
			if s.full == "" || s.fullInActive() {
				s.foldPrompt()
				s.pr.faceFocus = true // the field goes with the box: the face keeps the keyboard's place
				return true
			}
		case ui.KeyBackspace:
			// No words: the last picture goes, then the agent is let go.
			if tk.Text() == "" && *d != "" {
				*d = withoutLastPicture(*d)
				p.bufSet = false
				return true
			}
			if tk.Text() == "" && *d == "" && s.quotes[to] != "" {
				delete(s.quotes, to)
				return true
			}
			if tk.Text() == "" && to != "" && *d == "" {
				s.letGo(to)
				return true
			}
			// No words and a new agent picked: the pick goes, as an agent in the box would.
			if tk.Text() == "" && to == "" && *d == "" && p.newPick {
				p.newPick = false
				return true
			}
		}
		return false
	})
	sent := in.Submitted() || p.enterSend
	p.enterSend = false
	if sent && !s.listening() {
		if planSend(*d, to, s.full, mentionIn(*d, to, rows)).Kind != "none" && !p.busy {
			s.promptSubmit(to, rows)
		}
	}
	if p.focus {
		p.focus = false
		in.Focus()
	}
	// Where the caret stands, for the "@…" / "#…" read next frame (prompt_suggest.go · toCaret), and
	// how much taller than one line the words stand, for the box to grow by (prompt_box.go).
	p.caret, p.caretFor = caretOf(in, p.shown), p.shown
	// The field's height is known once a frame laid it out, not while it is built: it is read where
	// the field is painted (for the words it was painted with), and while the words are newer than
	// that, the build asks for the next frame, which grows the box. A frame asked for from the paint
	// itself never came in the app (0.8.227: the box grew one action late), so the ask is made here,
	// a dozen frames at most for one set of words (a field not painted never catches up).
	if p.shown == "" {
		p.grow, p.grownFor = 0, "" // emptied (sent, cleared): one line at once, painted or not
	}
	// The box settles over a frame or two (the field laid out in the grown box may grow again), so
	// frames are asked for while its height still moves, up to promptGrowFrames for one set of words.
	if p.grownFor != p.shown || p.growMoved {
		if p.growTriedFor != p.shown {
			p.growTriedFor, p.growTries = p.shown, 0
		}
		if p.growTries < promptGrowFrames {
			p.growTries++
			c.AnimationFrame()
		}
	}
	p.growMoved = false
	in.Draw(func(_ *ui.Painter, r ui.Rect) {
		g := promptGrowOf(r.H, p.shown)
		p.growMoved = p.growMoved || math.Abs(g-p.grow) > 0.5
		p.grow, p.grownFor = g, p.shown
	})
}

// promptGrowFrames is how many frames one set of words may ask for while the box settles to them.
const promptGrowFrames = 12

const (
	// promptLineH is the words' field one line high, as the one-line field stood; promptLineLH its line height.
	promptLineH  = 32
	promptLineLH = 1.4
)

// promptLinesMax is how many lines the words grow to before they scroll: fewer on a phone,
// whose keyboard already takes half the screen.
func promptLinesMax(narrow bool) int {
	if narrow {
		return 5
	}
	return 8
}

// promptGrowOf is how much taller than one line the words' field stood when last laid out (h);
// no words, no growth, so a box emptied by a send drops back at once.
func promptGrowOf(h float32, words string) float64 {
	if words == "" || h <= promptLineH+0.5 {
		return 0
	}
	return float64(h - promptLineH)
}

// promptTray is the tools: behind one ^, 📎, 🔊 and, with an agent in the box, its keys.
// promptToolsShown is whether ^ has the tools out (GlobalPrompt.tsx · toolsShown).
func (s *Store) promptToolsShown(to string, waiting bool, w float64) bool {
	p := &s.pr
	if f := to + "|" + map[bool]string{true: "w", false: ""}[waiting]; p.toolsFor != f {
		p.toolsPick, p.toolsFor = nil, f
	}
	saved := p.toolsSaved
	if !p.toolsSet {
		saved = w > 700 // a phone's width folds them until a pick is made
	}
	return toolsOpen(p.toolsPick, saved, to != "" && waiting)
}

func (s *Store) promptTray(c *ui.Context, k Ink, to string, waiting bool, w float64, svc ui.Services) {
	shown := s.promptToolsShown(to, waiting, w)
	tray := s.trayButton(c, k, false)
	if shown {
		// global-prompt.css · .voice-bar: its tools 6 apart, the row's 8 round it.
		ui.Row(c).Gap(6).AlignItems(ui.Center).Children(func() { s.promptTrayShown(c, k, to, svc, tray) })
	} else {
		steadyGap(c) // an agent that starts waiting opens the tray by itself: the ^ keeps its id
	}
	s.promptTrayMore(c, k, shown, false)
}

// promptTrayPhone is the tray's tools on a phone: ^ first, then what it opens, each a 32 chip.
func (s *Store) promptTrayPhone(c *ui.Context, k Ink, to string, waiting bool, w float64, svc ui.Services) {
	shown := s.promptToolsShown(to, waiting, w)
	s.promptTrayMore(c, k, shown, true)
	if shown {
		ui.Row(c).Gap(6).AlignItems(ui.Center).Children(func() { s.promptTrayShown(c, k, to, svc, s.trayButton(c, k, true)) })
	} else {
		steadyGap(c)
	}
}

// trayButton draws one of the tray's buttons: 26 round on a wide screen, a phone's 32.
func (s *Store) trayButton(c *ui.Context, k Ink, phone bool) func(icon, label, tip string, ring bool, do func()) ui.Element {
	// A phone's chip is 32 with a transparent 2px border, its paper inside it: 28 drawn, 2 clear.
	d, m := float32(26), float32(0)
	if phone {
		d, m = 28, 2
	}
	return func(icon, label, tip string, ring bool, do func()) ui.Element {
		bg, fg := k.Paper2, k.Ink
		if ring || phone {
			bg, fg = k.Card, k.InkSoft
		}
		if k.sorbet != nil && icon == "speak" && s.pr.voice.on {
			bg, fg = k.Gold, k.OnGold
		}
		w := d
		if trayWord(icon) {
			w = d * 38.5 / 26
		}
		// The chips stand 6 apart in a row higher than they are: under a finger each takes its press
		// as far as the middle of the gap, and over and under itself (hit_slop.go). What comes
		// back is that box: the press is its own, the chip is drawn inside it.
		rm := hitSlop(c, w+2*m, d+2*m, 3, 6)
		b := slopBox(c, w+2*m, d+2*m, rm).Shrink(0).Key("tray-" + label).Label(label).Tooltip(tip).Children(func() {
			chip := slopFace(ui.Box(c).Size(w, d).Radius(k.R(d / 2)).Background(bg).AlignItems(ui.Center).Justify(ui.Center)).Children(func() {
				if trayWord(icon) {
					ui.Text(c, icon).Font(Mono).FontSize(11).FontWeight(600).TextColor(fg)
					return
				}
				k.Glyph(c, icon, fg, 13)
			})
			if ring || phone {
				chip.InsetShadow(0, 0, 0, 1, k.Hair2)
			}
			if k.VI != nil {
				chip = k.control(chip)
			}
			if phone {
				// Each chip its own card over whatever is under it (THE TRAY FLOATS · drop-shadow).
				p3TrayLift(k, chip)
			}
			if icon == "speak" && s.pr.voice.on {
				chip.Background(k.Gold)
			}
		})
		if do != nil {
			tapFeelIn(b.OnClick(do), k.Ink, k.R(d/2), rm.past(m))
		}
		return b
	}
}

// termTrayKey is one of the agent's keys in the tray.
type termTrayKey struct {
	icon, label string
	key         termKey
}

// trayWord is whether a tray key is drawn as its word, not a glyph.
func trayWord(icon string) bool { return icon == "Esc" }

// promptTrayShown is the tray's tools when shown: 📎, 🔊 and, with an agent in the box, its keys.
func (s *Store) promptTrayShown(c *ui.Context, k Ink, to string, svc ui.Services, tray func(icon, label, tip string, ring bool, do func()) ui.Element) {
	p := &s.pr
	{
		a := tray("attach", "Attach files", "Attach files: their paths go into the prompt", true, func() { s.pickFiles(to) })
		if p.attaching > 0 {
			a.Opacity(0.5)
		}
		v := &p.voice
		tip := "Speak replies aloud"
		switch {
		case v.on && v.reading:
			tip = "Reading the reply: tap to stop reading"
		case v.on:
			tip = "Spoken replies on: tap to turn off"
		}
		tray("speak", "Speak replies aloud", tip, !v.on, s.toggleSpeak) // gold while on (trayButton)
		if to != "" {
			ui.Box(c).Size(1, 18).Background(k.Hair2)
			// The keys land on release, and a held one repeats (p8_term_keys.go · VoiceBar.tsx · TermKeys).
			keys := []termTrayKey{
				{"Esc", "Escape", termKey{seq: "\x1b", repeat: false}},
				{"key-left", "Arrow left", termKey{seq: "\x1b[D", repeat: true}},
				{"key-down", "Arrow down", termKey{seq: "\x1b[B", repeat: true}},
				{"key-up", "Arrow up", termKey{seq: "\x1b[A", repeat: true}},
				{"key-right", "Arrow right", termKey{seq: "\x1b[C", repeat: true}},
				{"paste", "Paste from the clipboard", termKey{seq: "", repeat: false}},
			}
			for i, k := range keys {
				tray(k.icon, k.label, k.label, false, nil).HandleInput(s.termKeyInput(to, i, k.key, svc))
			}
		}
	}
}

// promptTrayMore is the one ^ that shows and hides the tray.
func (s *Store) promptTrayMore(c *ui.Context, k Ink, shown, phone bool) {
	p := &s.pr
	tip := "Show the tools: attach, spoken replies, the agent's keys"
	switch {
	case shown:
		tip = "Hide the tools"
	case p.voice.on:
		tip = "Show the tools: attach, spoken replies (on), the agent's keys"
	}
	// A phone's ^ is a chip of the tray: the card, a hairline, a small lift, 32 round.
	d, m, bg, fg := float32(26), float32(0), k.Ink, k.Paper
	edge := ui.Color{}
	if k.machineBar() {
		bg, fg, edge = k.Card, k.Ink, k.Rule
		if shown {
			edge = k.Gold
		}
	}
	if phone && !shown {
		d, m, bg, fg = 28, 2, k.Card, k.InkSoft
	} else if phone {
		d, m = 28, 2
	}
	if k.sorbet != nil && p.voice.on && !shown {
		fg = k.OnGold // on the gold it is filled with below
	}
	// Its slop under a finger, as the tray's other chips have (trayButton).
	rm := hitSlop(c, d+2*m, d+2*m, 3, 6)
	tapFeelIn(slopBox(c.Key("tray-more"), d+2*m, d+2*m, rm).Shrink(0).Label("More tools").Tooltip(tip).OnClick(func() {
		next := !shown
		p.toolsPick, p.toolsSaved, p.toolsSet = &next, next, true
	}), k.Ink, k.R(d/2), rm.past(m)).Children(func() {
		more := slopFace(ui.Box(c).Size(d, d).Radius(k.R(d / 2)).Background(bg).AlignItems(ui.Center).Justify(ui.Center)).Children(func() {
			k.Glyph(c, "more-tools", fg, 13)
		})
		if edge != (ui.Color{}) {
			more = more.Border(1, edge)
		}
		if phone && !shown {
			p3TrayLift(k, more.InsetShadow(0, 0, 0, 1, k.Hair2))
		}
		if p.voice.on && !shown {
			more.Background(k.Gold)
		}
	})
}
