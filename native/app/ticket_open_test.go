package app

import (
	"strings"
	"testing"
	"time"

	"github.com/egoist/mygo/ui"
)

const ticketTable = "https://cookrew.dev/app/table#0a1b2c3d-1111-4222-8333-444455556666/" + "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"

func ticketPage(to string) string {
	return `<!doctype html><meta charset="utf-8"><title>Blackjack</title><meta name="cookrew-opens" content="` + to + `"><p>ticket</p>`
}

func TestATicketNamesOnlyATableOfTheSitesTableApp(t *testing.T) {
	for _, to := range []string{ticketTable, "https://cookrew.dev/app/table#0a1b2c3d-1111-4222-8333-444455556666/abcdef012345"} {
		if got := ticketOpens(ticketPage(to)); got != to {
			t.Fatalf("ticket to %q read as %q", to, got)
		}
	}
	for _, to := range []string{
		"https://example.com/app/table#0a1b2c3d-1111-4222-8333-444455556666/" + strings.Repeat("a", 64),
		"http://cookrew.dev/app/table#0a1b2c3d-1111-4222-8333-444455556666/abcdef012345",
		"https://cookrew.dev/app/table?x=secret#0a1b2c3d-1111-4222-8333-444455556666/abcdef012345",
		"https://cookrew.dev/app/note#0a1b2c3d-1111-4222-8333-444455556666/abcdef012345",
		"https://cookrew.dev.evil.example/app/table#0a1b2c3d-1111-4222-8333-444455556666/abcdef012345",
		"https://cookrew.dev/app/table#0a1b2c3d-1111-4222-8333-444455556666/" + strings.Repeat("a", 63),
		"https://cookrew.dev/app/table#0a1b2c3d-1111-4222-8333-444455556666/abcdef012345&code=x",
		"https://cookrew.dev/app/table#../abcdef012345",
		"https://cookrew.dev/app/table#machine-1/abcdef012345",
		// The apps host's own tables are no longer a ticket's.
		"https://note.cookrew.dev/g/abcdef012345",
	} {
		if got := ticketOpens(ticketPage(to)); got != "" {
			t.Fatalf("%q was taken as a table: %q", to, got)
		}
	}
	if got := ticketOpens(strings.Repeat(" ", ticketHeadMost) + ticketPage(ticketTable)); got != "" {
		t.Fatalf("an address past the head was taken: %q", got)
	}
}

// A ticket someone else's agent sent shows its table in the card, not the sealed page that could not go there.
func TestAPhoneShowsATicketsTableInTheCard(t *testing.T) {
	page := []byte(ticketPage(ticketTable))
	s, native, _, updates := phoneFileStore(t, "ticket.html", page, page)
	for i := range s.Workspace.Nodes {
		if s.Workspace.Nodes[i].File != nil {
			s.Workspace.Nodes[i].Artifact = &CardArtifact{ID: "a_1", Version: 1, From: "member"}
		}
	}
	drawFile(s)
	(<-updates)()
	drawFile(s)
	if len(native.shown) == 0 {
		t.Fatal("nothing shown")
	}
	last := native.shown[len(native.shown)-1]
	if last.URL != ticketTable || last.Sealed || last.HTML != "" {
		t.Fatalf("the ticket did not show its table: %+v", last)
	}
}

// A page that is no artifact names no table, whatever its head says.
func TestOnlyAnArtifactIsATicket(t *testing.T) {
	head := func() string { return ticketPage(ticketTable) }
	plain := &Card{ID: "c1", File: &CardFile{Name: "ticket.html", Hash: "h-plain"}}
	if got := ticketOf(plain, "html", head); got != "" {
		t.Fatalf("a plain file was a ticket: %q", got)
	}
	art := &Card{ID: "c2", File: &CardFile{Name: "ticket.html", Hash: "h-art"}, Artifact: &CardArtifact{ID: "a_1", Version: 1}}
	if got := ticketOf(art, "html", head); got != ticketTable {
		t.Fatalf("an artifact's ticket read as %q", got)
	}
	if got := ticketOf(art, "text", head); got != "" {
		t.Fatalf("a text file was a ticket: %q", got)
	}
}

