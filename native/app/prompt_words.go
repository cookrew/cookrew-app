package app

import (
	"regexp"
	"slices"
	"strings"

	"github.com/cookrew/cookrew-app/native/core/source"
)

// The global prompt's small rules (prompt/send-plan.ts, prompt-words.ts,
// extras-pref.ts, SentToast.tsx, face-tip.ts, launch-pref.ts,
// NewAgentTune.tsx, shared/launch-tune.ts, shared/new-agent-pick.ts).
// Checked against the TS (prompt_oracle_test.go).

// sendPlanKind is what Enter (or Send) does with the box's words.
type sendPlan struct {
	Kind  string `json:"kind"` // none mention agent new
	ID    string `json:"id,omitempty"`
	Words string `json:"words,omitempty"`
}

// promptMention is "@Name the rest", read off the words.
type promptMention struct{ ID, Text string }

func planSend(text, to, fullAgentID string, mention *promptMention) sendPlan {
	none := sendPlan{Kind: "none"}
	if mention != nil && mention.ID != to {
		if mention.Text != "" {
			return sendPlan{"mention", mention.ID, mention.Text}
		}
		return none
	}
	if to != "" {
		words := text
		if mention != nil {
			words = mention.Text
		}
		if jsTrim(words) != "" {
			return sendPlan{"agent", to, words}
		}
		if to == fullAgentID {
			return sendPlan{Kind: "agent", ID: to}
		}
		return none
	}
	if p := jsTrim(text); p != "" {
		return sendPlan{Kind: "new", Words: p}
	}
	return none
}

// placeholderAgent is the receiver as the placeholder names it.
type placeholderAgent struct {
	Name    string
	Status  string
	Failure *struct {
		Blocked bool
		Why     string
	}
}

const forNew = "Describe a task for a new agent…"

// forNewNarrow is forNew where a phone's box has room for some 20 letters of mono.
const forNewNarrow = "Task for a new agent, or @ someone"

// promptPlaceholder names the receiver per view, so an empty box says where Enter goes.
func promptPlaceholder(agent *placeholderAgent, stop, workspace, item string, asks, answers bool) string {
	if agent != nil && agent.Failure != nil {
		if agent.Failure.Blocked {
			return agent.Name + " could not start · " + agent.Failure.Why
		}
		return agent.Name + " stopped · send to start it again"
	}
	if agent != nil && agent.Status == "offline" {
		return agent.Name + " is asleep · wakes on send"
	}
	if agent != nil && answers {
		return "Or type your own answer…"
	}
	if agent != nil {
		if asks {
			return "Answer " + agent.Name + "…"
		}
		return "Reply to " + agent.Name + "…"
	}
	if stop == "item" && item != "" {
		return "New agent with #" + item + "…"
	}
	if (stop == "devices" || stop == "workspaces") && jsTrim(workspace) != "" {
		return "New agent in " + jsTrim(workspace) + "…"
	}
	if stop == "artifacts" {
		return "New agent… · # adds a note or browser"
	}
	return forNew
}

// toolsOpen: a tap on the ^ while the agent waits stands; else the saved pick, or the agent waiting.
func toolsOpen(pick *bool, saved, waitingOnYou bool) bool {
	if pick != nil {
		return *pick
	}
	return saved || waitingOnYou
}

var jsSpaces = regexp.MustCompile(`[` + jsSpace + `]+`)

// sentLine is the words as the toast reads them: one line; "" for none.
func sentLine(words string) string { return jsTrim(jsSpaces.ReplaceAllString(words, " ")) }

const (
	tipGap    = 12.0
	tipMargin = 8.0
)

// tipPlace is where the folded face's tip stands: above it, its right edge on the face's.
func tipPlace(fl, ft, fw, fh, tw, th, vw, vh float64) (left, top float64, side string) {
	right := fl + fw
	left = max(tipMargin, min(right-tw, vw-tipMargin-tw))
	if above := ft - tipGap - th; above >= tipMargin {
		return left, above, "above"
	}
	return left, ft + fh + tipGap, "below"
}

// LaunchTune is a new agent's model and effort; "" leaves the knob to the harness.
type LaunchTune struct {
	Model  string `json:"model,omitempty"`
	Effort string `json:"effort,omitempty"`
}

func (t LaunchTune) knob(k string) string {
	if k == "model" {
		return t.Model
	}
	return t.Effort
}

// withLaunchKnob is the pick with one knob set, or cleared back to the default ("").
func withLaunchKnob(t LaunchTune, knob, value string) LaunchTune {
	if knob == "model" {
		t.Model = value
	} else {
		t.Effort = value
	}
	return t
}

func launchTuneLabel(t LaunchTune) string {
	var parts []string
	for _, k := range []string{"model", "effort"} {
		if v := t.knob(k); v != "" {
			parts = append(parts, v)
		}
	}
	return strings.Join(parts, " · ")
}

var claudeOffer = source.LaunchOffer{Harness: "claude", Model: modelAliases, Effort: effortLevels}

var leadingClaude = regexp.MustCompile(`^[` + jsSpace + `]*claude([` + jsSpace + `]|$)`)

// launchOfferOf is a preset's offer: what preset:list said, or claude's read off its command.
func launchOfferOf(p source.Preset) *source.LaunchOffer {
	if p.HasLaunch {
		return p.Launch
	}
	if leadingClaude.MatchString(p.Command) {
		o := claudeOffer
		return &o
	}
	return nil
}

func effortOffer(o *source.LaunchOffer, model string) []string {
	if model != "" && o.EffortFor != nil {
		if own, ok := o.EffortFor[model]; ok && own != nil {
			return own
		}
	}
	return o.Effort
}

