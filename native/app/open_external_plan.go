package app

import (
	"net"
	"net/url"
	"strings"

	mygo "github.com/egoist/mygo"
)

// WHAT "OPEN IN YOUR BROWSER" DOES, BY WHERE THE PAGE IS (owner 12-19 21:37;
// native/OPEN-IN-BROWSER.md). The button hands a page to the system browser of
// the device the app runs on. On the desktop that is the card's own machine
// (the desktop app is never the console), so every href m17CanonicalExternalURL
// lets through opens as it always did. In the console and on a phone the card
// lives on ANOTHER machine:
//
//   - a web address opens as it is: it is the same page from anywhere;
//   - that machine's loopback (127.0.0.1, localhost, [::1], *.localhost) is
//     not here — opened, it would be THIS device's port — so the button is
//     dead and says why (a name under d.cookrew.dev is the design for it, B1);
//   - a file of that machine: a file artifact's bytes come over the machine's
//     FTP door (core/ftps) into the artifact sheet, to see or Save here; any
//     other path the door does not serve, so the button is dead and says why.
//
// This only ever NARROWS m17CanonicalExternalURL (which is external-url.ts ·
// canonicalExternalUrl, the daemon's own list): nothing it refuses opens here.

type externalAct int

const (
	extOff      externalAct = iota // dead, with why
	extOpen                        // href to the system browser
	extArtifact                    // the card's file artifact, fetched into the sheet
)

type externalPlan struct {
	act  externalAct
	href string
	why  string // the tooltip when it is not a plain open
}

// planExternal is what the button does with raw. remote: the card is on another
// machine, called machine; fileCard: the card is a file artifact.
func planExternal(raw string, remote, fileCard bool, machine string) externalPlan {
	href := m17CanonicalExternalURL(raw)
	if href == "" {
		return externalPlan{act: extOff, why: "This page can't be opened in a browser"}
	}
	if !remote {
		return externalPlan{act: extOpen, href: href}
	}
	if machine == "" {
		machine = "its machine"
	}
	u, err := url.Parse(href)
	if err != nil {
		return externalPlan{act: extOff, why: "This page can't be opened in a browser"}
	}
	if strings.EqualFold(u.Scheme, "file") {
		if fileCard {
			return externalPlan{act: extArtifact, why: "Get this file from " + machine}
		}
		return externalPlan{act: extOff, why: "This file is on " + machine + ": keep it as a file artifact to get it here"}
	}
	if loopbackName(u.Hostname()) {
		return externalPlan{act: extOff, why: "This page runs on " + machine + " itself: it opens in its card here"}
	}
	return externalPlan{act: extOpen, href: href}
}

// loopbackName is a host that names the machine it is asked on.
func loopbackName(host string) bool {
	h := strings.ToLower(strings.TrimSuffix(strings.Trim(host, "[]"), "."))
	if h == "localhost" || strings.HasSuffix(h, ".localhost") {
		return true
	}
	if ip := net.ParseIP(h); ip != nil {
		return ip.IsLoopback() || ip.IsUnspecified()
	}
	return false
}

// externalPlanFor is planExternal for a card of this store (card may be nil).
func (s *Store) externalPlanFor(card *Card, raw string) externalPlan {
	return planExternal(raw, s.isRemote(), isFileCard(card), s.PathDesktop)
}

// Where runExternal hands its work (tests watch them).
var (
	externalOpener   = func(href string) { go mygo.Shell.OpenExternal(href) }
	externalArtifact = (*Store).openArtifact
)

// runExternal does what the plan says; false when it does nothing.
func (s *Store) runExternal(p externalPlan, card *Card) bool {
	switch p.act {
	case extOpen:
		externalOpener(p.href)
		return true
	case extArtifact:
		if card == nil || card.File == nil {
			return false
		}
		externalArtifact(s, card.ID, card.File.Name)
		return true
	}
	return false
}

// downloadMime is the type a saved blob is given.
func downloadMime(mime string) string {
	if mime == "" {
		return "application/octet-stream"
	}
	return mime
}
