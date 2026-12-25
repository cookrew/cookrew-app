package app

import (
	"context"
	"errors"
	"net/url"
	"strconv"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// ANOTHER MACHINE'S FILE ARTIFACT SHOWS ITS PAGE HERE TOO (owner 12-25: a sandbox, this machine's
// own agents and another machine's agents are one UI; the three had drifted apart).
//
// A file artifact (a page an agent published, a picture, a text) shows its real page in its card
// and in full screen on this Mac, and on a phone, whose app fetches the bytes and loads them in
// its web view (file_view.go). Inside a machine entered in a desk's window, another machine of
// the account or a room's sandbox, the same card showed only the file's face with Get it: that
// store had no web view. It has this window's now, for a file's bytes and for one page more:
//
//   - it loads bytes fetched here, or the table a ticket names on the apps host (ticket_open.go).
//     A browser card's page lives in that machine's Chrome, signed in there and on its network:
//     the cast shows it (Shows is false).
//   - a room member's pages run sealed, the network off, as on a member's phone
//     (file_view.go · foreignPage).
//   - what it shows is no card of this Mac: the view is kept under the machine's name, this
//     Mac's daemon is never told it holds a card (NativeCard.Away), and no agent's step runs in
//     it. Only what the person does there is run: a selection read for a comment, a box drawn
//     over the page (artifact_desk.go, artifact_mark.go), which are reads.
//
// AND THAT MACHINE'S COBOARD IS ITS PAGE HERE, NOT A PICTURE OF ITS CHROME (owner 12-25:
// 「在a设备中访问b设备，查看coboard还是使用原生视图…目前不是原生视图，而是一个远程浏览器。要类似于
// 手机上访问」). The coboard is the one browser card that needs nothing of that machine's Chrome:
// no login, no cookie, only the Note host on that machine's loopback (/d/<workspace>). So, for a
// machine of the person's own account (never a room's: the loopback is its owner's alone), this
// window's web view loads it as a phone loads a page of its Mac: served on this desktop's
// loopback, each request handed over the sealed road to that machine (NativeCard.Reach,
// source.MacLoopback; native/phone_loopback.go). The sheet is the same page the machine shows
// itself: live, its own text, scrolled and typed into here. It stays apart as a file does: no
// card of this Mac, no cookie taken or given, no agent's step.

// errAwayStep is why a step was refused in another machine's page.
var errAwayStep = errors.New("another machine's page takes no steps here")

// awayPages is a window's web views (host) for the files of the machine scope names.
type awayPages struct {
	host  NativePages
	scope string
	// own: the machine is one of the person's own account. Its coboard shows as its page.
	own bool
}

// awayNative is the web views a store nested in this window gets, for the files of the machine
// scope names; nil where this window has none (a console in a browser).
func (s *Store) awayNative(scope string) NativePages {
	if s.Native == nil || scope == "" {
		return nil
	}
	return awayPages{host: s.Native, scope: scope}
}

// awayNativeOwn is awayNative for a machine of the person's own account: its coboard too shows
// as its page here (a room's sandbox is another person's machine, and keeps to its files).
func (s *Store) awayNativeOwn(scope string) NativePages {
	if s.Native == nil || scope == "" {
		return nil
	}
	return awayPages{host: s.Native, scope: scope, own: true}
}

// awayBoard is whether raw is a coboard on its machine's own loopback, at a port that
// machine forwards (loopback-forward.ts · loopbackPortAllowed): the one address of another
// machine a window loads.
func awayBoard(raw string) bool {
	if !isCoboardURL(raw) {
		return false
	}
	u, err := url.Parse(raw)
	if err != nil || u.Scheme != "http" || (u.Hostname() != "127.0.0.1" && u.Hostname() != "localhost") {
		return false
	}
	port, err := strconv.Atoi(u.Port())
	return err == nil && port >= 1024 && port <= 65535
}

// id is the name the window's host keeps card's view under: the machine's, then the card's.
func (a awayPages) id(card string) string { return a.scope + "/" + card }

func (a awayPages) Show(c *ui.Context, card NativeCard, w, h, radius float32, frozen bool, over func()) bool {
	var reach source.MacLoopback
	if card.HTML == "" && !isTicketTable(card.URL) {
		// An address of that machine: not this window's to load, but for the person's own
		// machine's coboard, over the line the card's store already holds to it.
		mac, ok := card.Cookies.(source.MacLoopback)
		if !a.own || !ok || !awayBoard(card.URL) {
			return false
		}
		reach = mac
	}
	card.ID, card.Away, card.Cookies, card.Navigated, card.Reach = a.id(card.ID), true, nil, nil, reach
	return a.host.Show(c, card, w, h, radius, frozen, over)
}

func (a awayPages) Failed(card string) string { return a.host.Failed(a.id(card)) }

// Targets places agents' cursors on a page's rows: another machine's agents have none here.
func (a awayPages) Targets(string, []string) (map[string]NativeRect, float64, float64) {
	return nil, 0, 0
}

// Run runs the person's own reads in the page, and no step of any other kind.
func (a awayPages) Run(ctx context.Context, card string, op NativeOp) (any, error) {
	if op.Op != "read" {
		return nil, errAwayStep
	}
	return a.host.Run(ctx, a.id(card), op)
}

// Held is the cards whose page agents may act in: none of another machine's.
func (a awayPages) Held() []NativeHold { return nil }

// Shows is whether a browser card's page loads here (NativeShows): the person's own machine's
// coboard, where this window's web view shows loopback pages at all; of the rest the cast.
func (a awayPages) Shows(raw string) bool {
	if !a.own || !awayBoard(raw) {
		return false
	}
	f, ok := a.host.(NativeShows)
	return !ok || f.Shows(raw)
}

// GaveWay is whether card's page could not load here (nativeGivesWay): the line to its machine
// dropped, the page's key was refused. Another machine's board then shows as it did before this
// window could load it, the cast of that machine's Chrome, for as long as its view is kept. A
// card of this Mac never gives way (owner 12-07): that rule is its own cards'.
func (a awayPages) GaveWay(card string) bool { return a.host.Failed(a.id(card)) != "" }

// pagesHeld is whether this pass builds the stage under a sheet, so its web views stay hidden
// (native_held.go): this store's own sheet, or, for a machine entered in a window, the window's.
func (s *Store) pagesHeld() bool {
	return s.nativeHeld || s.dockHost != nil && s.dockHost.nativeHeld
}

// pageMarks is whether card's page can be marked here: it is in this store's web view. Inside a
// machine entered in a window only its file artifacts are; its pages are on the cast.
func (s *Store) pageMarks(card Card) bool {
	return s.Native != nil && (s.dockHost == nil || isFileCard(&card))
}
