package app

import (
	"context"
	"math"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/cookrew/cookrew-app/native/core/api"
	"github.com/cookrew/cookrew-app/native/core/rtcplane"
	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// shared/path-badge.ts (and the part of shared/reach-names.ts it reads): what
// the console's connection says — the path it rides, in one word and one
// sentence. Checked against the TypeScript (p7_path_badge_oracle_test.go).

// p7PathInput is PathBadgeInput.
type p7PathInput struct {
	origin, link, registryOrigin, machinesURL, desktopName string
	latencyMs                                              *float64
	probing, relayed                                       bool
	plane                                                  string // LAN TAILNET STUN TURN RELAY; "" none
	held                                                   string // DirectHeld; "" none
}

// p7PathView is PathBadgeView.
type p7PathView struct {
	state, word, sentence  string
	pulsing                bool
	desktopName, switchURL *string
	latencyMs              *float64
}

const p7DefaultRegistry = "https://api.cookrew.dev"

var p7PathSentences = map[string]string{
	"LAN":     "Direct over this Wi-Fi.",
	"TAILNET": "Via your tailnet.",
	"STUN":    "Direct to your Mac over the public internet, encrypted end to end.",
	"TURN":    "Direct to your Mac through its relay node, encrypted end to end.",
	"RELAY":   "Via cookrew.dev relay. It goes direct by itself when your Mac can be reached from here.",
	"OFFLINE": "Not reachable right now.",
	"PROBING": "Looking for the best way to your Mac.",
}

var p7HeldSentences = map[string]string{
	"old-mac":    "Via cookrew.dev relay. Update Cookrew on your Mac to go direct: this version cannot prove a direct link is its own.",
	"browser":    "Via cookrew.dev relay. This browser cannot check your Mac's signature, so it does not go direct.",
	"unproved":   "Via cookrew.dev relay. A direct link answered but could not prove it was your Mac, so it was not used.",
	"unpaired":   "Via cookrew.dev relay. Pair this device with your Mac to go direct: on the Mac, open New device → A phone.",
	"sealing":    "Via cookrew.dev relay. The sealed session to your Mac has not been confirmed yet.",
	"ice":        "Via cookrew.dev relay. Your Mac answered, but the direct link never opened (its addresses did not connect from here).",
	"sealedOnly": "Via cookrew.dev relay. Pair this device with your Mac to continue: on the Mac, open New device → A phone, then type its code at console.cookrew.dev/pair.",
}

// ── reach-names.ts: an address from the name a Mac spells it in ──

var (
	p7DigitsRe    = regexp.MustCompile(`^\d{1,3}$`)
	p7HextetRe    = regexp.MustCompile(`(?i)^[0-9a-f]{1,4}$`)
	p7IPv4LabelRe = regexp.MustCompile(`^\d{1,3}(?:-\d{1,3}){3}$`)
	p7IPv6LabelRe = regexp.MustCompile(`^[0-9a-f-]{1,45}$`)
	p7DeviceRe    = regexp.MustCompile(`^[a-z0-9][a-z0-9-]{7,62}$`)
)

func p7V4(text string) []int {
	parts := strings.Split(text, ".")
	if len(parts) != 4 {
		return nil
	}
	out := make([]int, 0, 4)
	for _, p := range parts {
		if !p7DigitsRe.MatchString(p) {
			return nil
		}
		n, _ := strconv.Atoi(p)
		if n > 255 {
			return nil
		}
		out = append(out, n)
	}
	return out
}

func p7Hextets(part string) ([]int, bool) {
	if part == "" {
		return []int{}, true
	}
	var out []int
	for _, h := range strings.Split(part, ":") {
		if !p7HextetRe.MatchString(h) {
			return nil, false
		}
		n, _ := strconv.ParseInt(h, 16, 32)
		out = append(out, int(n))
	}
	return out, true
}

func p7V6(text string) []int {
	halves := strings.Split(text, "::")
	if len(halves) > 2 {
		return nil
	}
	head, ok1 := p7Hextets(halves[0])
	tail := []int{}
	ok2 := true
	if len(halves) == 2 {
		tail, ok2 = p7Hextets(halves[1])
	}
	if !ok1 || !ok2 {
		return nil
	}
	gap := 8 - len(head) - len(tail)
	if (len(halves) == 1 && gap != 0) || (len(halves) == 2 && gap < 1) {
		return nil
	}
	filled := append([]int{}, head...)
	if len(halves) == 2 {
		filled = append(filled, make([]int, gap)...)
	}
	filled = append(filled, tail...)
	bytes := make([]int, 0, 16)
	for _, h := range filled {
		bytes = append(bytes, h>>8, h&0xff)
	}
	return bytes
}

// p7ParseAddress is parseAddress: family 4 or 6 and its bytes, or 0.
func p7ParseAddress(text string) (int, []int) {
	if text == "" || len([]rune(text)) > 45 {
		return 0, nil
	}
	bare := strings.ToLower(strings.TrimSuffix(strings.TrimPrefix(text, "["), "]"))
	if four := p7V4(bare); four != nil {
		return 4, four
	}
	if !strings.Contains(bare, ":") {
		return 0, nil
	}
	if six := p7V6(bare); six != nil {
		return 6, six
	}
	return 0, nil
}

func p7AddressText(family int, bytes []int) string {
	parts := make([]string, 0, 8)
	if family == 4 {
		for _, b := range bytes {
			parts = append(parts, strconv.Itoa(b))
		}
		return strings.Join(parts, ".")
	}
	for i := 0; i < 16; i += 2 {
		parts = append(parts, strconv.FormatInt(int64(bytes[i]<<8|bytes[i+1]), 16))
	}
	return strings.Join(parts, ":")
}

// p7AddressFromLabel is addressFromLabel.
func p7AddressFromLabel(label string) (string, bool) {
	if p7IPv4LabelRe.MatchString(label) {
		f, b := p7ParseAddress(strings.ReplaceAll(label, "-", "."))
		if f == 0 {
			return "", false
		}
		return p7AddressText(f, b), true
	}
	if !p7IPv6LabelRe.MatchString(label) {
		return "", false
	}
	halves := strings.Split(label, "--")
	if len(halves) > 2 {
		return "", false
	}
	for i := range halves {
		halves[i] = strings.ReplaceAll(halves[i], "-", ":")
	}
	f, b := p7ParseAddress(strings.Join(halves, "::"))
	if f == 0 {
		return "", false
	}
	return p7AddressText(f, b), true
}

// p7AddressFromTrustedName is addressFromTrustedName: `<address>.<id>.<zone>`.
func p7AddressFromTrustedName(host string) (string, bool) {
	labels := strings.Split(strings.TrimSuffix(strings.ToLower(host), "."), ".")
	if len(labels) < 4 || !p7DeviceRe.MatchString(labels[1]) {
		return "", false
	}
	return p7AddressFromLabel(labels[0])
}

// ── path-badge.ts ──

func p7BareHost(host string) string {
	return strings.ToLower(strings.TrimSuffix(strings.TrimPrefix(host, "["), "]"))
}

func p7IPv4Parts(host string) []int {
	parts := strings.Split(host, ".")
	if len(parts) != 4 {
		return nil
	}
	out := make([]int, 0, 4)
	for _, p := range parts {
		if !p7DigitsRe.MatchString(p) {
			return nil
		}
		n, _ := strconv.Atoi(p)
		if n > 255 {
			return nil
		}
		out = append(out, n)
	}
	return out
}

// p7IsTailnetHost is isTailnetHostname: *.ts.net, Tailscale's ULA, 100.64/10.
func p7IsTailnetHost(host string) bool {
	h := p7BareHost(host)
	if strings.HasSuffix(h, ".ts.net") || strings.HasPrefix(h, "fd7a:115c:a1e0") {
		return true
	}
	v4 := p7IPv4Parts(h)
	return v4 != nil && v4[0] == 100 && v4[1] >= 64 && v4[1] <= 127
}

// p7IsLanHost is isLanHostname.
func p7IsLanHost(host string) bool {
	h := p7BareHost(host)
	if p7IsTailnetHost(h) {
		return false
	}
	if h == "localhost" || strings.HasSuffix(h, ".local") || strings.HasSuffix(h, ".localhost") {
		return true
	}
	if v4 := p7IPv4Parts(h); v4 != nil {
		switch {
		case v4[0] == 10 || v4[0] == 127:
			return true
		case v4[0] == 192 && v4[1] == 168:
			return true
		case v4[0] == 172 && v4[1] >= 16 && v4[1] <= 31:
			return true
		case v4[0] == 169 && v4[1] == 254:
			return true
		}
		return false
	}
	if strings.Contains(h, ":") {
		if strings.HasPrefix(h, "fc") || strings.HasPrefix(h, "fd") {
			return true
		}
		if len(h) >= 3 && strings.HasPrefix(h, "fe") && strings.ContainsRune("89ab", rune(h[2])) {
			return true
		}
		if h == "::1" {
			return true
		}
	}
	return false
}

// p7HostOf is `new URL(origin).hostname`, "" where it throws.
func p7HostOf(origin string) string {
	u, ok := parseWebURL(origin)
	if !ok {
		return ""
	}
	return u.hostname
}

// p7ClassifyOrigin is classifyOrigin: what the address bar alone says.
func p7ClassifyOrigin(origin, registry string) string {
	host := p7HostOf(origin)
	if host == "" {
		return "OFFLINE"
	}
	if spelled, ok := p7AddressFromTrustedName(host); ok {
		switch {
		case p7IsTailnetHost(spelled):
			return "TAILNET"
		case p7IsLanHost(spelled):
			return "LAN"
		}
		return "RELAY"
	}
	if rh := p7HostOf(registry); rh != "" && p7BareHost(host) == p7BareHost(rh) {
		return "RELAY"
	}
	if p7IsTailnetHost(host) {
		return "TAILNET"
	}
	if p7IsLanHost(host) {
		return "LAN"
	}
	return "RELAY"
}

// p7PathBadgeView is pathBadgeView.
func p7PathBadgeView(in p7PathInput) p7PathView {
	registry := in.registryOrigin
	if registry == "" {
		registry = p7DefaultRegistry
	}
	var state string
	switch {
	case in.link == "failed":
		state = "OFFLINE"
	case in.link == "reconnecting" || in.probing:
		state = "PROBING"
	case in.relayed:
		state = in.plane
		if state == "" {
			state = "RELAY"
		}
	default:
		state = p7ClassifyOrigin(in.origin, registry)
	}
	v := p7PathView{state: state, word: state, pulsing: state == "PROBING", sentence: p7PathSentences[state], latencyMs: in.latencyMs}
	if held, ok := p7HeldSentences[in.held]; state == "RELAY" && ok {
		v.sentence = held
	}
	if in.desktopName != "" {
		v.desktopName = &in.desktopName
	}
	if in.machinesURL != "" {
		v.switchURL = &in.machinesURL
	}
	return v
}

// p7PathPill is PathBadge as HeaderMore's Connection row wears it
// (styles.css · .cr-path, header.css · .cr-more-item .cr-path): 20 high on a
// 2px rule, 6 in, the dot in the path's colour, the word in 9.5px caps.
func p7PathPill(c *ui.Context, k Ink, v p7PathView) ui.Element {
	word := k.Ink
	if v.state == "OFFLINE" {
		word = k.Muted
	}
	return ui.Row(c).Height(20).Padding(0, 6).Gap(5).Background(k.Card).Border(2, k.Rule).AlignItems(ui.Center).Shrink(0).
		Label("Connection: " + v.word).Children(func() {
		p7PathDot(c, k, v)
		ui.Text(c, v.word).Font(Mono).FontSize(9.5).LetterSpacing(.76).TextColor(word).NoWrap()
	})
}

// pathView is this app's badge (path-link.ts · currentPathBadge), in the header, in More and in
// the corner of a page watched live (cast_line_mark.go). A machine away is reached through the
// relay until its session rides a direct line (lineVia); the link's health outranks it.
func (s *Store) pathView() p7PathView {
	in := p7PathInput{origin: s.PathOrigin, relayed: s.PathRelayed, desktopName: s.PathDesktop}
	if in.relayed {
		if in.plane = p7PlaneOf(s.lineVia()); in.plane == "" {
			in.held = heldOfSource(s.src)
		}
	}
	if in.origin == "" {
		in.origin = p7PageOrigin()
	}
	switch api.StreamState(s.Link) {
	case api.Live:
		in.link = "live"
	case api.Reconnecting:
		in.link = "reconnecting"
	case api.Failed:
		in.link = "failed"
	default:
		in.link, in.probing = "live", true
	}
	if in.latencyMs = s.PathLatency; in.latencyMs == nil {
		in.latencyMs = s.lineTrip()
	}
	if s.PathMachines {
		in.machinesURL = "/" // the account's machines are one level out
	}
	return p7PathBadgeView(in)
}

// p7PlaneOf is the badge's plane for a direct line by its name; "" (the relay) for none, and for
// a name that says no path.
func p7PlaneOf(via string) string {
	switch rtcplane.Classify(via) {
	case rtcplane.LAN:
		return "LAN"
	case rtcplane.Tailnet:
		return "TAILNET"
	case rtcplane.STUN:
		return "STUN"
	case rtcplane.TURN:
		return "TURN"
	}
	return ""
}

// lineVia names the direct line the machine's session rides now; "" on the relay.
func (s *Store) lineVia() string { return viaOfSource(s.src) }

// heldOfSource says why the session is still on the relay (p7HeldSentences); "" when nothing is known.
func heldOfSource(src source.Source) string {
	if line, ok := src.(interface{ Held() string }); ok {
		return line.Held()
	}
	return ""
}

func viaOfSource(src source.Source) string {
	if line, ok := src.(interface{ Via() string }); ok {
		return line.Via()
	}
	return ""
}

// lineTrip is the round trip a live view last timed on the line the session rides now, in ms;
// nil before one did.
func (s *Store) lineTrip() *float64 {
	via := s.lineVia()
	if v := s.cast; v != nil {
		if line, ok := v.line.(interface{ RoundTrip() time.Duration }); ok {
			if trip := line.RoundTrip(); trip > 0 {
				s.pathTrip = pathTrip{via, float64(trip.Milliseconds())}
			}
		}
	}
	if s.pathTrip.ms == 0 || s.pathTrip.via != via {
		return nil
	}
	ms := s.pathTrip.ms
	return &ms
}

// pathTrip is a round trip and the line it was timed on.
type pathTrip struct {
	via string
	ms  float64
}

// pathLook is how often a machine away is looked at for the line its session rides.
var pathLook = 2 * time.Second

// followPath draws the window again when the session moves between the relay and a direct line, or
// stays on the relay for another reason:
// nothing else tells the badge.
func followPath(ctx context.Context, src source.Source, update Updater) {
	was, held := viaOfSource(src), heldOfSource(src)
	tick := time.NewTicker(pathLook)
	defer tick.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-tick.C:
			if via, why := viaOfSource(src), heldOfSource(src); via != was || why != held {
				was, held = via, why
				update(func() {})
			}
		}
	}
}

