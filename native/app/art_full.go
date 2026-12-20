package app

import "github.com/egoist/mygo/ui"

// TRUE FULL SCREEN (owner 12-20: full screen and whole stage overlapped; one of them, and a true,
// borderless full screen). An artifact has two ways to grow, each with one meaning everywhere:
//
//   - ⤢ Expand (the window keys, agent and artifact alike): the card takes the whole stage, its head
//     and frame kept, and ⤡ puts it back in the Active column;
//   - ⛶ Full screen (the artifact's own actions, and the panel under a transcript): the page or the
//     note alone, edge to edge, no head, no frame, no rounding; the Mac window goes full screen with
//     it. Esc, or the corner's key, leaves it; so does leaving the window's own full screen.
//
// It replaced the page's old full screen, which laid the page over the window under its own head.
// The flag is the browser chrome's (browserChrome.full), claimed each frame by the place showing the
// card (browserBodyIn, noteBodyIn) and drawn here, after the stage.

// WindowFull is the window's own full screen, where the shell has one (a desk's window); nil on a
// phone and in the web console, where the artifact fills the window alone.
type WindowFull struct {
	// Set asks the window into full screen, or out of it. It returns at once.
	Set func(on bool)
	now bool // the window is in full screen, as its last event said
}

// WindowFullChanged is the window entering or leaving its own full screen. Leaving it while an
// artifact's full screen took it there leaves that too.
func (s *Store) WindowFullChanged(on bool) {
	if s.WinFull == nil {
		return
	}
	s.WinFull.now = on
	if !on && s.winFullMine {
		s.winFullMine = false
		s.browser.full = false
	}
}

// syncWindowFull keeps the window's full screen with the artifact's: it takes the window there when
// an artifact goes full screen, and gives it back when that ends however it ended (Esc, ⌘W, the card
// gone, another card shown). A window already full screen is left as it was.
func (s *Store) syncWindowFull() {
	wf := s.WinFull
	if wf == nil || wf.Set == nil {
		return
	}
	switch on := s.browser.full; {
	case on && !s.winFullMine && !wf.now:
		s.winFullMine = true
		wf.Set(true)
	case !on && s.winFullMine:
		s.winFullMine = false
		wf.Set(false)
	}
}

// artFullOf is whether card is the one in true full screen: the place showing it claims it there
// (keeping its room) and draws a quiet stand-in instead.
func (s *Store) artFullOf(c *ui.Context, k Ink, t thing, card *Card, w, h float32) bool {
	if card == nil || !s.browser.full || s.browser.id != card.ID {
		return false
	}
	s.browser.host = &browserHost{t: t, card: *card}
	ui.Box(c).Size(w, h).Background(k.Paper2).Children(func() {
		ui.Text(c, "Full screen").Font(Mono).FontSize(12).TextColor(k.Muted).Attach(ui.AnchorCenter, ui.AnchorCenter)
	})
	return true
}

// goFull puts the card in true full screen.
func (s *Store) goFull(card Card) { s.chromeFor(card).full = true }

// browserFullView is the artifact in true full screen over the whole window, from whichever place
// shows it: its own sheet, the panel under an agent's transcript, or a float. One that no place shows
// any more — its sheet or its agent's page closed — ends, as the renderer's embed goes with its view.
func (s *Store) browserFullView(c *ui.Context, k Ink, ww, wh float32) {
	b := &s.browser
	host := b.host
	b.host = nil
	if b.full && (host == nil || host.card.ID != b.id) {
		b.full = false
	}
	s.syncWindowFull()
	if !b.full {
		return
	}
	// Esc leaves full screen first; it must not also leave the page.
	if c.Shortcut(0, ui.KeyEscape) {
		b.full = false
		s.syncWindowFull()
		return
	}
	s.bareDraw = true
	defer func() { s.bareDraw = false }()
	ui.Box(c).Absolute().Left(0).Top(0).Size(ww, wh).Background(k.Card).ZIndex(400).Key("browser-full").Label(host.t.Title + ", full screen").Children(func() {
		if host.t.Kind == "note" {
			s.noteBare(c, k, host.t, host.card, ww, wh)
			return
		}
		s.browserBare(c, k, host.t, host.card, ww, wh)
	})
}

