package app

import (
	"encoding/json"
	"fmt"
	"math"
	"math/big"
	"regexp"
	"strconv"
	"strings"
	"time"
)

// Model routing (shared/route.ts) and the words the routing panel says about
// it (shared/route-view.ts, shared/quota-view.ts). Equal to the TS on random
// states (route_test.go).

type RouteGateway struct {
	URL    string `json:"url"`
	Source string `json:"source"`
}

type RouteModel struct {
	ID            string   `json:"id"`
	DisplayName   string   `json:"displayName"`
	OwnedBy       string   `json:"ownedBy"`
	Group         bool     `json:"group"`
	Reasoning     bool     `json:"reasoning"`
	Levels        []string `json:"levels"`
	ContextWindow *float64 `json:"contextWindow"`
}

type RouteQuotaWindow struct {
	Name        string   `json:"name"`
	Used        *float64 `json:"used"`
	Limit       *float64 `json:"limit"`
	ResetsAt    *float64 `json:"resetsAt"`
	Display     *string  `json:"display"`
	Remaining   *float64 `json:"remaining,omitempty"`
	Unit        *string  `json:"unit,omitempty"`
	TokensUsed  *float64 `json:"tokensUsed,omitempty"`
	ValueUsed   *float64 `json:"valueUsed,omitempty"`
	EstimateWhy *string  `json:"estimateWhy,omitempty"`
}

type RouteQuota struct {
	Provider     string             `json:"provider"`
	Account      *string            `json:"account"`
	Alias        *string            `json:"alias"`
	Plan         *string            `json:"plan"`
	Kind         string             `json:"kind"`
	Windows      []RouteQuotaWindow `json:"windows"`
	Balance      *string            `json:"balance,omitempty"`
	Until        *float64           `json:"until,omitempty"`
	ResetCredits *struct {
		Count          int      `json:"count"`
		FirstExpiresAt *float64 `json:"firstExpiresAt"`
	} `json:"resetCredits,omitempty"`
	ReadAt *float64 `json:"readAt,omitempty"`
	Error  *string  `json:"error"`
}

type RouteRule struct {
	ID   string   `json:"id"`
	Held bool     `json:"held,omitempty"`
	When []string `json:"when,omitempty"`
}

type RouteDecision struct {
	TerminalID string     `json:"terminalId"`
	Seq        int        `json:"seq"`
	Asked      *string    `json:"asked"`
	Group      *string    `json:"group"`
	Model      *string    `json:"model"`
	Tries      any        `json:"tries"`
	Status     *string    `json:"status"`
	At         float64    `json:"at"`
	TtftMs     *float64   `json:"ttftMs"`
	Rule       *RouteRule `json:"rule"`
}

type HarnessRow struct {
	ID          string  `json:"id"`
	Name        string  `json:"name"`
	Installed   bool    `json:"installed"`
	SignedIn    *bool   `json:"signedIn"`
	InDock      bool    `json:"inDock"`
	InstallLine string  `json:"installLine"`
	LoginLine   *string `json:"loginLine"`
	Routable    *bool   `json:"routable"`
}

type RouteWithheld struct {
	McpServers, AddGroupLine, AddAutoGroupLine, DefaultModel, EndpointInventory, ProviderData bool
}

type RouteState struct {
	SchemaVersion *int          `json:"schemaVersion,omitempty"`
	Status        string        `json:"status"` // absent offline online
	Gateway       *RouteGateway `json:"gateway"`
	GatewaySource string        `json:"gatewaySource,omitempty"`
	RemoteRisks   *struct {
		Plain    string `json:"plain"`
		Loopback string `json:"loopback"`
	} `json:"remoteRisks,omitempty"`
	Withheld        RouteWithheld `json:"withheld"`
	Why             *string       `json:"why"`
	SwitchedOff     bool          `json:"switchedOff,omitempty"`
	LoopbackRemotes []struct {
		ID      string `json:"id"`
		Port    int    `json:"port"`
		Managed bool   `json:"managed"`
	} `json:"loopbackRemotes,omitempty"`
	PlainRemotes []struct {
		ID   string `json:"id"`
		Host string `json:"host"`
	} `json:"plainRemotes,omitempty"`
	DefaultModel *string         `json:"defaultModel"`
	Providers    int             `json:"providers"`
	Models       []RouteModel    `json:"models"`
	Quotas       []RouteQuota    `json:"quotas"`
	Live         []RouteDecision `json:"live"`
	Harnesses    []HarnessRow    `json:"harnesses"`
	AutoGroup    bool            `json:"autoGroup"`
	SharedMcp    bool            `json:"sharedMcp"`
	McpServers   *[]string       `json:"mcpServers,omitempty"`
	Setup        struct {
		InstallLine         string  `json:"installLine"`
		ServeLine           string  `json:"serveLine"`
		AddSubscriptionLine string  `json:"addSubscriptionLine"`
		AddLocalLine        string  `json:"addLocalLine"`
		AddGroupLine        *string `json:"addGroupLine"`
		AddAutoGroupLine    *string `json:"addAutoGroupLine,omitempty"`
		InstallAsksAdmin    bool    `json:"installAsksAdmin,omitempty"`
	} `json:"setup"`
}

