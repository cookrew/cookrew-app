package app

import (
	"context"
	"fmt"
	"strconv"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// A page in full (BrowserLayer.tsx · BrowserHost, AttachPanel.tsx ·
// BrowserSlot): the title row — the page's own title over its host, which a
// click turns into the address field — the tabs pill above one tab, and the
// card's round keys (the place's: art_full.go · placeKeys); the
// tab strip; and under them the live page (cast.go).
// In the item sheet the sheet's own head carries the address, New tab and Full
// screen (owner, 2026-12-10: one row, not two), so the page starts at its strip.
// Full screen is the true one (art_full.go): the page alone over the whole
// window, edge to edge, and Esc leaves it first. Tab edits change the card at
// once and go to the Mac as the node:update BrowserHost makes (browser_tabs.go).

const browserHeadH = 52.4

type browserChrome struct {
	id       string // the card the state below is for
	full     bool
	tabsOpen bool
	editing  bool
	address  string
	shownTab string // the tab and address editing began on
	shownURL string
	tabCount int
	// The cards' stills for the board's rows and the cards (browser_row.go), kept across pages.
	stills map[string]*rowStill
	// host is where the page in full screen came from, claimed in each frame by the
	// place that shows the card (browserBody: its own sheet, or the panel under an
	// agent's transcript) and let go by browserFullView, later in the same frame.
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
		*b = browserChrome{id: card.ID, tabsOpen: true, stills: b.stills}
	}
	tabs, active := browserTabs(card), activeBrowserTab(card)
	// Dropping back to one tab shows the strip again on the next split.
	if len(tabs) < 2 {
		b.tabsOpen = true
	}
	b.tabCount = len(tabs)
	// Navigating or switching tabs ends editing.
	if b.editing && (b.shownTab != active.ID || b.shownURL != active.URL) {
		b.editing = false
	}
	return b
}

// patchBrowser applies a tab edit to the card now and sends it (node:update).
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

// browserBody is the page with its own head (the panel under a transcript, a float);
// in full screen the place keeps its room and the window has the page.
func (s *Store) browserBody(c *ui.Context, k Ink, t thing, card *Card, w, h float32) {
	s.browserBodyIn(c, k, t, card, w, h, false)
}

// browserBodyIn is browserBody; headed, a head above it already has the address,
// New tab and Full screen (the item sheet's: itemBrowserHead), and the page has no head of its own.
func (s *Store) browserBodyIn(c *ui.Context, k Ink, t thing, card *Card, w, h float32, headed bool) {
	if card == nil {
		card = &Card{ID: t.ID, Kind: "browser", Name: t.Title}
	}
	if s.chromeFor(*card); s.artFullOf(c, k, t, card, w, h) {
		return // the page is over the window, alone (art_full.go); this place keeps its room
	}
	s.browserPage(c, k, t, *card, w, h, headed)
}

