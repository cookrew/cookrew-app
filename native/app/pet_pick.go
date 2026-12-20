package app

import (
	"strings"
)

// WHICH AGENTS RIDE ON TOP OF EVERY PAGE, AND WHERE (pets/pet-pick.ts): the
// troop's order and geometry, pure. Checked against the renderer:
// pet_oracle_test.go (parity/oracle/pets.mjs).

// localeCompare, localeCompareBase and localeCompareShare live in
// collate_native.go (x/text) and collate_js.go (the browser's Intl.Collator).

// petURL is `new URL(raw)` for the pets' reads, credentials and all (the
// address bar's parser refuses them; a page's URL may carry them).
func petURL(raw string) (webURL, bool) {
	trimmed := strings.TrimFunc(raw, isC0Space)
	if i := strings.Index(trimmed, "://"); i > 0 {
		start := i + 3
		end := strings.IndexAny(trimmed[start:], "/\\?#")
		if end < 0 {
			end = len(trimmed) - start
		}
		if at := strings.LastIndexByte(trimmed[start:start+end], '@'); at >= 0 {
			trimmed = trimmed[:start] + trimmed[start+at+1:]
		}
	}
	return parseWebURL(trimmed)
}

// faviconOf is a browser's face when the Mac has no picture of its page: its site's icon, "" for none.
func faviconOf(raw string) string {
	u, ok := petURL(raw)
	if !ok || u.scheme != "https" && u.scheme != "http" {
		return ""
	}
	h := u.hostname
	if !strings.Contains(h, ".") || h == "localhost" || strings.HasPrefix(h, "127.") {
		return ""
	}
	return "https://" + u.host() + "/favicon.ico"
}