// p7PathPulse is the probing dot's phase clock (cr-path-pulse, 1.2s); tests pin it.
var p7PathPulse = func() float64 { return float64(time.Now().UnixMilli()%1200) / 1200 }

// p7PathDot is .cr-path-dot: 7 across in the path's colour — green direct and
// local, blue direct and elsewhere (TURN ringed amber for the hop), amber the
// relay, grey not reachable; probing pulses to a quarter and back.
func p7PathDot(c *ui.Context, k Ink, v p7PathView) {
	dot := k.Muted
	switch v.state {
	case "LAN":
		dot = ui.RGB(63, 143, 79)
	case "TAILNET", "TURN":
		dot = ui.RGB(58, 110, 165)
	case "RELAY":
		dot = k.Gold
	}
	d := ui.Box(c).Size(7, 7).Radius(k.R(3.5)).Background(dot).Shrink(0)
	if v.state == "TURN" {
		d.Shadow(0, 0, 0, 1, k.shadow(k.Gold))
	}
	if v.pulsing {
		t := p7PathPulse()
		// ease-in-out between 1 and .25 at the half.
		e := (1 - math.Cos(2*math.Pi*t)) / 2
		d.Opacity(float32(1 - .75*e)).Draw(func(p *ui.Painter, _ ui.Rect) { p.After(33 * time.Millisecond) })
	}
}
