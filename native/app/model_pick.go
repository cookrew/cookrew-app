package app

import (
	"regexp"
	"slices"
	"strconv"
	"strings"
)

// The one model list (shared/model-pick.ts) and the RTE dial's lines
// (shared/route-view.ts · routeDialLines, routeDialInput, shortRoute). Pure.
// Both TS files still run in the daemon; no test compares the two.

const directPrefix = "direct:"

type ModelRow struct{ Value, Label, Section string }

var modelSectionLabel = map[string]string{"claude": "CLAUDE", "group": "GROUPS", "other": "OTHER PROVIDERS", "direct": "DIRECT"}

var routeIDRe = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._:@+-]*/[A-Za-z0-9._:/@+-]+$`)

func directValue(alias string) string { return directPrefix + alias }

// modelRows is the list from main's route choices and claude's aliases.
func modelRows(choices []string, aliases []string) []ModelRow {
	var ids []string
	for _, id := range choices {
		if id != "direct" && routeIDRe.MatchString(id) {
			ids = append(ids, id)
		}
	}
	rows := []ModelRow{}
	add := func(section string, keep func(string) bool) {
		for _, id := range ids {
			if keep(id) {
				rows = append(rows, ModelRow{id, id, section})
			}
		}
	}
	add("claude", func(id string) bool { return strings.HasPrefix(id, "claude/") })
	add("group", func(id string) bool { return strings.HasPrefix(id, "group/") })
	add("other", func(id string) bool { return !strings.HasPrefix(id, "claude/") && !strings.HasPrefix(id, "group/") })
	for _, a := range aliases {
		rows = append(rows, ModelRow{directValue(a), "direct · " + a, "direct"})
	}
	return rows
}

// ModelPick is what a pick means: a route, direct with an alias, or a bare alias.
type ModelPick struct{ Route, Alias string }

func parseModelPick(value string, aliases []string) *ModelPick {
	if strings.HasPrefix(value, directPrefix) {
		alias := value[len(directPrefix):]
		if slices.Contains(aliases, alias) {
			return &ModelPick{Route: "direct", Alias: alias}
		}
		return nil
	}
	if strings.Contains(value, "/") {
		if routeIDRe.MatchString(value) {
			return &ModelPick{Route: value}
		}
		return nil
	}
	if slices.Contains(aliases, value) {
		return &ModelPick{Alias: value}
	}
	return nil
}

// currentModelValue is the row the card stands on.
func currentModelValue(route *string, t *AgentTuning) *string {
	if route != nil && *route != "" && *route != "direct" {
		return route
	}
	if route == nil || *route != "direct" {
		return nil
	}
	if t != nil && t.Model != nil && *t.Model != "" {
		if a := modelAliasOf(*t.Model); a != "" {
			return ptr(directValue(a))
		}
	}
	return nil
}

// modelChipText is a short chip word.
func modelChipText(value string) string {
	if strings.HasPrefix(value, directPrefix) {
		return "direct · " + value[max(len(directPrefix), strings.LastIndex(value, ":")+1):]
	}
	if p := parseModelPick(value, modelAliases); p != nil && p.Route != "" {
		if tail := value[strings.LastIndex(value, "/")+1:]; tail != "" {
			return tail
		}
	}
	return value
}

func sameModel(asked string, current *string) bool {
	if current == nil {
		return false
	}
	if asked == *current {
		return true
	}
	return slices.Contains(modelAliases, asked) && modelAliasOf(strings.Replace(*current, directPrefix, "", 1)) == asked
}

type ModelAsk struct{ Asked, Outcome string }

// modelAskState is the newest model ask as the chip shows it.
func modelAskState(asks []TuneAsk, current *string, t *AgentTuning) *ModelAsk {
	for i := len(asks) - 1; i >= 0; i-- {
		ask := asks[i]
		if ask.Knob != "model" {
			continue
		}
		replied := t != nil && t.At != nil && *t.At > ask.At
		if !replied {
			return &ModelAsk{ask.Value, "pending"}
		}
		if sameModel(ask.Value, current) {
			return nil
		}
		return &ModelAsk{ask.Value, "refused"}
	}
	return nil
}

var (
	datedRe  = regexp.MustCompile(`-\d{8}$`)
	claudeRe = regexp.MustCompile(`^claude/claude-([a-z]+)-(\d+(?:-\d+)*)$`)
)

func newerVersion(a, b []float64) bool {
	for i := 0; i < max(len(a), len(b)); i++ {
		x, y := -1.0, -1.0
		if i < len(a) {
			x = a[i]
		}
		if i < len(b) {
			y = b[i]
		}
		if x != y {
			return x > y
		}
	}
	return false
}

// visibleModelRows folds or searches the list.
func visibleModelRows(rows []ModelRow, query string, all bool, keep []string) ([]ModelRow, int) {
	if words := strings.Fields(strings.ToLower(query)); len(words) > 0 {
		out := []ModelRow{}
		for _, r := range rows {
			hay := strings.ToLower(r.Value + " " + r.Label)
			ok := true
			for _, w := range words {
				ok = ok && strings.Contains(hay, w)
			}
			if ok {
				out = append(out, r)
			}
		}
		return out, 0
	}
	if all {
		return slices.Clone(rows), 0
	}
	type held struct {
		value   string
		version []float64
	}
	newest := map[string]held{}
	firstOf := map[string]string{}
	for _, r := range rows {
		if datedRe.MatchString(r.Value) {
			continue
		}
		switch r.Section {
		case "claude":
			m := claudeRe.FindStringSubmatch(r.Value)
			if m == nil {
				continue
			}
			var v []float64
			for _, p := range strings.Split(m[2], "-") {
				n, _ := strconv.ParseFloat(p, 64)
				v = append(v, n)
			}
			if h, ok := newest[m[1]]; !ok || newerVersion(v, h.version) {
				newest[m[1]] = held{r.Value, v}
			}
		case "other":
			provider := r.Value[:strings.Index(r.Value, "/")]
			if _, ok := firstOf[provider]; !ok {
				firstOf[provider] = r.Value
			}
		}
	}
	shown := map[string]bool{}
	for _, h := range newest {
		shown[h.value] = true
	}
	for _, v := range firstOf {
		shown[v] = true
	}
	direct := 0
	for _, r := range rows {
		if r.Section == "direct" && direct < 8 {
			shown[r.Value] = true
			direct++
		}
	}
	for _, v := range keep {
		if v != "" {
			shown[v] = true
		}
	}
	kept := []ModelRow{}
	for _, r := range rows {
		if r.Section == "group" || shown[r.Value] {
			kept = append(kept, r)
		}
	}
	return kept, len(rows) - len(kept)
}

// CardRouteState is one card's route (shared/route.ts; terminal:route).
type CardRouteState struct {
	Route     string          `json:"route"`
	Effective *string         `json:"effective"`
	AppliesOn string          `json:"appliesOn"`
	Live      *RouteDecision  `json:"live"`
	Turn      *RouteTurnFacts `json:"turn"`
	Offline   bool            `json:"offline"`
	Note      *string         `json:"note"`
	Gateway   string          `json:"gateway"`
	Routable  *bool           `json:"routable"`
}

type RouteTurnFacts struct {
	Model        *string  `json:"model"`
	InputTokens  *float64 `json:"inputTokens"`
	OutputTokens *float64 `json:"outputTokens"`
	Cost         *float64 `json:"cost"`
	Priced       bool     `json:"priced"`
	At           *float64 `json:"at"`
}

// RouteDialLines is the three lines under the RTE chip.
type RouteDialLines struct {
	Value      string
	Turn, Note *string
	Flag       string
}

const gatewayDownNow = "gateway offline — requests will fail until restart"
const autoGroup = "group/auto"

func joinNotes(notes ...*string) *string {
	var kept []string
	for _, n := range notes {
		if n != nil && *n != "" {
			kept = append(kept, *n)
		}
	}
	if len(kept) == 0 {
		return nil
	}
	return ptr(strings.Join(kept, " · "))
}

func routeDialLines(card *CardRouteState) RouteDialLines {
	if card == nil {
		return RouteDialLines{Value: "—"}
	}
	if card.Offline {
		return RouteDialLines{Value: "direct", Note: joinNotes(ptr("gateway offline · direct"), card.Note), Flag: "offline"}
	}
	if card.Gateway == "offline" && card.Effective != nil && *card.Effective != "direct" {
		return RouteDialLines{Value: dialValue(card.Route), Turn: routeTurnLine(card), Note: joinNotes(ptr(gatewayDownNow), card.Note), Flag: "offline"}
	}
	var restart *string
	flag := ""
	if card.AppliesOn == "restart" {
		restart, flag = ptr("applies on restart"), "restart"
	}
	return RouteDialLines{Value: dialValue(card.Route), Turn: routeTurnLine(card), Note: joinNotes(restart, card.Note), Flag: flag}
}

func dialValue(route string) string {
	if route == autoGroup {
		return "auto"
	}
	return route
}

// routePath is route-view.ts · routePath.
func routePath(d RouteDecision) string {
	model := "—"
	if d.Model != nil {
		model = *d.Model
	}
	if d.Rule != nil {
		return "auto → " + d.Rule.ID + " → " + model
	}
	if d.Group != nil && *d.Group != "" {
		return *d.Group + " → " + model
	}
	if d.Model != nil {
		return *d.Model
	}
	if d.Asked != nil {
		return *d.Asked
	}
	return "direct"
}

func routeTurnLine(card *CardRouteState) *string {
	via := card.Live != nil && (card.Live.Rule != nil || card.Route == autoGroup)
	if card.Turn != nil && card.Turn.Model != nil && *card.Turn.Model != "" {
		path := *card.Turn.Model
		if via {
			d := *card.Live
			d.Model = card.Turn.Model
			path = routePath(d)
		}
		return ptr("this turn → " + path + routeTokens(card.Turn.InputTokens, card.Turn.OutputTokens) + routeCost(*card.Turn))
	}
	if card.Live == nil || card.Live.Model == nil || *card.Live.Model == "" {
		return nil
	}
	if via {
		return ptr("this turn → " + routePath(*card.Live))
	}
	return ptr("this turn → " + *card.Live.Model)
}

func routeTokens(in, out *float64) string {
	if in == nil && out == nil {
		return ""
	}
	k := func(n float64) string {
		if n >= 1000 {
			return toFixed(n/1000, 1) + "k"
		}
		return jsNum(n)
	}
	var parts []string
	if in != nil {
		parts = append(parts, k(*in)+" in")
	}
	if out != nil {
		parts = append(parts, k(*out)+" out")
	}
	return " · " + strings.Join(parts, " · ")
}

func routeCost(t RouteTurnFacts) string {
	if !t.Priced {
		return " · local"
	}
	if t.Cost == nil {
		return ""
	}
	if *t.Cost < 0.01 {
		return " · $" + toFixed(*t.Cost, 4)
	}
	return " · $" + toFixed(*t.Cost, 3)
}

// shortRoute shortens an id for a 46px chip.
func shortRoute(id string) string {
	if id == "direct" {
		return "direct"
	}
	if tail := id[strings.LastIndex(id, "/")+1:]; tail != "" {
		return tail
	}
	return id
}

const noRoutable = "no routable models"

// RouteDialInput is what the RTE dial is given.
type RouteDialInput struct {
	Choices     []string
	NotRoutable *string
}

func routeDialInput(allowed bool, choices []string, haveChoices bool, st *CardRouteState) *RouteDialInput {
	if !allowed {
		return nil
	}
	why := func() *string {
		if st != nil && st.Note != nil {
			return st.Note
		}
		return ptr(noRoutable)
	}
	if st != nil && st.Routable != nil && !*st.Routable {
		return &RouteDialInput{Choices: []string{}, NotRoutable: why()}
	}
	if !haveChoices && st == nil {
		return nil
	}
	if !haveChoices {
		return &RouteDialInput{Choices: []string{}, NotRoutable: why()}
	}
	return &RouteDialInput{Choices: slices.Clone(choices)}
}

func routeDialAllowed(remote, served bool) bool { return !remote && !served }