func (s *Store) browserPage(c *ui.Context, k Ink, t thing, card Card, w, h float32, headed bool) {
	if headed {
		s.browserPageUnder(c, k, t, card, w, h, 0)
		return
	}
	b := s.chromeFor(card)
	tabs, active := browserTabs(card), activeBrowserTab(card)
	// A phone (styles.css · @media (max-width: 700px) .popout-header): 4 8 round, 6 apart, so the
	// head is 44.4 (the plate's 35.4 and 4 each side, with the row's 1).
	ww, _ := c.Size()
	phone := ww <= p6NarrowW
	headH, padX, gap := float32(browserHeadH), float32(12), float32(8)
	if phone {
		headH, padX, gap = 44.4, 8, 6
	} else if b.editing {
		headH = 39 // the plate gives way to a 22 field: 8 + 22 + 8 and the row's 1 (measured)
	}
	// The small head's keys are the card's (owner 12-20: one look for every place an artifact
	// shows): the place's own (art_full.go · placeKeys), round in one pill; no New tab (owner 12-20).
	keys := s.placeKeys(t, card)
	pillW := float32(cardKeysW(len(keys)))
	// .popout-header: 52.4 tall on the second paper, a hairline under it; the dot (8, a 1.5 ring)
	// 12 in, the plate 8 + its own 2 after it, the keys' pill 8 after the plate, 12 from the right.
	ui.Row(c).Absolute().Left(0).Top(0).Size(w, headH).Padding(0, padX).Gap(gap).AlignItems(ui.Center).Background(k.Paper2).
		BorderWidth(0, 0, 1, 0).BorderColor(k.Hair).Children(func() {
		dotGap := float32(2) // the plate's margin-left
		if b.editing {
			dotGap = 4 // the field's (measured at 47): on the dot, since a growing field's margin overflows the row
		}
		ui.Box(c).Size(8, 8).Radius(k.R(4)).Background(k.tintFill(t.ID)).Border(1.5, k.Rule).Margin(0, dotGap, 0, 0)
		if b.editing {
			// styles.css · .browser-address(:focus): 10.5px mono in ink, 3 8 in, a 1.5px amber-deep line,
			// 6 round in the sheet (full-views.css); 2 more after the dot, as the plate. The line is 1 here: MyGo
			// lays 1.5 over two whole rows, Chrome over one.
			s.browserAddressField(c, k, card).Height(22).Grow(1).MinWidth(0)
		} else {
			sub := pageSubhead(active)
			plate := ui.Column(c).Height(35.4).Padding(3, 8).MinWidth(0).Justify(ui.Center).Gap(1).Background(k.Card).Radius(k.R(6)).Border(1, k.Rule).Grow(1)
			// The plate takes what the dot and the keys leave (flex: 1 1 auto); its words that, less its padding.
			wordsW := w - 2*padX - 8 - 2 - gap - pillW - gap - 18
			if len(tabs) > 1 {
				wordsW -= 37.8 + gap // the tabs' pill takes its room from the plate
			}
			wordsW = max(wordsW, 24)
			tapFeel(plate.Children(func() {
				ui.Text(c, pageHeading(active)).Font(Sans).FontSize(12).FontWeight(600).TextColor(k.Ink).SingleLine().Width(wordsW)
				if sub != "" {
					ui.Text(c, sub).Font(Mono).FontSize(9.5).TextColor(k.Muted).SingleLine().Width(wordsW)
				}
			}).Key("browser-idplate").Label("Address: "+active.URL).OnClick(func() { s.browserEditAddress(card) }), k.Ink, k.R(6))
		}
		// Tabs cost nothing until there is more than one: the strip opens from this pill.
		if len(tabs) > 1 {
			s.browserTabsPill(c, k, card).Height(fullKeyD + 4).Radius(k.R(999)).Background(k.Card)
		}
		s.keysPill(c, k, "browser-keys", t, keys)
	})
	s.browserPageUnder(c, k, t, card, w, h, headH)
}

// browserPageUnder is the page below its head (top from the page's top): the tab strip, then the live page.
func (s *Store) browserPageUnder(c *ui.Context, k Ink, t thing, card Card, w, h, top float32) {
	b := s.chromeFor(card)
	tabs, active := browserTabs(card), activeBrowserTab(card)
	// What the card asks of the person is one bar at its foot (artifact_foot.go); a phone's choice of
	// browser stays above the page, where a verification screen cannot cover it.
	h -= s.artifactFoot(c, k, card, w, h)
	if s.handoffOf(card.ID) != nil {
		top += s.phonePageHandoffChoice(c, k, card, w, top)
	}
	if b.tabsOpen && len(tabs) > 1 {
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
				if !s.sheetNoCorner { // the sheet's menu has it on a desk (full_card.go · itemMoreRows)
					s.m17ExternalButton(c, k, &card, active.URL)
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

// browserTabsPill is .browser-tabs-pill: the browser's icon and the count, 9px, gap 4, folding the strip.
// Its height and rounding are the caller's.
func (s *Store) browserTabsPill(c *ui.Context, k Ink, card Card) ui.Element {
	b, n := s.chromeFor(card), len(browserTabs(card))
	label := fmt.Sprintf("%d tabs", n)
	return tapFeel(ui.Row(c).Width(37.8).Padding(0, 8).Gap(4).InsetShadow(0, 0, 0, 1, k.Hair2).AlignItems(ui.Center).
		Key("browser-"+label).Label(label).OnClick(func() { b.tabsOpen = !b.tabsOpen }), k.Ink, 0).Children(func() {
		k.CrGlyph(c, "browser", k.Ink, 12)
		ui.Text(c, strconv.Itoa(n)).Font(Mono).FontSize(9).LineHeight(1).TextColor(k.Ink).NoWrap()
	})
}

// browserStripH is how much the tab strip takes from the top of a page under a head.
func (s *Store) browserStripH(card Card) float32 {
	if s.chromeFor(card).tabsOpen && len(browserTabs(card)) > 1 {
		return 33
	}
	return 0
}