// UnmarshalJSON of the withheld flags: `true` or absent each.
func (w *RouteWithheld) UnmarshalJSON(b []byte) error {
	var m map[string]bool
	if err := json.Unmarshal(b, &m); err != nil {
		return err
	}
	*w = RouteWithheld{m["mcpServers"], m["addGroupLine"], m["addAutoGroupLine"], m["defaultModel"], m["endpointInventory"], m["providerData"]}
	return nil
}

const routeHidden = "hidden on this device"
const routeSchema = 2

var notRoutable = map[string]string{"devin": "Devin runs on its own Cognition account: no gateway or own key reaches it"}

func plu(n int, word string) string {
	if n == 1 {
		return fmt.Sprintf("%d %s", n, word)
	}
	return fmt.Sprintf("%d %ss", n, word)
}

type routeStatusLine struct {
	Status, Text, Source string
	Label, Line          string // the action, when there is one
}

var httpRe = regexp.MustCompile(`^https?://`)

func statusLineOf(s *RouteState) routeStatusLine {
	switch s.Status {
	case "absent":
		if s.Why != nil && *s.Why != "" {
			return routeStatusLine{Status: "absent", Text: "not routing — " + *s.Why}
		}
		text := "not installed · cards run direct on their own logins"
		if s.Setup.InstallAsksAdmin {
			text += " · May need admin rights: it can ask for this computer’s password."
		}
		return routeStatusLine{Status: "absent", Text: text, Label: "INSTALL", Line: s.Setup.InstallLine}
	case "offline":
		return routeStatusLine{Status: "offline", Text: "offline — /api/hello refused · cards run direct meanwhile", Label: "START", Line: s.Setup.ServeLine}
	}
	where := "gateway"
	if s.Gateway != nil {
		where = httpRe.ReplaceAllString(s.Gateway.URL, "")
	}
	groups := 0
	for _, m := range s.Models {
		if m.Group {
			groups++
		}
	}
	groupText := plu(groups, "group")
	if s.Withheld.EndpointInventory || s.Withheld.ProviderData {
		groupText = "groups " + routeHidden
	}
	def := "direct"
	if s.Withheld.DefaultModel {
		def = routeHidden
	} else if s.DefaultModel != nil {
		def = *s.DefaultModel
	}
	source := s.GatewaySource
	if s.Gateway != nil {
		source = s.Gateway.Source
	}
	src := "found on this machine"
	if source == "plugin" {
		src = "wired by Magpie plugin · ~/.cookrew/magpie.json"
	}
	return routeStatusLine{Status: "online", Text: fmt.Sprintf("%s · %s · %s · default %s", where, plu(s.Providers, "provider"), groupText, def), Source: src}
}

type harnessTick struct {
	Label string
	OK    bool
	Line  string
	Dock  bool
	Why   string
}

func harnessTicks(r HarnessRow) []harnessTick {
	installed := harnessTick{Label: "installed", OK: r.Installed}
	if !r.Installed {
		installed.Line = r.InstallLine
	}
	signed := harnessTick{Label: "no sign-in", OK: true}
	if r.SignedIn != nil {
		signed = harnessTick{Label: "signed in", OK: *r.SignedIn}
		if !*r.SignedIn && r.LoginLine != nil {
			signed.Line = *r.LoginLine
		}
	}
	dock := harnessTick{Label: "in dock", OK: r.InDock, Dock: !r.InDock}
	why, blocked := notRoutable[r.ID]
	ok := !blocked
	if r.Routable != nil {
		ok = *r.Routable
	}
	return []harnessTick{installed, signed, dock, {Label: "routes", OK: ok, Why: why}}
}