var plainWord = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._:/@+-]*$`)

func cleanLaunchTune(o *source.LaunchOffer, t LaunchTune) LaunchTune {
	if o == nil {
		return LaunchTune{}
	}
	ok := func(v string, allowed []string) bool {
		return v != "" && plainWord.MatchString(v) && slices.Contains(allowed, v)
	}
	var out LaunchTune
	if ok(t.Model, o.Model) {
		out.Model = t.Model
	}
	if ok(t.Effort, effortOffer(o, out.Model)) {
		out.Effort = t.Effort
	}
	return out
}

// gatewayCatalog is the live gateway's list, for the one model list (new-agent-pick.ts).
type gatewayCatalog struct {
	IDs          []string
	Models       []RouteModel
	DefaultModel string
}

func routableHarness(h string) bool {
	switch h {
	case "claude", "codex", "opencode", "pi", "agy", "dsh", "alma":
		return true
	}
	return false
}

func mergesGateway(o *source.LaunchOffer, g *gatewayCatalog) bool {
	return o != nil && routableHarness(o.Harness) && g != nil && len(g.IDs) > 0
}

func nativeModels(o *source.LaunchOffer, ids []string) []string {
	via := func(m string) bool {
		for _, id := range ids {
			if id == "direct" {
				continue
			}
			if id == m {
				return true
			}
			if c := strings.IndexByte(m, ':'); c > 0 && id == m[c+1:] {
				return true
			}
		}
		return false
	}
	out := []string{}
	for _, m := range o.Model {
		if !via(m) {
			out = append(out, m)
		}
	}
	return out
}

func newAgentRows(o *source.LaunchOffer, g *gatewayCatalog) []ModelRow {
	return modelRows(g.IDs, nativeModels(o, g.IDs))
}

var routeOverrides = map[string][]string{"claude": {"model"}, "codex": {"model"}, "opencode": {"model"}, "pi": {"model", "effort"},
	"agy": {"model", "effort"}, "devin": {"model"}, "dsh": {"model"}, "alma": {"model", "effort"}}

func routeEffortLevels(o *source.LaunchOffer, catalog []string) []string {
	if slices.Contains(routeOverrides[o.Harness], "effort") {
		return []string{}
	}
	own := []string{}
	for _, l := range catalog {
		if slices.Contains(o.Effort, l) {
			own = append(own, l)
		}
	}
	if len(own) > 0 {
		return own
	}
	return o.Effort
}

func newAgentEffortLevels(o *source.LaunchOffer, value string, g *gatewayCatalog) []string {
	asked := value
	if asked == "" {
		asked = g.DefaultModel
	}
	var pick *ModelPick
	if asked != "" {
		pick = parseModelPick(asked, o.Model)
	}
	if pick == nil {
		return o.Effort
	}
	if pick.Route != "" && pick.Route != "direct" {
		var levels []string
		for _, m := range g.Models {
			if m.ID == pick.Route {
				levels = m.Levels
				break
			}
		}
		return routeEffortLevels(o, levels)
	}
	return effortOffer(o, pick.Alias)
}

func keptEffort(effort string, levels []string) string {
	if effort != "" && slices.Contains(levels, effort) {
		return effort
	}
	return ""
}

// offeredPick is the one list's pick for a new agent (newAgentPick).
func offeredPick(t LaunchTune, o *source.LaunchOffer, g *gatewayCatalog) LaunchTune {
	if !mergesGateway(o, g) {
		return cleanLaunchTune(o, t)
	}
	var read *ModelPick
	if t.Model != "" {
		read = parseModelPick(t.Model, o.Model)
	}
	ownSlashed := read != nil && read.Route != "" && read.Route != "direct" && !slices.Contains(g.IDs, read.Route) && slices.Contains(o.Model, read.Route)
	parsed := read
	if ownSlashed {
		parsed = &ModelPick{Alias: t.Model}
	}
	if t.Model == "" && o.Harness != "claude" {
		return LaunchTune{Effort: keptEffort(t.Effort, newAgentEffortLevels(o, "", g))}
	}
	if parsed == nil || (parsed.Route == "" && o.Harness == "claude") {
		return cleanLaunchTune(o, t)
	}
	if parsed.Route != "" && parsed.Route != "direct" && !slices.Contains(g.IDs, parsed.Route) {
		return cleanLaunchTune(o, LaunchTune{Effort: t.Effort})
	}
	model := t.Model
	if parsed.Route == "" {
		model = directValue(parsed.Alias)
	}
	return LaunchTune{Model: model, Effort: keptEffort(t.Effort, newAgentEffortLevels(o, model, g))}
}

// newAgentLabel is the chip's words with the gateway on: the model, and the effort.
func newAgentLabel(t LaunchTune, g *gatewayCatalog) string {
	model := "default"
	switch {
	case t.Model != "":
		model = modelChipText(t.Model)
	case g.DefaultModel != "":
		model = shortRoute(g.DefaultModel)
	}
	if t.Effort != "" {
		return model + " · " + t.Effort
	}
	return model
}

// newTuneLabel is the chip's words either way (NewAgentTune.tsx · label).
func newTuneLabel(t LaunchTune, o *source.LaunchOffer, g *gatewayCatalog) string {
	if mergesGateway(o, g) {
		return newAgentLabel(t, g)
	}
	if l := launchTuneLabel(t); l != "" {
		return l
	}
	return "default"
}

// newTuneLevels is the effort rows for a model (NewAgentTune.tsx · levels).
func newTuneLevels(o *source.LaunchOffer, g *gatewayCatalog, model string) []string {
	if mergesGateway(o, g) {
		return newAgentEffortLevels(o, model, g)
	}
	return effortOffer(o, model)
}
