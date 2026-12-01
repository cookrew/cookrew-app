package app

import (
	"regexp"
	"slices"
	"strings"
)

// An agent's dials (shared/agent-tuning.ts) and the one tune button's words
// (zoom-bar.ts · cleanModelName, modelSwitchKind, tuneSummary). Pure; equal
// to the TS on random input (tuning_oracle_test.go, parity/oracle/tuning.mjs).

// AgentTuning is what the harness recorded on its last reply, verbatim.
type AgentTuning struct {
	Model  *string  `json:"model"`
	Effort *string  `json:"effort"`
	At     *float64 `json:"at"`
}

// TuneAsk is one dial turn, remembered until a reply settles it.
type TuneAsk struct {
	Knob  string  `json:"knob"`
	Value string  `json:"value"`
	At    float64 `json:"at"`
}

// AgentTuningState is main's answer for one card (terminal:tuning).
type AgentTuningState struct {
	Harness *string             `json:"harness"`
	Knobs   []string            `json:"knobs"`
	Tuning  *AgentTuning        `json:"tuning"`
	Asks    []TuneAsk           `json:"asks"`
	Caveat  *string             `json:"caveat"`
	Choices map[string][]string `json:"choices,omitempty"`
	Records []string            `json:"records"`
}

var (
	tuneKnobs    = []string{"model", "effort", "route"}
	effortLevels = []string{"low", "medium", "high", "xhigh", "max"}
	modelAliases = []string{"fable", "opus", "sonnet", "haiku"}
)

// tuneCopy is TUNE_COPY.
var tuneCopy = struct {
	label, title                                       map[string]string
	unread, pending, refused, busy, remote, unrecorded string
}{
	label:      map[string]string{"model": "MDL", "effort": "EFF", "route": "RTE"},
	title:      map[string]string{"model": "Model", "effort": "Effort", "route": "Route"},
	unread:     "no reply recorded yet",
	pending:    "asked · confirms on the next reply",
	refused:    "asked, but the last reply still says otherwise — check the pane",
	busy:       "mid-turn — the dials wait for the reply",
	remote:     "this session runs elsewhere",
	unrecorded: "sent · this agent does not record it, so the pane is the readout",
}

func noDials(harness string) string {
	return harness + " changes this in its own picker — type /model in the pane"
}

func tuneValues(knob string) []string {
	switch knob {
	case "route":
		return []string{"direct"}
	case "model":
		return modelAliases
	}
	return effortLevels
}

var nonAlnum = regexp.MustCompile(`[^a-z0-9]+`)

// modelAliasOf is the alias a recorded model id belongs to ("" for none): a segment match.
func modelAliasOf(model string) string {
	segments := nonAlnum.Split(strings.ToLower(model), -1)
	for _, alias := range modelAliases {
		if slices.Contains(segments, alias) {
			return alias
		}
	}
	return ""
}

func optStr(s string) *string {
	if s == "" {
		return nil
	}
	return &s
}

func sv(p *string) string {
	if p == nil {
		return ""
	}
	return *p
}

// dialReading is what a dial's rows are compared against.
func dialReading(knob string, t *AgentTuning, choices []string) *string {
	if t == nil {
		return nil
	}
	if knob == "effort" {
		return t.Effort
	}
	if t.Model == nil {
		return nil
	}
	if choices != nil {
		for _, c := range choices {
			if c == *t.Model {
				return &c
			}
		}
		for _, c := range choices {
			if strings.HasSuffix(c, "/"+*t.Model) {
				return &c
			}
		}
	}
	return optStr(modelAliasOf(*t.Model))
}

// askOutcome: settled, pending, refused or unrecorded.
func askOutcome(ask TuneAsk, t *AgentTuning, records, choices []string) string {
	if !slices.Contains(records, ask.Knob) {
		return "unrecorded"
	}
	if r := dialReading(ask.Knob, t, choices); r != nil && *r == ask.Value {
		return "settled"
	}
	if t == nil || t.At == nil || *t.At <= ask.At {
		return "pending"
	}
	return "refused"
}

type liveTurn struct {
	ask     TuneAsk
	outcome string
}

func liveAsk(knob string, asks []TuneAsk, t *AgentTuning, records, choices []string) *liveTurn {
	for i := len(asks) - 1; i >= 0; i-- {
		if asks[i].Knob != knob {
			continue
		}
		o := askOutcome(asks[i], t, records, choices)
		if o == "settled" {
			return nil
		}
		return &liveTurn{asks[i], o}
	}
	return nil
}

type TuneRow struct{ Value, State string }

type TuneDial struct {
	Knob, Label, Title string
	Reading, Current   *string
	Rows               []TuneRow
	Asked, Outcome     *string
	Note               *string
}

