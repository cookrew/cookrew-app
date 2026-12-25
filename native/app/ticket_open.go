package app

import (
	"io"
	"os"
	"regexp"
)

// A TICKET is an artifact page that names a table an agent hosts, at the site's table app
// (cookrew.dev/app/table; note-site/host-kit.mjs · ticketHtml). A page someone else sent runs sealed and may not leave, not even by a link the person
// presses (file_view.go · foreignPage), so the page never takes anyone there: the app reads the
// address out of the page's bytes, takes it only when it is the site's table app, and shows that
// table in the card. The table's own page is the site's, and the host's part of it runs in a
// frame with no storage and an origin of its own (registry/src/site-static.ts · TABLE_FRAME_POLICY).

// ticketHeadMost is how far into a page the address is looked for.
const ticketHeadMost = 4096

// ticketTablePattern is a table's address at the site's table app: the computer it lives on, then
// its host key's fingerprint or the table (src/main/app-table-remote.ts · ticketAddress).
const ticketTablePattern = `https://cookrew\.dev/app/table#[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/(?:[0-9a-f]{64}|[a-z0-9]{12})`

var (
	ticketMeta    = regexp.MustCompile(`<meta name="cookrew-opens" content="(` + ticketTablePattern + `)">`)
	ticketAddress = regexp.MustCompile(`^` + ticketTablePattern + `$`)
)

// isTicketTable is whether an address is a table of the apps host, as a ticket names one.
func isTicketTable(address string) bool { return ticketAddress.MatchString(address) }

// ticketOpens is the table a page's head names, or "".
func ticketOpens(page string) string {
	if len(page) > ticketHeadMost {
		page = page[:ticketHeadMost]
	}
	if m := ticketMeta.FindStringSubmatch(page); m != nil {
		return m[1]
	}
	return ""
}

// ticketSeenMost is how many pages' answers are kept.
const ticketSeenMost = 64

// ticketSeen keeps what each page named, by its bytes' hash (UI thread only): a view is built every frame.
var ticketSeen = map[string]string{}

// ticketOf is the table an artifact's page names, or "": head gives the start of the page.
func ticketOf(card *Card, kind string, head func() string) string {
	if card.Artifact == nil || kind != "html" || card.File == nil || card.File.Hash == "" {
		return ""
	}
	if to, ok := ticketSeen[card.File.Hash]; ok {
		return to
	}
	if len(ticketSeen) >= ticketSeenMost {
		ticketSeen = map[string]string{}
	}
	to := ticketOpens(head())
	ticketSeen[card.File.Hash] = to
	return to
}

// fileHead is the start of a file on this disk, "" when it cannot be read.
func fileHead(path string) string {
	f, err := os.Open(path)
	if err != nil {
		return ""
	}
	defer f.Close()
	buf := make([]byte, ticketHeadMost)
	n, _ := io.ReadFull(f, buf)
	return string(buf[:n])
}
