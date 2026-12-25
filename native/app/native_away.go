package app

import (
	"context"
	"errors"

	"github.com/egoist/mygo/ui"
)

// ANOTHER MACHINE'S FILE ARTIFACT SHOWS ITS PAGE HERE TOO (owner 12-25: a sandbox, this machine's
// own agents and another machine's agents are one UI; the three had drifted apart).
//
// A file artifact (a page an agent published, a picture, a text) shows its real page in its card
// and in full screen on this Mac, and on a phone, whose app fetches the bytes and loads them in
// its web view (file_view.go). Inside a machine entered in a desk's window, another machine of
// the account or a room's sandbox, the same card showed only the file's face with Get it: that
// store had no web view. It has this window's now, for a file's bytes and nothing else:
//
//   - it loads bytes fetched here, or the table a ticket names on the apps host (ticket_open.go);
//     never an address of that machine. A browser card's page lives in that machine's Chrome,
//     signed in there and on its network: the cast shows it (Shows is false).
//   - a room member's pages run sealed, the network off, as on a member's phone
//     (file_view.go · foreignPage).
//   - what it shows is no card of this Mac: the view is kept under the machine's name, this
//     Mac's daemon is never told it holds a card (NativeCard.Away), and no agent's step runs in
//     it. Only what the person does there is run: a selection read for a comment, a box drawn
//     over the page (artifact_desk.go, artifact_mark.go), which are reads.

// errAwayStep is why a step was refused in another machine's page.
var errAwayStep = errors.New("another machine's page takes no steps here")

// awayPages is a window's web views (host) for the files of the machine scope names.
type awayPages struct {
	host  NativePages
	scope string
}

// awayNative is the web views a store nested in this window gets, for the files of the machine
// scope names; nil where this window has none (a console in a browser).
func (s *Store) awayNative(scope string) NativePages {
	if s.Native == nil || scope == "" {
		return nil
	}
	return awayPages{host: s.Native, scope: scope}
}

// id is the name the window's host keeps card's view under: the machine's, then the card's.
func (a awayPages) id(card string) string { return a.scope + "/" + card }

func (a awayPages) Show(c *ui.Context, card NativeCard, w, h, radius float32, frozen bool, over func()) bool {
	if card.HTML == "" && !isTicketTable(card.URL) {
		return false // an address of that machine: not this window's to load
	}
	card.ID, card.Away, card.Cookies, card.Navigated = a.id(card.ID), true, nil, nil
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

// Shows is whether a browser card's page loads here (NativeShows): never, the cast shows it.
func (a awayPages) Shows(string) bool { return false }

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
