package app

import (
	"context"
	"errors"
	"net"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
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
//     not here — opened, it would be THIS device's port — so the press asks
//     that machine for a one-time claim on a name under d.cookrew.dev and
//     opens the first one this device reaches directly (B1, below); when
//     none is reached the button is dead and says why;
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
	extForward                     // the far machine's loopback port, by name (B1)
)

type externalPlan struct {
	act  externalAct
	href string
	why  string // the tooltip when it is not a plain open
	// extForward: the loopback port, the path and query, and the fragment to land on.
	port int
	path string
	frag string
}

// planExternal is what the button does with raw. remote: the card is on another
// machine, called machine; fileCard: the card is a file artifact. Without a
// line that mints port names (fwdNo), the far machine's loopback is dead.
func planExternal(raw string, remote, fileCard bool, machine string) externalPlan {
	return planExternalFwd(raw, remote, fileCard, machine, fwdNo)
}

// planExternalFwd is planExternal knowing whether the far machine's ports can
// be opened by name (B1): fwdTry offers it, fwdMissed / fwdNoName say why not.
func planExternalFwd(raw string, remote, fileCard bool, machine string, fwd fwdState) externalPlan {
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
		port := loopbackPort(u)
		if port >= forwardPortMin {
			switch fwd {
			case fwdTry:
				return externalPlan{act: extForward, href: href, port: port, path: u.RequestURI(), frag: u.EscapedFragment(),
					why: "Open in your browser, straight from " + machine + " (same Wi-Fi or tailnet)"}
			case fwdMissed:
				return externalPlan{act: extOff, why: "This page runs on " + machine + " itself: your browser reaches it only on the same Wi-Fi or tailnet as " + machine}
			case fwdNoName:
				return externalPlan{act: extOff, why: "This page runs on " + machine + " itself: " + machine + " can't share it by name (sign in to Cookrew there, or update it)"}
			}
		}
		return externalPlan{act: extOff, why: "This page runs on " + machine + " itself: it opens in its card here"}
	}
	return externalPlan{act: extOpen, href: href}
}

// loopbackPort is the port an address names, its scheme's when it names none.
func loopbackPort(u *url.URL) int {
	if p := u.Port(); p != "" {
		n, err := strconv.Atoi(p)
		if err != nil {
			return 0
		}
		return n
	}
	if strings.EqualFold(u.Scheme, "https") {
		return 443
	}
	return 80
}

// B1 — THE FAR MACHINE'S LOOPBACK, BY NAME (native/OPEN-IN-BROWSER.md §5).
// The machine mints a one-time claim and the names it may be spent on,
// `p<port>--<address>.<id>.d.cookrew.dev` for each address it publishes; this
// device's browser can use one only when it reaches that address directly
// (same Wi-Fi, or a tailnet). So a press asks for the claim, pings every name
// at once, and opens the first that answers. A press that finds none leaves
// the button dead, saying why, for a minute; then it may be tried again.

// forwardPortMin is name-forward.ts · loopbackPortAllowed's floor.
const forwardPortMin = 1024

type fwdState int

const (
	fwdNo     fwdState = iota // this line cannot mint names (the desktop, an old source)
	fwdTry                    // offer it
	fwdMissed                 // the last press reached no name from here
	fwdNoName                 // the machine would not mint (no account or certificate, or an older Cookrew)
)

// forwardMissFor is how long a miss keeps the button dead before it may be tried again.
const forwardMissFor = time.Minute

// forwardReach is the Store's memory of the last press.
type forwardReach struct {
	busy     bool
	missedAt time.Time
	noName   bool // the miss was the machine's refusal, not this device's reach
}

func (f forwardReach) state(now time.Time) fwdState {
	if f.missedAt.IsZero() || now.Sub(f.missedAt) >= forwardMissFor {
		return fwdTry
	}
	if f.noName {
		return fwdNoName
	}
	return fwdMissed
}

// forwardProbe answers whether this device reaches a port name (GET
// /__cookrew/ping: 204, CORS-open, no cookie, nothing in it).
var forwardProbe = func(ctx context.Context, origin string) bool {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, origin+"/__cookrew/ping", nil)
	if err != nil {
		return false
	}
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		return false
	}
	res.Body.Close()
	return res.StatusCode == http.StatusNoContent
}

// forwardProbeWait bounds one round of pings; a direct path answers far inside it.
const forwardProbeWait = 3 * time.Second

// errNoName is the machine's refusal to mint (409, 404 from an older daemon, 403).
var errNoName = errors.New("no port names")

// forwardHref is the claim's URL on the first name this device reaches, or an error.
func forwardHref(ctx context.Context, mac source.MacForward, p externalPlan) (string, error) {
	claim, err := mac.ForwardClaim(ctx, p.port, p.path)
	if err != nil || len(claim.Names) == 0 || !strings.HasPrefix(claim.Claim, "/__cookrew/claim?") {
		return "", errNoName
	}
	port := ""
	if claim.Port != 0 && claim.Port != 443 {
		port = ":" + strconv.Itoa(claim.Port)
	}
	pctx, cancel := context.WithTimeout(ctx, forwardProbeWait)
	defer cancel()
	won := make(chan string, len(claim.Names))
	for _, name := range claim.Names {
		origin := "https://" + strings.ToLower(name) + port
		go func() {
			if forwardProbe(pctx, origin) {
				won <- origin
			} else {
				won <- ""
			}
		}()
	}
	for range claim.Names {
		if origin := <-won; origin != "" {
			href := origin + claim.Claim
			if p.frag != "" {
				href += "#" + p.frag
			}
			return href, nil
		}
	}
	return "", errors.New("no name reached")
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
	fwd := fwdNo
	if _, ok := s.src.(source.MacForward); ok {
		fwd = s.fwd.state(time.Now())
	}
	return planExternalFwd(raw, s.isRemote(), isFileCard(card), s.PathDesktop, fwd)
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
	case extForward:
		mac, ok := s.src.(source.MacForward)
		if !ok || s.fwd.busy {
			return false
		}
		s.fwd.busy = true
		later(s, 15*time.Second, func(ctx context.Context) (string, error) { return forwardHref(ctx, mac, p) },
			func(href string, err error) {
				s.fwd.busy = false
				if err != nil || href == "" {
					s.fwd.missedAt, s.fwd.noName = time.Now(), errors.Is(err, errNoName)
					return
				}
				s.fwd = forwardReach{}
				externalOpener(href)
			})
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
