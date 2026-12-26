package app

import (
	"context"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// A page in its card (BrowserLayer.tsx · BrowserHost): the card's head carries the page's name
// over its address, which a press turns into the address field (item_browser_head.go); under it
// the tab strip, shown with more than one tab, and the live page (cast.go). Full screen is the
// true one (art_full.go): the page alone over the whole window, edge to edge, and Esc leaves it
// first. Tab edits change the card at once and go to the Mac as the card's patch BrowserHost
// makes (POST /api/nodes/:id; browser_tabs.go).

type browserChrome struct {
	id       string // the card the state below is for
	full     bool
	editing  bool
	address  string
	shownTab string // the tab and address editing began on
	shownURL string
	// The cards' stills for the board's rows and the cards (browser_row.go), kept across pages.
	stills map[string]*rowStill
	// host is the card in full screen as its card has it, claimed in each frame by the card
	// (browserBody, noteBody) and let go by browserFullView, later in the same frame.
	host *browserHost
}

// browserHost is the card in full screen and its entry, as the place showing it has them.
type browserHost struct {
	t    thing
	card Card
}

// chromeFor is the chrome's state for a card, fresh when the card changes.
func (s *Store) chromeFor(card Card) *browserChrome {
	b := &s.browser
	if b.id != card.ID {
		*b = browserChrome{id: card.ID, stills: b.stills}
	}
	active := activeBrowserTab(card)
	// Navigating or switching tabs ends editing.
	if b.editing && (b.shownTab != active.ID || b.shownURL != active.URL) {
		b.editing = false
	}
	return b
}

// patchBrowser applies a tab edit to the card now and sends it (POST /api/nodes/:id).
func (s *Store) patchBrowser(id string, patch map[string]any) {
	if patch == nil {
		return
	}
	if card := s.itemCard(id); card != nil {
		if tabs, ok := patch["tabs"].([]CardTab); ok {
			card.Tabs = tabs
		}
		if a, ok := patch["activeTabId"].(string); ok {
			card.ActiveTabID = a
		}
		if u, ok := patch["url"].(string); ok {
			card.URL = u
		}
		if c, ok := patch["castOnly"].(bool); ok {
			card.CastOnly = c
		}
	}
	nodes, ok := s.src.(source.Nodes)
	if !ok || s.ctx == nil {
		return
	}
	go func() {
		ctx, cancel := context.WithTimeout(s.ctx, 15*time.Second)
		defer cancel()
		if err := nodes.UpdateNode(ctx, id, patch); err != nil {
			s.update(func() { s.Err = "Could not change the browser: " + err.Error() })
			return
		}
		// A tab brought to the front: its stream was dialled in the frame of the
		// click, possibly before the Mac had the tab in front, and a line keeps the
		// page it was attached to. Now that the Mac has it, dial that tab again.
		if front, ok := patch["activeTabId"].(string); ok {
			s.update(func() {
				if v := s.cast; v != nil && v.id == id && v.tab == front {
					s.closeCast()
				}
			})
		}
	}()
}

// browserBody is a page in its card, under the card's head (which has the address and the keys):
// the tab strip, then the live page. In full screen the card keeps its room and the window has
// the page (art_full.go).
func (s *Store) browserBody(c *ui.Context, k Ink, t thing, card *Card, w, h float32) {
	if card == nil {
		card = &Card{ID: t.ID, Kind: "browser", Name: t.Title}
	}
	if s.chromeFor(*card); s.artFullOf(c, k, t, card, w, h) {
		return // the page is over the window, alone (art_full.go); the card keeps its room
	}
	s.browserPageUnder(c, k, t, *card, w, h, 0)
}

// browserPageUnder is the page below its head (top from the page's top): the tab strip, then the live page.
func (s *Store) browserPageUnder(c *ui.Context, k Ink, t thing, card Card, w, h, top float32) {
	s.chromeFor(card)
	tabs, active := browserTabs(card), activeBrowserTab(card)
	// What the card asks of the person is one bar at its foot (artifact_foot.go); a phone's choice of
	// browser stays above the page, where a verification screen cannot cover it.
	h -= s.artifactFoot(c, k, card, w, h)
	if s.handoffOf(card.ID) != nil {
		top += s.phonePageHandoffChoice(c, k, card, w, top)
	}
	if len(tabs) > 1 {
		// styles.css · .browser-tabstrip: 5 8 on the second paper, a rule under it; a tab is 22 tall in a
		// 1.5px line (one row on the pixel here), 3 round, 3 4 3 9 in — the open one amber-soft in amber-deep.
		ui.Row(c).Absolute().Left(0).Top(top).Size(w, 32).Padding(5, 8).Gap(4).AlignItems(ui.Center).Background(k.Paper2).Children(func() {
			for _, tab := range tabs {
				on := tab.ID == active.ID
				bg, fg, line := k.Card, k.Muted, k.Rule
				if on {
					bg, fg, line = k.GoldSoft, k.Ink, k.SealText
				}
				tapFeel(ui.Row(c).Height(22).MaxWidth(200).Padding(0, 5.5, 0, 10.5).Gap(6).AlignItems(ui.Center).Radius(k.R(3)).Background(bg).InsetShadow(0, 0, 0, 1, line).
					Key("browser-tab-"+tab.ID).Label(tab.URL).OnClick(func() { s.patchBrowser(card.ID, selectTabPatch(tab)) }), k.Ink, k.R(3)).Children(func() {
					ui.Text(c, tabLabel(tab)).Font(Mono).FontSize(10.5).TextColor(fg).SingleLine().MaxWidth(160)
					tapFeel(ui.Box(c).Padding(1, 3).Key("browser-tab-close-"+tab.ID).Label("Close tab").OnClick(func() {
						s.patchBrowser(card.ID, closeTabPatch(card, tab.ID))
					}), k.Ink, 0).Children(func() {
						ui.Text(c, "×").Font(Mono).FontSize(12).LineHeight(1).TextColor(k.Muted)
					})
				})
			}
		})
		ui.Box(c).Absolute().Left(0).Top(top+32).Size(w, 1).Background(k.Rule)
		top += 33
	}
	v := s.castFor(t.ID, active.ID) // the open tab's own stream (BrowserTabView · key)
	if v.device == nil {
		w, h = s.artifactFeedbackRoom(c, k, card, w, h, top)
		if h <= top {
			return
		}
		choiceInStrip := card.Artifact == nil && s.handoffOf(card.ID) != nil && s.phonePageShows(&card, active.URL)
		At(ui.Box(c).Size(w, h-top).Children(func() {
			v.viewWith(c, k, t.Title+"'s page", w, h-top, func() {
				if !choiceInStrip {
					s.phonePageButton(c, k, &card, active.URL)
				}
			})
			if !choiceInStrip {
				s.phonePageHandNoteOn(c, k, &card, w)
			}
		}), 0, float64(top))
		return
	}
	// A screen card (its cast says t:"status"): the remote desk over its frame (use_overlay.go).
	// End session goes back the way the zoom's full frame does; inside a card it leaves the card.
	s.useFrame(c, k, t.ID, v, w, h-top, top, func() {
		if s.browser.full && s.browser.id == t.ID {
			s.browser.full = false
			s.openItem("")
		}
	})
}

// browserAddressField is the address being typed (styles.css · .browser-address:focus): 10.5px mono
// in ink, 8 in, amber-deep line, 6 round. Enter resolves it and goes; Esc gives up. Its size is the caller's.
func (s *Store) browserAddressField(c *ui.Context, k Ink, card Card) ui.Element {
	b, active := s.chromeFor(card), activeBrowserTab(card)
	field := imeTextInputBase(c.Key("browser-address-"+card.ID), &b.address).Label("Address").Font(Mono).FontSize(10.5).TextColor(k.Ink).CaretColor(k.Ink).
		Padding(0, 8).Background(k.Card).Radius(k.R(6)).Border(1, k.SealText).AutoFocus().
		OnSubmit(func() {
			if resolved, ok := resolveAddress(b.address); ok {
				s.patchBrowser(card.ID, navigatePatch(card, active.ID, resolved))
			}
			b.editing = false
		})
	if c.Shortcut(0, ui.KeyEscape) {
		b.address, b.editing = active.URL, false
	}
	return field
}

// browserEditAddress turns the address into its field, on the tab in front.
func (s *Store) browserEditAddress(card Card) {
	b, active := s.chromeFor(card), activeBrowserTab(card)
	b.address, b.editing, b.shownTab, b.shownURL = active.URL, true, active.ID, active.URL
}

// browserStripH is how much the tab strip takes from the top of a page under a head.
func (s *Store) browserStripH(card Card) float32 {
	if len(browserTabs(card)) > 1 {
		return 33
	}
	return 0
}