func routeChoices(models []RouteModel) []string {
	out := []string{"direct"}
	for _, g := range []bool{true, false} {
		for _, m := range models {
			if m.Group == g {
				out = append(out, m.ID)
			}
		}
	}
	return out
}

func maskAccount(a *string) string {
	if a == nil || *a == "" {
		return ""
	}
	at := strings.Index(*a, "@")
	if at <= 0 {
		return *a
	}
	return (*a)[:at] + "@…"
}

func routeHeadOf(d RouteDecision) string {
	switch {
	case d.Rule != nil:
		return "auto → " + d.Rule.ID
	case d.Group != nil:
		return *d.Group
	case d.Asked != nil:
		return *d.Asked
	}
	return "direct"
}

func ruleTitleOf(d RouteDecision) string {
	if d.Rule == nil {
		return ""
	}
	parts := append([]string{"rule " + d.Rule.ID}, d.Rule.When...)
	if d.Rule.Held {
		parts = append(parts, "decided when the turn began")
	}
	return strings.Join(parts, " · ")
}

func decisionFacts(d RouteDecision) string {
	var parts []string
	count, failed := 0, 0
	switch t := d.Tries.(type) {
	case []any:
		count = len(t)
		for _, x := range t {
			if m, ok := x.(map[string]any); ok && truthy(m["fail"]) {
				failed++
			}
		}
	case float64:
		count = int(t)
	}
	if count > 1 {
		p := fmt.Sprintf("%d tries", count)
		if failed > 0 {
			p += fmt.Sprintf(" · %d failed", failed)
		}
		parts = append(parts, p)
	}
	if d.Status != nil && *d.Status != "" {
		parts = append(parts, *d.Status)
	}
	if d.TtftMs != nil {
		parts = append(parts, "first token "+toFixed(*d.TtftMs/1000, 1)+" s")
	}
	if len(parts) == 0 {
		if d.Group != nil && *d.Group != "" {
			return "first pick"
		}
		return "direct pick"
	}
	return strings.Join(parts, " · ")
}

func truthy(v any) bool {
	switch x := v.(type) {
	case nil:
		return false
	case bool:
		return x
	case float64:
		return x != 0 && !math.IsNaN(x)
	case string:
		return x != ""
	}
	return true
}

func mcpLibraryLine(servers *[]string) string {
	switch {
	case servers == nil:
		return "Magpie's library could not be read"
	case len(*servers) == 0:
		return "hub shares nothing yet · add servers in Magpie › Library"
	}
	return "hub shares " + strings.Join(*servers, ", ")
}

// ── numbers, as JS writes them ───────────────────────────────────────────

// toFixed is Number.prototype.toFixed: the magnitude's exact value, a tie
// rounded up, and the sign of x kept ("-0.0").
func toFixed(x float64, digits int) string {
	if math.IsNaN(x) || math.IsInf(x, 0) || math.Abs(x) >= 1e21 {
		return strconv.FormatFloat(x, 'g', -1, 64)
	}
	exact := new(big.Float).SetPrec(2000).SetFloat64(math.Abs(x))
	scale := new(big.Float).SetPrec(2000).SetFloat64(math.Pow10(digits))
	exact.Mul(exact, scale).Add(exact, new(big.Float).SetPrec(2000).SetFloat64(0.5))
	n, _ := exact.Int(nil) // non-negative: truncation is the floor
	s := n.String()
	if digits > 0 {
		for len(s) <= digits {
			s = "0" + s
		}
		s = s[:len(s)-digits] + "." + s[len(s)-digits:]
	}
	if x < 0 {
		s = "-" + s
	}
	return s
}

// jsRound is Math.round: half up.
func jsRound(x float64) float64 { return math.Floor(x + 0.5) }

func compactCount(n float64) string {
	for _, st := range []struct {
		size float64
		s    string
	}{{1e9, "B"}, {1e6, "M"}, {1e3, "k"}} {
		if math.Abs(n) >= st.size {
			v := n / st.size
			if v < 10 {
				return strings.TrimSuffix(toFixed(v, 1), ".0") + st.s
			}
			return jsNum(jsRound(v)) + st.s
		}
	}
	return jsNum(jsRound(n))
}

const (
	minMs  = 60_000.0
	hourMs = 60 * minMs
	dayMs  = 24 * hourMs
)

