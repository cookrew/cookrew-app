package app

import (
	"crypto/rand"
	"fmt"
	"regexp"
	"strings"
)

// A browser card's tabs and its address bar, pure (shared/model.ts ·
// browserTabs/activeBrowserTab, shared/address-bar.ts · resolveAddress,
// BrowserLayer.tsx · shortUrl/hostOf/pageHeading/pageSubhead and the tab
// edits of BrowserHost). Checked against the TS (browser_tabs_oracle_test.go).

// browserTabs is a card's tabs; a card saved before tabs is one tab of its url.
func browserTabs(card Card) []CardTab {
	if len(card.Tabs) > 0 {
		return card.Tabs
	}
	return []CardTab{{ID: card.ID + "-tab-0", URL: card.URL, Title: ""}}
}

func activeBrowserTab(card Card) CardTab {
	tabs := browserTabs(card)
	for _, t := range tabs {
		if t.ID == card.ActiveTabID {
			return t
		}
	}
	return tabs[0]
}

// ── the address bar (address-bar.ts) ─────────────────────────────────────

const searchURL = "https://duckduckgo.com/?q="

var (
	hasScheme    = regexp.MustCompile(`(?i)^[a-z][a-z0-9+.-]*:`)
	hostPort     = regexp.MustCompile(`(?i)^(?:[a-z0-9-]+(?:\.[a-z0-9-]+)*|\[[0-9a-f:]+\]):[0-9]{1,5}(?:[/?#]|$)`)
	dottedHost   = regexp.MustCompile(`(?i)^[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,}(?:[/?#]|$)`)
	ipv4Typed    = regexp.MustCompile(`^[0-9]{1,3}(?:\.[0-9]{1,3}){3}(?:[:/?#]|$)`)
	insecureHost = regexp.MustCompile(`(?i)^(?:localhost|0\.0\.0\.0|\[::1\]|.+\.local)$`)
	bareLoopback = regexp.MustCompile(`(?i)^localhost(?:[:/?#]|$)`)
)

var navigableSchemes = map[string]bool{"http": true, "https": true, "about": true, "file": true}

// resolveAddress is what was typed as what to navigate to; ok=false for nothing to go to.
func resolveAddress(typed string) (string, bool) {
	text := jsTrim(typed)
	if text == "" {
		return "", false
	}
	if hostPort.MatchString(text) || dottedHost.MatchString(text) || ipv4Typed.MatchString(text) || bareLoopback.MatchString(text) {
		if u, ok := parseWebURL(schemeFor(typedHost(text)) + "//" + text); ok {
			return u.href(), true
		}
		return searchFor(text), true
	}
	if hasScheme.MatchString(text) {
		if u, ok := parseWebURL(text); ok && navigableSchemes[u.scheme] {
			return u.href(), true
		}
	}
	return searchFor(text), true
}

// searchFor is a search for text that is not an address (encodeURIComponent).
func searchFor(query string) string {
	var b strings.Builder
	b.WriteString(searchURL)
	for i := 0; i < len(query); i++ {
		c := query[i]
		if isAlpha(c) || c >= '0' && c <= '9' || strings.IndexByte("-_.!~*'()", c) >= 0 {
			b.WriteByte(c)
		} else {
			fmt.Fprintf(&b, "%%%02X", c)
		}
	}
	return b.String()
}

func typedHost(text string) string {
	authority := text
	if i := strings.IndexAny(text, "/?#"); i >= 0 {
		authority = text[:i]
	}
	if strings.HasPrefix(authority, "[") {
		return authority
	}
	h, _, _ := strings.Cut(authority, ":")
	return h
}

func schemeFor(host string) string {
	if insecureHost.MatchString(host) || ipv4Typed.MatchString(host) {
		return "http:"
	}
	return "https:"
}

// ── the title row (BrowserLayer.tsx) ─────────────────────────────────────

// shortURL is an address as host and path.
func shortURL(raw string) string {
	u, ok := parseWebURL(raw)
	if !ok {
		return raw
	}
	if u.path != "/" {
		return u.host() + u.path
	}
	return u.host()
}

// urlHost is the address's host alone, or the address when it has none to read.
func urlHost(raw string) string {
	u, ok := parseWebURL(raw)
	if !ok {
		return raw
	}
	return u.host()
}

// pageHeading is the page's title, or its address while it has none.
func pageHeading(tab CardTab) string {
	if title := jsTrim(tab.Title); title != "" {
		return title
	}
	return shortURL(tab.URL)
}

// pageSubhead is the host under the title, unless it would repeat it.
func pageSubhead(tab CardTab) string {
	heading, host := pageHeading(tab), urlHost(tab.URL)
	if host != "" && host != heading {
		return host
	}
	return ""
}

// tabLabel is a tab chip's words.
func tabLabel(tab CardTab) string {
	if tab.Title != "" {
		return tab.Title
	}
	return shortURL(tab.URL)
}

// ── the tab edits (BrowserHost): each is the node:update patch it makes ──

func newTabID() string {
	b := make([]byte, 16)
	rand.Read(b)
	b[6] = b[6]&0x0f | 0x40
	b[8] = b[8]&0x3f | 0x80
	return fmt.Sprintf("%x-%x-%x-%x-%x", b[0:4], b[4:6], b[6:8], b[8:10], b[10:16])
}

func selectTabPatch(tab CardTab) map[string]any {
	return map[string]any{"activeTabId": tab.ID, "url": tab.URL}
}

// closeTabPatch closes a tab; the last one stays (nil).
func closeTabPatch(card Card, id string) map[string]any {
	tabs := browserTabs(card)
	if len(tabs) == 1 {
		return nil
	}
	index := -1
	var remaining []CardTab
	for i, t := range tabs {
		if t.ID == id {
			index = i
		} else {
			remaining = append(remaining, t)
		}
	}
	active := activeBrowserTab(card)
	next := active
	if active.ID == id {
		at := index
		if at < 0 || at > len(remaining)-1 {
			at = len(remaining) - 1
		}
		next = remaining[at]
	}
	return map[string]any{"tabs": remaining, "activeTabId": next.ID, "url": next.URL}
}

func addTabPatch(card Card, id string) map[string]any {
	tab := CardTab{ID: id, URL: "about:blank", Title: ""}
	return map[string]any{"tabs": append(append([]CardTab{}, browserTabs(card)...), tab), "activeTabId": tab.ID, "url": tab.URL}
}

// navigatePatch is the address bar committed on a tab (patchTab); nil when nothing changes.
func navigatePatch(card Card, tabID, address string) map[string]any {
	tabs := browserTabs(card)
	var next []CardTab
	found := false
	for _, t := range tabs {
		if t.ID == tabID {
			found = true
			if t.URL == address {
				return nil
			}
			t.URL = address
		}
		next = append(next, t)
	}
	if !found {
		return nil
	}
	patch := map[string]any{"tabs": next}
	if activeBrowserTab(card).ID == tabID {
		patch["url"] = address
	}
	return patch
}
