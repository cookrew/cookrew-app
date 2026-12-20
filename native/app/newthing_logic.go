package app

import (
	"fmt"
	"regexp"
	"slices"
	"unicode/utf16"
)

// new-thing/'s pure half: the New device sheet's sources (device-sources.tsx),
// the order list's rules (sandbox-panel.ts · pendingSandboxes, removingOf;
// routing/cloud-sandboxes-view.ts · offeredProviders) and shared/cloud.ts ·
// shownSentence. The words are SANDBOX_ORDER_WORDS and ORDER_STATE_WORDS.

// newSource is NewSheet.tsx · NewSource; Icon names a CrIcon.
type newSource struct {
	ID, Name, Meta, Icon, Consequence, Primary, Refusal string
}

type providerOffer struct {
	Account   string `json:"account"`
	DeviceID  string `json:"deviceId"`
	Name      string `json:"name"`
	Official  bool   `json:"official"`
	Online    bool   `json:"online"`
	Sandboxes *struct {
		Capacity   int     `json:"capacity"`
		Free       int     `json:"free"`
		LifetimeMs float64 `json:"lifetimeMs"`
	} `json:"sandboxes"`
}

type sandboxOrder struct {
	ID       string  `json:"id"`
	Name     string  `json:"name"`
	State    string  `json:"state"`
	DeviceID *string `json:"deviceId"`
	Error    *string `json:"error"`
	// The server it was ordered from and what it was asked first: a failed order's Try again sends both again.
	Provider struct {
		DeviceID string `json:"deviceId"`
	} `json:"provider"`
	FirstTask *string `json:"firstTask"`
	// When the server ends it (ms since the epoch), and everything in it with it; 0 when unknown.
	EndsAt float64 `json:"endsAt"`
}

// sandboxLeft is how long a sandbox has before its server ends it, in a few
// words ("23h left", "40m left"); "" when its end is unknown.
func sandboxLeft(endsAt, now float64) string {
	if endsAt <= 0 {
		return ""
	}
	left := endsAt - now
	switch {
	case left <= 0:
		return "ending now"
	case left < 60*60_000:
		return fmt.Sprintf("%dm left", max(1, int(left/60_000)))
	}
	return fmt.Sprintf("%dh left", int(left/(60*60_000)))
}

const firstTaskMax = 2000 // shared/cloud-sandboxes.ts · FIRST_TASK_MAX

func sandboxWords(key string) string { return mkt("SANDBOX_ORDER_WORDS." + key) }

func orderStateWords(state string) string { return mkt("ORDER_STATE_WORDS." + state) }

func sandboxFree(free, capacity int) string { return fmt.Sprintf("%d of %d free", free, capacity) }
func sandboxEnded(name string) string       { return name + " ended." }
func sandboxAlreadyEnded(name string) string {
	return name + " had already ended."
}

var controlChars = regexp.MustCompile(`[\x{0000}-\x{001f}\x{007f}-\x{009f}]`)

// shownSentence: control characters out, trimmed, 200 UTF-16 units at most; "" for none.
func shownSentence(v *string) string {
	if v == nil {
		return ""
	}
	clean := jsTrim(controlChars.ReplaceAllString(*v, " "))
	if u := utf16.Encode([]rune(clean)); len(u) > 200 {
		// slice(0, 200) can split a surrogate pair; JS keeps the lone half, Go a U+FFFD.
		return string(utf16.Decode(u[:200]))
	}
	return clean
}

func strp(s string) *string { return &s }

func offeredProviders(rows []providerOffer) []providerOffer {
	var out []providerOffer
	for _, p := range rows {
		if p.Official && p.Sandboxes != nil {
			out = append(out, p)
		}
	}
	return out
}