func inDuration(ms float64) string {
	if ms < minMs {
		return "<1m"
	}
	d, h, m := math.Floor(ms/dayMs), math.Floor(math.Mod(ms, dayMs)/hourMs), math.Floor(math.Mod(ms, hourMs)/minMs)
	type part struct {
		n float64
		u string
	}
	parts := []part{{m, "m"}}
	if d > 0 {
		parts = []part{{d, "d"}, {h, "h"}}
	} else if h > 0 {
		parts = []part{{h, "h"}, {m, "m"}}
	}
	var out []string
	for i, p := range parts {
		if i == 0 || p.n > 0 {
			out = append(out, jsNum(p.n)+p.u)
		}
	}
	return strings.Join(out, " ")
}

func percentUsed(w RouteQuotaWindow) *float64 {
	if w.Used == nil {
		return nil
	}
	if w.Limit != nil && *w.Limit > 0 {
		p := *w.Used / *w.Limit * 100
		return &p
	}
	if w.Remaining != nil && math.Abs(*w.Used+*w.Remaining-100) <= 1.5 {
		p := *w.Used
		return &p
	}
	return nil
}

type windowView struct {
	Name, Left, Resets, Tokens, Value, Note string
	LeftFill                                *float64
	Hot                                     bool
}

var estimateNotes = map[string]string{"low": "too little use yet to estimate tokens", "new": "window just started · no estimate yet", "stale": "usage too old to estimate tokens"}

// commas is toLocaleString('en-US') of an integer.
func commas(n float64) string {
	s := jsNum(math.Abs(n))
	for i := len(s) - 3; i > 0; i -= 3 {
		s = s[:i] + "," + s[i:]
	}
	if n < 0 {
		s = "-" + s
	}
	return s
}

func windowViewOf(w RouteQuotaWindow, now float64) windowView {
	pct := percentUsed(w)
	v := windowView{Name: w.Name}
	if pct != nil {
		f := math.Max(0, math.Min(1, 1-*pct/100))
		v.LeftFill = &f
		v.Hot = *pct >= 90
	}
	switch {
	case w.Unit != nil && *w.Unit != "" && w.Remaining != nil:
		v.Left = compactCount(*w.Remaining) + " " + *w.Unit + " left"
	case pct != nil:
		x := 100 - *pct
		if w.Limit == nil && w.Remaining != nil {
			x = *w.Remaining
		}
		v.Left = jsNum(jsRound(x)) + "% left"
	case w.Display != nil && *w.Display != "":
		v.Left = *w.Display
	case w.Used == nil:
		v.Left = "—"
	default:
		v.Left = jsNum(*w.Used)
	}
	if w.ResetsAt != nil {
		if *w.ResetsAt <= now {
			v.Resets = "resetting"
		} else {
			v.Resets = "resets in " + inDuration(*w.ResetsAt-now)
		}
	}
	if w.TokensUsed != nil && pct != nil && *pct > 0 && (w.EstimateWhy == nil || *w.EstimateWhy == "") {
		left := 0.0
		if *pct < 100 {
			left = *w.TokensUsed / (*pct / 100) * (1 - *pct/100)
		}
		v.Tokens = "≈" + compactCount(left) + " tokens left · " + compactCount(*w.TokensUsed) + " used"
	}
	if w.ValueUsed != nil {
		v.Value = "$" + commas(jsRound(*w.ValueUsed)) + " at API prices"
	}
	if w.EstimateWhy != nil && *w.EstimateWhy != "" {
		v.Note = estimateNotes[*w.EstimateWhy]
		if v.Note == "" {
			v.Note = "no token estimate (" + *w.EstimateWhy + ")"
		}
	}
	return v
}

func quotaFacts(q RouteQuota, now float64) []string {
	var facts []string
	if c := q.ResetCredits; c != nil {
		head := plu(c.Count, "reset") + " in hand"
		if c.FirstExpiresAt != nil && *c.FirstExpiresAt > now {
			head += " · first expires in " + inDuration(*c.FirstExpiresAt-now)
		}
		facts = append(facts, head)
	}
	if q.Until != nil {
		facts = append(facts, "plan until "+time.UnixMilli(int64(*q.Until)).UTC().Format("2006-01-02"))
	}
	if q.ReadAt != nil {
		if now-*q.ReadAt < minMs {
			facts = append(facts, "read just now")
		} else {
			facts = append(facts, "read "+inDuration(now-*q.ReadAt)+" ago")
		}
	}
	return facts
}
