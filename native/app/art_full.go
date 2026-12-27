package app

import "github.com/egoist/mygo/ui"

// TRUE FULL SCREEN (owner 12-20: one borderless full screen; 12-25: the card and full screen are
// the two forms an artifact's real page has). The card's ⛶ shows the page or the note alone, edge
// to edge: no head, no frame, no rounding, and the Mac window goes full screen with it. Esc, or
// the corner's key, leaves it; so does leaving the window's own full screen.
//
// The flag is the browser chrome's (browserChrome.full), claimed each frame by the card showing
// the artifact (browserBody, noteBody) and drawn here, after the stage. It is drawn by the
// WINDOW's store whichever store the card is in: a machine entered in this window (another
// machine of the account, a sandbox, a room) hands its full screen up, so it covers the whole
// window and takes the Mac window with it exactly as this Mac's own artifact does. Before, such
// a store drew it inside its own box, under the window's bar and beside its dock.

// WindowFull is the window's own full screen, where the shell has one: a desk's window, and a
// browser's page where the browser lets a page take the screen (pageWindowFull). Nil in the
// phone app, whose window is the whole screen already: there the artifact fills it alone.
type WindowFull struct {
	// Set asks the window into full screen, or out of it. It returns at once.
	Set func(on bool)
	now bool // the window is in full screen, as its last event said
}

// WindowFullChanged is the window entering or leaving its own full screen. Leaving it while an
// artifact's full screen took it there leaves that too, in whichever store the artifact is.
func (s *Store) WindowFullChanged(on bool) {
	if s.WinFull == nil {
		return
	}
	s.WinFull.now = on
	if !on && s.winFullMine {
		s.winFullMine = false
		s.browser.full = false
		for _, st := range s.nestedStores() {
			st.browser.full = false
		}
	}
}

// nestedStores is the stores of the machines entered in this window: another machine's, a room's.
func (s *Store) nestedStores() []*Store {
	var out []*Store
	if g := s.p6.guest; g != nil && g.st != nil {
		out = append(out, g.st)
	}
	if a := s.p6.roomApp; a != nil && a.st != nil {
		out = append(out, a.st)
	}
	return out
}

// syncWindowFull keeps the window's full screen with the artifact's (on): it takes the window
// there when an artifact goes full screen, and gives it back when that ends however it ended
// (Esc, ⌘W, the card gone, another card shown). A window already full screen is left as it was.
func (s *Store) syncWindowFull(on bool) {
	wf := s.WinFull
	if wf == nil || wf.Set == nil {
		return
	}
	switch {
	case on && !s.winFullMine && !wf.now:
		s.winFullMine = true
		wf.Set(true)
	case !on && s.winFullMine:
		s.winFullMine = false
		wf.Set(false)
	}
}

// artFullOf is whether card is the one in true full screen: the card showing it claims it there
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

// goFull puts the card in true full screen. The window is asked now, not a frame later: a
// browser gives a page its full screen only inside the person's own press.
func (s *Store) goFull(card Card) {
	s.chromeFor(card).full = true
	s.dockOwner().syncWindowFull(true)
}

// pageWindowFull is a browser page's own full screen (fs) as the window's: an artifact's full
// screen takes the page there, as a desk's window is taken, and gives it back. Nil where the
// browser offers none (an iPhone's, a page installed and full screen already) or there is no
// page (the phone app). A press the browser refuses leaves the artifact over the page alone.
func pageWindowFull(fs PageFullscreen) *WindowFull {
	if fs == nil || !fs.Offered() {
		return nil
	}
	return &WindowFull{Set: func(on bool) {
		if fs.On() != on {
			fs.Toggle()
		}
	}}
}

// PageOwnWindowFull is the page's own full screen for its artifacts': a machine's own page in a
// browser, which is no console (a console's machines take theirs in Host.Wire). The page's shell
// gives it to its store as a desk's shell gives its window's, and watch tells the store when the
// page enters or leaves full screen by itself. update runs what it is given on the UI thread.
func PageOwnWindowFull(s *Store, update Updater) *WindowFull {
	fs := consolePageFullscreen()
	if w, ok := fs.(PageFullWatch); ok {
		w.Watch(func(on bool) { update(func() { s.WindowFullChanged(on) }) })
	}
	return pageWindowFull(fs)
}

// PageFullWatch is a page's full screen that tells when the page enters or leaves it, however
// it did: Esc in a browser's full screen leaves it without a key reaching the page.
type PageFullWatch interface {
	Watch(changed func(on bool))
}

// browserFullView is the artifact in true full screen, drawn after the stage. One that no card
// shows any more (its card closed, its workspace left) ends. A store nested in another's window
// hands the drawing up to the window's store, which lays it over the whole window, ww by wh.
func (s *Store) browserFullView(c *ui.Context, k Ink, ww, wh float32) {
	b := &s.browser
	host := b.host
	b.host = nil
	if b.full && (host == nil || host.card.ID != b.id) {
		b.full = false
	}
	if owner := s.dockHost; owner != nil {
		owner.fullOver = nil
		if b.full {
			owner.fullOver = func(ww, wh float32) { s.fullScreenDraw(c, k, *host, ww, wh) }
		}
		return
	}
	over := s.fullOver
	s.fullOver = nil
	s.syncWindowFull(b.full || over != nil)
	switch {
	case b.full:
		s.fullScreenDraw(c, k, *host, ww, wh)
	case over != nil:
		over(ww, wh)
	}
	s.syncWindowFull(b.full || over != nil && s.nestedFull())
}

// nestedFull is whether a machine entered in this window still has an artifact in full screen.
func (s *Store) nestedFull() bool {
	for _, st := range s.nestedStores() {
		if st.browser.full {
			return true
		}
	}
	return false
}

// fullScreenDraw lays this store's artifact over a window ww by wh: the page or the note alone.
func (s *Store) fullScreenDraw(c *ui.Context, k Ink, host browserHost, ww, wh float32) {
	b := &s.browser
	// Esc leaves full screen first; it must not also leave the page.
	if c.Shortcut(0, ui.KeyEscape) {
		b.full = false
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

// browserBare shows the page edge to edge, with its review controls when it is an artifact.
// The frame's own keys and way out stay over the page.
func (s *Store) browserBare(c *ui.Context, k Ink, t thing, card Card, w, h float32) {
	active := activeBrowserTab(card)
	v := s.castFor(t.ID, active.ID)
	if v.device == nil {
		// Keep the review controls when an artifact takes the whole window.
		h -= s.artifactFoot(c, k, card, w, h)
		top := float32(0)
		w, h = s.artifactFeedbackRoom(c, k, card, w, h, top)
		if h > top {
			At(ui.Box(c).Size(w, h-top).Children(func() {
				v.viewWith(c, k, t.Title+"'s page", w, h-top, func() { s.exitFullKey(c, k) })
			}), 0, float64(top))
		}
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
			ui.Column(c).Width(col).Children(func() {
				NoteMarkdown(c, k, content, col)
				noteRestComing(c, k, noteIsWhole(&card))
			})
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

// fullKeyFor is the card's ⛶: the artifact alone, edge to edge.
func (s *Store) fullKeyFor(card Card) cardKey {
	return cardKey{id: "browser-Full screen", label: "Full screen", glyph: keyGlyph("fullscreen"), do: func() { s.goFull(card) }}
}
