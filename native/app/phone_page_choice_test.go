package app

import (
	"encoding/json"
	"strings"
	"testing"

	"github.com/egoist/mygo/ui"
)

// phoneNative is a phone's web views (native_pages_phone.go): a card opens in
// them only when asked (OptIn), and one can be let go (LetGo).
type phoneNative struct {
	fakeNative
	letGo []string
}

func (*phoneNative) OptIn() bool           { return true }
func (p *phoneNative) LetGo(card string)   { p.letGo = append(p.letGo, card) }
func (*phoneNative) Shows(url string) bool { return !strings.HasPrefix(url, "file:") }

func phoneStore(t *testing.T, url string) (*Store, *castView, *phoneNative) {
	t.Helper()
	native := &phoneNative{fakeNative: fakeNative{ready: true}}
	s, _, _ := cursorPage(t)
	src := &cookieSource{Source: s.src}
	s.src, s.Native = src, native
	s.update = func(fn func()) { fn() }
	s.Workspace.Nodes = append(s.Workspace.Nodes, Card{ID: "c1", Kind: "browser", Name: "GitHub", URL: url})
	v := &castView{id: "c1", open: true, line: p3QuietLine{}, w: cursorPageW, h: cursorPageH}
	v.native = s.nativeFor(v)
	return s, v, native
}

func showPage(s *Store, v *castView) {
	ui.Render(func(c *ui.Context) { v.pageView(c, InkOf(s.Skin, false), "page", 600, 400) }, 600, 400, 1)
}

// Owner 12-20 「默认走串流」: on a phone a web page of the Mac's card is the
// Mac's page (the cast); the phone's own browser opens only when asked, and
// closing it lets its web view go (its logins handed back to the Mac first).
func TestAPhoneShowsTheMacsPageUntilItsBrowserIsAskedFor(t *testing.T) {
	s, v, native := phoneStore(t, "https://github.com/login")
	showPage(s, v)
	if len(native.shown) != 0 {
		t.Fatalf("a phone opened the card in its own web view unasked: %+v", native.shown)
	}
	s.setPhonePage("c1", true)
	showPage(s, v)
	if len(native.shown) == 0 || native.shown[0].URL != "https://github.com/login" {
		t.Fatalf("the phone's browser, asked for, did not open the page: %+v", native.shown)
	}
	native.shown = nil
	s.setPhonePage("c1", false)
	showPage(s, v)
	if len(native.shown) != 0 {
		t.Fatal("back to the Mac's page, the phone's web view still showed")
	}
	if len(native.letGo) != 1 || native.letGo[0] != "c1" {
		t.Fatalf("the phone's web view was not let go: %v", native.letGo)
	}
}

// A desktop shows its own cards in its web view without being asked (owner 12-07): unchanged.
func TestADesktopStillShowsItsCardsInItsWebView(t *testing.T) {
	native := &fakeNative{ready: true}
	s, v := nativeStore(t, "https://github.com/login", native)
	showPage(s, v)
	if len(native.shown) == 0 {
		t.Fatal("the desktop's own card left its web view")
	}
	if s.phonePageShows(s.itemCard("c1"), "https://github.com/login") {
		t.Fatal("a desktop offers the phone's browser")
	}
}

// `cookrew browser handoff`: the card goes back to the Mac's page the moment
// the handoff opens, and its phone web view goes, so no second browser stays
// on the pending sign-in (efe5fbc26). The person may still open the phone's
// browser on it (a passkey): the same open handoff does not take it back again.
func TestAHandoffTakesThePhoneToTheMacsPage(t *testing.T) {
	s, v, native := phoneStore(t, "https://github.com/login")
	s.setPhonePage("c1", true)
	open := json.RawMessage(`[{"cardId":"c1","reason":"Sign in to GitHub","agentName":"a","cardName":"GitHub"}]`)
	s.applyHandoffs(open)
	showPage(s, v)
	if len(native.shown) != 0 {
		t.Fatal("a handed-over card stayed in the phone's web view")
	}
	if len(native.letGo) != 1 {
		t.Fatalf("the phone's web view on the sign-in was not let go: %v", native.letGo)
	}
	// A passkey: the person opens the phone's browser by hand.
	s.setPhonePage("c1", true)
	s.applyHandoffs(open) // the list again (another card's change): no take-back
	showPage(s, v)
	if len(native.shown) == 0 {
		t.Fatal("the phone's browser, asked for during a handoff, was taken back")
	}
	// Handed back, then handed over again: back to the Mac's page.
	s.applyHandoffs(json.RawMessage(`[]`))
	if !s.phonePages["c1"] {
		t.Fatal("a handoff that closed took the person's choice")
	}
	s.applyHandoffs(open)
	if s.phonePages["c1"] {
		t.Fatal("a new handoff left the card in the phone's browser")
	}
	// A list that cannot be read changes nothing.
	s.applyHandoffs(json.RawMessage(`{"nope":1}`))
	if !s.handedOver["c1"] {
		t.Fatal("an unreadable list cleared the handoff")
	}
}