// chipText is what the chip shows.
func chipText(d TuneDial) string {
	if d.Reading == nil {
		return "—"
	}
	if d.Knob == "model" && d.Current != nil {
		return *d.Current
	}
	return *d.Reading
}

type TuneRailView struct {
	Caveat *string
	Dials  []TuneDial
	Locked *string
}

// tuneRailView decides the whole rail; nil for a card with no harness.
func tuneRailView(st *AgentTuningState, phase string, remote bool) *TuneRailView {
	if st == nil || st.Harness == nil {
		return nil
	}
	settable := len(st.Knobs) > 0
	var locked *string
	switch {
	case remote:
		locked = &tuneCopy.remote
	case !settable:
		locked = ptr(noDials(*st.Harness))
	case phase == "thinking":
		locked = &tuneCopy.busy
	}
	v := &TuneRailView{Locked: locked, Dials: []TuneDial{}}
	for _, k := range st.Knobs {
		v.Dials = append(v.Dials, dialView(k, st))
	}
	if settable {
		v.Caveat = st.Caveat
	}
	return v
}

func dialView(knob string, st *AgentTuningState) TuneDial {
	t := st.Tuning
	var reading *string
	if t != nil {
		if knob == "model" {
			reading = t.Model
		} else {
			reading = t.Effort
		}
	}
	values := tuneValues(knob)
	if c, ok := st.Choices[knob]; ok && c != nil {
		values = c
	}
	current := dialReading(knob, t, values)
	live := liveAsk(knob, st.Asks, t, st.Records, values)
	d := TuneDial{Knob: knob, Label: tuneCopy.label[knob], Title: tuneCopy.title[knob], Reading: reading, Current: current, Rows: []TuneRow{}}
	for _, value := range values {
		state := "plain"
		if live != nil && value == live.ask.Value {
			state = "asked"
		} else if current != nil && value == *current {
			state = "current"
		}
		d.Rows = append(d.Rows, TuneRow{value, state})
	}
	unrecorded := !slices.Contains(st.Records, knob)
	switch {
	case live != nil:
		d.Asked, d.Outcome = ptr(live.ask.Value), ptr(live.outcome)
		switch live.outcome {
		case "pending":
			d.Note = &tuneCopy.pending
		case "unrecorded":
			d.Note = &tuneCopy.unrecorded
		default:
			d.Note = &tuneCopy.refused
		}
	case unrecorded:
		d.Note = &tuneCopy.unrecorded
	case reading == nil:
		d.Note = &tuneCopy.unread
	}
	return d
}

// tuningWords is the tag's two parts: the model's alias when it has one, and the effort.
func tuningWords(t *AgentTuning) (model, effort *string) {
	if t == nil {
		return nil, nil
	}
	if t.Model != nil {
		m := modelAliasOf(*t.Model)
		if m == "" {
			m = *t.Model
		}
		model = &m
	}
	if t.Effort != nil && *t.Effort != "" {
		effort = t.Effort
	}
	return
}

// tuningTag is DialTag's words; "" draws no tag.
func tuningTag(t *AgentTuning) string {
	m, e := tuningWords(t)
	var words []string
	for _, w := range []*string{m, e} {
		if w != nil && *w != "" {
			words = append(words, *w)
		}
	}
	return strings.Join(words, " ")
}

// tuningTitle is the tag's unabbreviated title.
func tuningTitle(t *AgentTuning) string {
	if t == nil {
		return ""
	}
	var words []string
	if t.Model != nil && *t.Model != "" {
		words = append(words, *t.Model)
	}
	if t.Effort != nil {
		words = append(words, "effort "+*t.Effort)
	}
	return strings.Join(words, " · ")
}

// cleanModelName drops what no person reads (`<synthetic>`).
func cleanModelName(name *string) *string {
	if name == nil || *name == "" || strings.HasPrefix(*name, "<") {
		return nil
	}
	return name
}

func modelSwitchKind(routeDial bool, route *string) string {
	if routeDial && route != nil && *route != "direct" {
		return "route"
	}
	return "model"
}

// tuneSummary is what the one tune button reads.
func tuneSummary(dials []TuneDial, routeDial bool, route *string) (model string, effort *string) {
	pick := func(knob string) *string {
		for _, d := range dials {
			if d.Knob != knob {
				continue
			}
			if d.Reading == nil {
				return nil
			}
			if knob == "model" {
				if d.Current != nil {
					return cleanModelName(d.Current)
				}
				return cleanModelName(d.Reading)
			}
			return d.Reading
		}
		return nil
	}
	if modelSwitchKind(routeDial, route) == "route" {
		r := sv(route)
		model = r[strings.LastIndex(r, "/")+1:]
		if model == "" {
			model = r
		}
	} else if m := pick("model"); m != nil {
		model = *m
	} else {
		model = "—"
	}
	return model, pick("effort")
}