// pickOffer is NewDeviceSheet.tsx's offer: one with room, else one online, else the first.
func pickOffer(offers []providerOffer) *providerOffer {
	for i, p := range offers {
		if p.Online && p.Sandboxes != nil && p.Sandboxes.Free > 0 {
			return &offers[i]
		}
	}
	for i, p := range offers {
		if p.Online {
			return &offers[i]
		}
	}
	if len(offers) > 0 {
		return &offers[0]
	}
	return nil
}

type deviceSourceOptions struct {
	Surface  string `json:"surface"`
	Username string `json:"username"` // "" for none
	Watch    bool   `json:"watch"`
}

func deviceSources(o deviceSourceOptions, offer *providerOffer, offersProblem string, loading bool) []newSource {
	console := o.Surface == "console"
	var room *struct {
		Capacity   int     `json:"capacity"`
		Free       int     `json:"free"`
		LifetimeMs float64 `json:"lifetimeMs"`
	}
	provider := "Cookrew Cloud"
	if offer != nil {
		if offer.Online {
			room = offer.Sandboxes
		}
		if s := shownSentence(&offer.Name); s != "" {
			provider = s
		}
	}
	refusal := offersProblem
	switch {
	case refusal != "":
	case loading:
		refusal = "Checking availability…"
	case o.Username == "":
		refusal = "Sign in to order a cloud sandbox."
	case room == nil:
		refusal = sandboxWords("noProviders")
	case room.Free == 0:
		refusal = sandboxWords("full")
	}
	consequence := mkt("CLOUD_CONSEQUENCE.CLOUD_CONSEQUENCE")
	if provider != "Cookrew Cloud" {
		consequence += " Hosted by " + provider + "."
	}
	meta := "Cookrew Cloud · free · 24 h"
	if room != nil {
		meta += " · " + sandboxFree(room.Free, room.Capacity)
	}
	sources := []newSource{{ID: "cloud", Name: "Cloud sandbox", Icon: "remote-desktop", Meta: meta, Consequence: consequence, Primary: "START CLOUD SANDBOX", Refusal: refusal}}
	computer := newSource{ID: "computer", Name: "A computer", Icon: "device"}
	phone := newSource{ID: "phone", Name: "A phone", Icon: "mobile"}
	// One pair code for every device (pair-code.ts): signed out, each tile says to sign in first.
	paired := func(src *newSource, kind, signedOut string) {
		src.Meta, src.Consequence, src.Primary = p5PairMeta, signedOut, "SIGN IN"
		if o.Username != "" {
			src.Consequence, src.Primary = p5PairConsequence[kind], p5PairPrimary
		}
	}
	if console {
		user := o.Username
		computer.Meta, computer.Primary = "Sign in on it, or a pair code from a desktop", "DONE"
		computer.Consequence = "Install Cookrew on it and sign in to @" + shownSentence(&user) + ", or type a pair code from a desktop’s New device."
		phone.Meta, phone.Primary = "Sign in on the phone, or a pair code", "DONE"
		phone.Consequence = "Open console.cookrew.dev/pair on the phone and type a pair code from a desktop’s New device, or sign in there."
	} else {
		paired(&computer, "computer", "Sign in to show a pair code for the other computer.")
		paired(&phone, "phone", "Sign in to show a pair code for the phone.")
	}
	sources = append(sources, computer, phone)
	if !console && o.Watch {
		watch := newSource{ID: "watch", Name: "A watch", Icon: "watch"}
		paired(&watch, "watch", "Sign in to show a pair code for the watch.")
		sources = append(sources, watch)
	}
	return sources
}

// pendingSandboxes: orders not over, not dismissed, and not yet a machine on the page.
func pendingSandboxes(orders []sandboxOrder, dismissed, machineIDs []string) []sandboxOrder {
	var out []sandboxOrder
	for _, o := range orders {
		if o.State == "ended" || slices.Contains(dismissed, o.ID) {
			continue
		}
		if o.DeviceID == nil || !slices.Contains(machineIDs, *o.DeviceID) {
			out = append(out, o)
		}
	}
	return out
}

func removingOf(busy, id string) bool { return busy == "end:"+id }