func TestPhoneHandoffOffersAnExplicitBrowserBeforeSignIn(t *testing.T) {
	s, v, native := phoneStore(t, "https://github.com/login")
	open := json.RawMessage(`[{"cardId":"c1","reason":"Sign in","agentName":"Agent"}]`)
	s.applyHandoffs(open)
	view := func(c *ui.Context) {
		RegisterFonts()
		k := InkOf(s.Skin, false)
		card := *s.itemCard("c1")
		h := 400 - s.artifactFoot(c, k, card, 320, 400)
		top := s.phonePageHandoffChoice(c, k, card, 320, 0)
		At(ui.Box(c).Size(320, h-top).Children(func() {
			v.viewWith(c, k, "page", 320, h-top, nil)
		}), 0, float64(top))
	}
	tt := ui.NewTester(view, 320, 400)
	tt.Frame()
	if s.phonePages["c1"] || len(native.shown) != 0 {
		t.Fatal("a handoff opened another browser without asking")
	}
	must(t, tt.Click("Use phone browser"))
	s.applyHandoffs(open)
	tt.Frame()
	if !s.phonePages["c1"] || len(native.shown) == 0 || s.handoffOf("c1") == nil {
		t.Fatal("choosing the phone browser did not keep the same handoff open there")
	}
	if !tt.HasText("Finish signing in on this phone.") {
		t.Fatalf("the handoff does not say which browser to finish in: %q", tt.Texts())
	}
	if _, ok := tt.Find("Done, hand back to Agent"); !ok {
		t.Fatal("the phone's browser covered the handoff controls")
	}
	must(t, tt.Click("Mac's page"))
	tt.Frame()
	if s.phonePages["c1"] || len(native.letGo) != 1 || s.handoffOf("c1") == nil {
		t.Fatal("returning to the Mac's page did not leave the phone view and keep the handoff")
	}
}

// The way between the two is a button on the page's frame, worded so the two
// can be told apart; a page the phone's browser cannot open has none, nor does a castOnly card.
func TestThePhonesBrowserIsAButtonOnTheFrame(t *testing.T) {
	s, v, native := phoneStore(t, "https://github.com/login")
	k := InkOf(s.Skin, false)
	view := func(c *ui.Context) {
		RegisterFonts()
		card := s.itemCard("c1")
		ui.Box(c).Size(600, 400).Children(func() {
			v.viewWith(c, k, "page", 600, 400, func() { s.phonePageButton(c, k, card, card.URL) })
			s.phonePageHandNoteOn(c, k, card, 600)
		})
	}
	tt := ui.NewTester(view, 600, 400)
	tt.Frame()
	if err := tt.Click(phonePageOpen); err != nil {
		t.Fatalf("no %q on the frame: %v (%q)", phonePageOpen, err, tt.Texts())
	}
	tt.Frame()
	if !s.phonePages["c1"] || len(native.shown) == 0 {
		t.Fatal("the button did not open the phone's browser")
	}
	if err := tt.Click(phonePageBack); err != nil {
		t.Fatalf("no %q once in the phone's browser: %v", phonePageBack, err)
	}
	tt.Frame()
	if s.phonePages["c1"] {
		t.Fatal("the button did not go back to the Mac's page")
	}
	// Handed over: the note says where the login goes.
	s.applyHandoffs(json.RawMessage(`[{"cardId":"c1","reason":"r","agentName":"a","cardName":"n"}]`))
	tt.Frame()
	if !tt.HasText(phonePageHandNote) {
		t.Fatalf("a handed-over card does not say where to sign in: %q", tt.Texts())
	}
	if _, ok := tt.Find(phonePageOpen); !ok {
		t.Fatal("the phone's browser (a passkey's way) cannot be reached during a handoff")
	}
	card := s.itemCard("c1")
	if s.phonePageShows(card, "file:///Users/me/report.html") {
		t.Fatal("a file of the Mac offered the phone's browser")
	}
	card.CastOnly = true
	if s.phonePageShows(card, card.URL) {
		t.Fatal("a castOnly card offered the phone's browser")
	}
}