// browserBare is the page alone, edge to edge: no address, no tabs, the frame's own keys and the
// way out in its corner (over the page, where a system web view still shows them).
func (s *Store) browserBare(c *ui.Context, k Ink, t thing, card Card, w, h float32) {
	active := activeBrowserTab(card)
	v := s.castFor(t.ID, active.ID)
	if v.device == nil {
		// Handed to the person: the strip keeps its room over the page here too (handoff_asks.go).
		if top := s.handoffStrip(c, k, card, w, 0); top > 0 {
			At(ui.Box(c).Size(w, h-top).Children(func() {
				v.viewWith(c, k, t.Title+"'s page", w, h-top, func() { s.exitFullKey(c, k) })
			}), 0, float64(top))
			return
		}
		v.viewWith(c, k, t.Title+"'s page", w, h, func() { s.exitFullKey(c, k) })
		return
	}
	// A screen card: the remote desk over its frame (use_overlay.go); End session leaves the card.
	s.useFrame(c, k, t.ID, v, w, h, 0, func() {
		s.browser.full = false
		s.openItem("")
	})
	At(s.exitFullKey(c, k), float64(w)-fullKeyD-12, 12)
}

// noteBare is the note alone, read in a column of a book's measure in the middle of the screen.
func (s *Store) noteBare(c *ui.Context, k Ink, t thing, card Card, w, h float32) {
	content := withoutSlotLines(card.Content)
	col := min(w-48, 760)
	ui.Scroll(c).Size(w, h).Label("Note: " + t.Title).Children(func() {
		ui.Column(c).Width(w).AlignItems(ui.Center).Padding(56, 24, 72, 24).Children(func() {
			ui.Column(c).Width(col).Children(func() { NoteMarkdown(c, k, content, col) })
		})
	})
	At(s.exitFullKey(c, k), float64(w)-fullKeyD-16, 16)
}

// exitFullKey is the way out of true full screen: one round key, quiet until the pointer comes to it.
func (s *Store) exitFullKey(c *ui.Context, k Ink) ui.Element {
	el := ui.Box(c).Size(fullKeyD+4, fullKeyD+4).Radius(k.R(999)).Background(k.Card).InsetShadow(0, 0, 0, 1, k.Hair2).
		Shadow(0, 6, 18, 0, k.shadow(k.ShadowSm)).AlignItems(ui.Center).Justify(ui.Center).
		Key("browser-Exit full screen").Label("Exit full screen").Tooltip("Exit full screen (Esc)").Children(func() {
		k.CrGlyph(c, "collapse", k.InkSoft, 14)
	})
	if !el.Hovered() {
		el.Opacity(0.55)
	}
	return tapButton(el, k.Ink, k.R(999), false, func() { s.browser.full = false })
}

// fullKeyFor is a place's ⛶: the artifact alone, edge to edge.
func (s *Store) fullKeyFor(card Card) cardKey {
	return cardKey{id: "browser-Full screen", label: "Full screen", glyph: keyGlyph("fullscreen"), do: func() { s.goFull(card) }}
}

// pageKeys is what a place showing an artifact under its own small head offers beside the page's:
// the panel under a transcript folds away; a float has its own head for its pin and ×.
type pageKeys struct {
	away func() // × folds the place away; nil where the place has its own
}

// placeKeys is the round keys of an artifact's small head (the panel under a transcript, a float),
// the desk head's four less back (owner 12-20: back, pin, full screen, close, nothing else):
// [📌 Pin] [⛶ Full screen] [× Close] on the panel, [⛶ Full screen] alone under a float's own head.
func (s *Store) placeKeys(t thing, card Card) []cardKey {
	pk := s.pageAt
	var keys []cardKey
	if pk.away != nil {
		keys = append(keys, cardKey{id: "page-pin-" + t.ID}) // the pin's place (pinButton draws it)
	}
	keys = append(keys, s.fullKeyFor(card))
	if pk.away != nil {
		keys = append(keys, closeKey("page-close-"+t.ID, t.Title, pk.away))
	}
	return keys
}

// keysPill draws keys in one pill where it stands in a row; a key with no glyph is t's pin.
func (s *Store) keysPill(c *ui.Context, k Ink, key string, t thing, keys []cardKey) ui.Element {
	return ui.Row(c.Key(key)).Height(fullKeyD+4).Padding(2).Gap(2).AlignItems(ui.Center).Radius(k.R(999)).
		Background(k.Card).InsetShadow(0, 0, 0, 1, k.Hair2).Shrink(0).Children(func() {
		for _, key := range keys {
			if key.glyph == nil {
				s.pinButton(c, k, key.id, t.ID, t.Title).Size(fullKeyD, fullKeyD).Radius(k.R(fullKeyD / 2))
				continue
			}
			cardKeyEl(c, k, key)
		}
	})
}