// The console in a browser shows no page in a card: a ticket there is a card with one press that
// opens the table in a tab of its own, and any other page keeps its file face.
func TestWhereNoPageIsShownATicketOpensItsTableInATab(t *testing.T) {
	// What a page names is kept for the life of the process: a run after another in it starts with none.
	ticketSeen = map[string]string{}
	var opened []string
	prev := externalOpener
	externalOpener = func(href string) { opened = append(opened, href) }
	t.Cleanup(func() { externalOpener = prev })
	draw := func(s *Store) *ui.Tester {
		v := s.openCast("f1", "", nil)
		return ui.NewTester(func(c *ui.Context) { v.pageView(c, InkOf(s.Skin, false), "page", 390, 600) }, 390, 600)
	}
	artifact := func(s *Store) {
		for i := range s.Workspace.Nodes {
			if s.Workspace.Nodes[i].File != nil {
				s.Workspace.Nodes[i].Artifact = &CardArtifact{ID: "a_1", Version: 1, From: "member"}
			}
		}
	}

	// Its own bytes: what a page names is remembered by its hash.
	page := []byte(ticketPage(ticketTable) + "<!-- console -->")
	s, _, _, updates := phoneFileStore(t, "ticket.html", page, page)
	s.Native = nil
	artifact(s)
	if _, ok := draw(s).Find("Open the table"); ok {
		t.Fatal("the table was offered before the ticket's bytes came")
	}
	(<-updates)()
	tt := draw(s)
	must(t, tt.Click("Open the table"))
	if len(opened) != 1 || opened[0] != ticketTable {
		t.Fatalf("the ticket opened %q", opened)
	}

	// A page that names no table, and a ticket that is no artifact: the file's face, as before.
	plain := []byte("<!doctype html><title>notes</title><p>notes</p>")
	s, _, _, updates = phoneFileStore(t, "notes.html", plain, plain)
	s.Native = nil
	artifact(s)
	draw(s)
	// The fetch answers from a goroutine of its own, after the frame that asked for it.
	select {
	case fn := <-updates:
		fn()
	case <-time.After(10 * time.Second):
		t.Fatal("a small artifact page was not looked at")
	}
	if _, ok := draw(s).Find("Open the table"); ok {
		t.Fatal("a page that names no table offers one")
	}
	s, _, _, updates = phoneFileStore(t, "ticket.html", page, page)
	s.Native = nil
	if _, ok := draw(s).Find("Open the table"); ok {
		t.Fatal("a plain file offers a table")
	}
	select {
	case <-updates:
		t.Fatal("a plain file was fetched to look for a ticket")
	default:
	}
}

// A phone away from the computer's network could not fetch the ticket's bytes, and its card stood at
// "opening" with no table (owner 12-26). The card carries the table the computer read: it shows at once,
// before any byte of the page is here; an address that is no table of the site is not taken from a card either.
func TestATicketShowsTheTableItsCardCarriesBeforeAnyByteIsFetched(t *testing.T) {
	page := []byte(ticketPage(ticketTable) + "<!-- carried -->")
	mark := func(s *Store, opens string) {
		for i := range s.Workspace.Nodes {
			if s.Workspace.Nodes[i].File != nil {
				s.Workspace.Nodes[i].Artifact = &CardArtifact{ID: "a_1", Version: 1, Opens: opens}
			}
		}
	}
	s, native, _, _ := phoneFileStore(t, "ticket.html", page, page)
	mark(s, ticketTable)
	drawFile(s) // the fetch's answer is never taken: updates stays unread
	if len(native.shown) == 0 {
		t.Fatal("nothing shown before the bytes came")
	}
	if last := native.shown[len(native.shown)-1]; last.URL != ticketTable || last.Sealed || last.HTML != "" {
		t.Fatalf("the card's table was not shown: %+v", last)
	}

	plain := []byte("<!doctype html><title>notes</title><p>carried elsewhere</p>")
	s, native, _, updates := phoneFileStore(t, "notes.html", plain, plain)
	mark(s, "https://example.com/app/table#0a1b2c3d-1111-4222-8333-444455556666/abcdef012345")
	drawFile(s)
	(<-updates)()
	drawFile(s)
	for _, shown := range native.shown {
		if strings.Contains(shown.URL, "example.com") {
			t.Fatalf("an address that is no table of the site was shown: %+v", shown)
		}
	}
}
