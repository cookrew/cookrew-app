package app

import (
	"strings"
	"testing"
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
