package app

import (
	"encoding/json"
	"math"
	"regexp"
	"strings"
	"unicode/utf16"
)

// M17 · zoom/remote-machine.ts: another machine's compact cards (its watch's
// cards route) read as this machine's own views, and the calls a card makes
// there. Nothing trusts the other machine's shape: a card it cannot use is
// left out, an answer that is not one is nil. Checked against the TS
// (m17_oracle_test.go).

type RemoteItem struct {
	ID      string `json:"id"`
	Kind    string `json:"kind"`
	Title   string `json:"title"`
	Host    string `json:"host"`
	Tint    string `json:"tint"`
	Initial string `json:"initial"`
	Use     string `json:"use,omitempty"`
}

type RemoteWords struct {
	Text string  `json:"text"`
	Tone string  `json:"tone"`
	Full *string `json:"full,omitempty"`
}

// RemoteChoice is a WaitChoice with the id that machine names it by.
type RemoteChoice struct {
	ID string `json:"id"`
	WaitChoice
}

type RemoteCard struct {
	ID        string `json:"id"`
	Name      string `json:"name"`
	Preset    string `json:"preset"`
	Orch      bool   `json:"orch"`
	Workspace struct {
		ID   string `json:"id"`
		Name string `json:"name"`
	} `json:"workspace"`
	Status   string        `json:"status"`
	Word     string        `json:"word"`
	Words    *RemoteWords  `json:"words"`
	About    *string       `json:"about"`
	Choice   *RemoteChoice `json:"choice"`
	Items    []RemoteItem  `json:"items"`
	Browsers int           `json:"browsers"`
	Notes    int           `json:"notes"`
}

type RemoteTile struct {
	ID        string       `json:"id"`
	Name      string       `json:"name"`
	Active    bool         `json:"active"`
	Agents    int          `json:"agents"`
	Waiting   int          `json:"waiting"`
	Working   int          `json:"working"`
	Done      int          `json:"done"`
	Presets   []string     `json:"presets"`
	Artifacts []RemoteItem `json:"artifacts,omitempty"`
}

type RemoteCards struct {
	Cards      []RemoteCard `json:"cards"`
	Workspaces []RemoteTile `json:"workspaces"`
	Platform   *string      `json:"platform"`
}

type loose = map[string]any

func rmObj(v any) (loose, bool) { o, ok := v.(map[string]any); return o, ok }

// rmText is text(value, max): a string no longer than max UTF-16 units.
func rmText(v any, max int) (string, bool) {
	s, ok := v.(string)
	if !ok || len(utf16.Encode([]rune(s))) > max {
		return "", false
	}
	return s, true
}

func rmTextPtr(v any, max int) *string {
	if s, ok := rmText(v, max); ok {
		return &s
	}
	return nil
}

func rmInt(v any) (int, bool) {
	f, ok := v.(float64)
	if !ok || f != math.Trunc(f) || f < 0 || math.IsInf(f, 0) {
		return 0, false
	}
	return int(f), true
}

func rmCount(v any) int { n, _ := rmInt(v); return n }

func rmIndex(v any) *int {
	if n, ok := rmInt(v); ok {
		return &n
	}
	return nil
}

var rmColourRe = regexp.MustCompile(`^#[0-9a-fA-F]{3,8}$`)

func rmColour(v any) string {
	if s, ok := v.(string); ok && rmColourRe.MatchString(s) {
		return s
	}
	return ""
}

func rmStrings(v any) ([]string, bool) {
	xs, ok := v.([]any)
	if !ok {
		return nil, false
	}
	out := make([]string, 0, len(xs))
	for _, x := range xs {
		s, ok := x.(string)
		if !ok {
			return nil, false
		}
		out = append(out, s)
	}
	return out, true
}

func rmOneOf(v any, of ...string) string {
	s, ok := v.(string)
	if !ok {
		return ""
	}
	for _, o := range of {
		if s == o {
			return s
		}
	}
	return ""
}

func rmItemOf(raw any) *RemoteItem {
	o, ok := rmObj(raw)
	if !ok {
		return nil
	}
	id, okID := rmText(o["id"], 200)
	title, okTitle := rmText(o["title"], 500)
	kind := rmOneOf(o["kind"], "browser", "note")
	if !okID || id == "" || !okTitle || kind == "" {
		return nil
	}
	host, _ := rmText(o["host"], 300)
	initial, _ := rmText(o["initial"], 4)
	return &RemoteItem{ID: id, Kind: kind, Title: title, Host: host, Tint: rmColour(o["tint"]), Initial: initial, Use: rmOneOf(o["use"], "computer", "phone", "hardware")}
}

func rmOptionOf(raw any) *WaitOption {
	o, ok := rmObj(raw)
	if !ok {
		return nil
	}
	key, okKey := rmText(o["key"], 8)
	label, okLabel := rmText(o["label"], 2000)
	if !okKey || !okLabel {
		return nil
	}
	opt := &WaitOption{Key: key, Label: label, Detail: rmTextPtr(o["detail"], 2000), Role: rmOneOf(o["role"], "toggle", "type", "submit", "chat")}
	if b, ok := o["checked"].(bool); ok {
		opt.Checked = &b
	}
	return opt
}

func rmAboutOf(raw any) *WaitAbout {
	o, ok := rmObj(raw)
	if !ok {
		return nil
	}
	notes, ok1 := rmStrings(o["notes"])
	body, ok2 := rmStrings(o["body"])
	if !ok1 || !ok2 {
		return nil
	}
	return &WaitAbout{Title: rmTextPtr(o["title"], 2000), Notes: notes, Body: body, Partial: o["partial"] == true, Sum: rmTextPtr(o["sum"], 128)}
}

func rmChoiceOf(raw any) *RemoteChoice {
	o, ok := rmObj(raw)
	if !ok {
		return nil
	}
	id, okID := rmText(o["id"], 16000)
	question, okQ := rmText(o["question"], 4000)
	kind := rmOneOf(o["kind"], "menu", "yn")
	rows, okRows := o["options"].([]any)
	if !okID || id == "" || !okQ || kind == "" || !okRows || len(rows) == 0 {
		return nil
	}
	c := &RemoteChoice{ID: id}
	c.Kind, c.Question, c.Sub = kind, question, rmTextPtr(o["sub"], 2000)
	for _, r := range rows {
		opt := rmOptionOf(r)
		if opt == nil {
			return nil
		}
		c.Options = append(c.Options, *opt)
	}
	c.Cursor, c.EscIndex = rmIndex(o["cursor"]), rmIndex(o["escIndex"])
	if st, ok := rmObj(o["steps"]); ok {
		c.Steps = &struct {
			Done  int `json:"done"`
			Total int `json:"total"`
		}{rmCount(st["done"]), rmCount(st["total"])}
	}
	if rv, ok := o["review"].([]any); ok {
		for _, one := range rv {
			if r, ok := rmObj(one); ok {
				q, okq := r["question"].(string)
				a, oka := r["answer"].(string)
				if okq && oka {
					c.Review = append(c.Review, struct {
						Question string `json:"question"`
						Answer   string `json:"answer"`
					}{q, a})
				}
			}
		}
	}
	c.About = rmAboutOf(o["about"])
	return c
}

func rmWordsOf(raw any) *RemoteWords {
	o, ok := rmObj(raw)
	if !ok {
		return nil
	}
	said, okSaid := rmText(o["text"], 20000)
	tone := rmOneOf(o["tone"], "working", "waiting", "done")
	if !okSaid || tone == "" {
		return nil
	}
	return &RemoteWords{Text: said, Tone: tone, Full: rmTextPtr(o["full"], 20000)}
}

// m17StatusWord is ink-status.ts · statusWord (StatusWord, for the five a card can be).
func m17StatusWord(status string) string { return StatusWord(status) }

func rmCardOf(raw any) *RemoteCard {
	o, ok := rmObj(raw)
	if !ok {
		return nil
	}
	id, okID := rmText(o["id"], 200)
	name, okName := rmText(o["name"], 500)
	status := rmOneOf(o["status"], "idle", "working", "waiting", "done", "offline")
	if !okID || id == "" || !okName || status == "" {
		return nil
	}
	c := &RemoteCard{ID: id, Name: name, Status: status, Orch: o["orch"] == true}
	c.Preset, _ = rmText(o["preset"], 100)
	ws, _ := rmObj(o["workspace"])
	c.Workspace.ID, _ = rmText(ws["id"], 200)
	c.Workspace.Name, _ = rmText(ws["name"], 500)
	if w, ok := rmText(o["word"], 100); ok {
		c.Word = w
	} else {
		c.Word = m17StatusWord(status)
	}
	c.Words = rmWordsOf(o["words"])
	c.About = rmTextPtr(o["about"], 4000)
	if status == "waiting" {
		c.Choice = rmChoiceOf(o["choice"])
	}
	c.Items = []RemoteItem{}
	if xs, ok := o["items"].([]any); ok {
		for _, x := range xs {
			if it := rmItemOf(x); it != nil {
				c.Items = append(c.Items, *it)
			}
		}
	}
	c.Browsers, c.Notes = rmCount(o["browsers"]), rmCount(o["notes"])
	return c
}

func rmTileOf(raw any) *RemoteTile {
	o, ok := rmObj(raw)
	if !ok {
		return nil
	}
	id, okID := rmText(o["id"], 200)
	name, okName := rmText(o["name"], 500)
	if !okID || id == "" || !okName {
		return nil
	}
	t := &RemoteTile{ID: id, Name: name, Active: o["active"] == true, Agents: rmCount(o["agents"]), Waiting: rmCount(o["waiting"]),
		Working: rmCount(o["working"]), Done: rmCount(o["done"]), Presets: []string{}}
	if xs, ok := o["presets"].([]any); ok {
		for _, x := range xs {
			if s, ok := rmText(x, 100); ok {
				t.Presets = append(t.Presets, s)
			}
		}
	}
	if xs, ok := o["artifacts"].([]any); ok {
		t.Artifacts = []RemoteItem{}
		for _, x := range xs {
			if it := rmItemOf(x); it != nil {
				t.Artifacts = append(t.Artifacts, *it)
			}
		}
	}
	return t
}

// parseRemoteCards is remote-machine.ts · parseRemoteCards.
func parseRemoteCards(raw json.RawMessage) *RemoteCards {
	var body any
	if json.Unmarshal(raw, &body) != nil {
		return nil
	}
	o, ok := rmObj(body)
	if !ok {
		return nil
	}
	cards, ok1 := o["cards"].([]any)
	tiles, ok2 := o["workspaces"].([]any)
	if !ok1 || !ok2 {
		return nil
	}
	out := &RemoteCards{Cards: []RemoteCard{}, Workspaces: []RemoteTile{}, Platform: rmTextPtr(o["platform"], 40)}
	for _, c := range cards {
		if card := rmCardOf(c); card != nil {
			out.Cards = append(out.Cards, *card)
		}
	}
	for _, t := range tiles {
		if tile := rmTileOf(t); tile != nil {
			out.Workspaces = append(out.Workspaces, *tile)
		}
	}
	return out
}

// m17SendRefusal is remote-machine.ts · sendRefusal: why it did not land, or nil.
func m17SendRefusal(status int, body json.RawMessage, machine string) *string {
	str := func(s string) *string { return &s }
	var b any
	_ = json.Unmarshal(body, &b)
	o, _ := rmObj(b)
	if status == 0 {
		return str(machine + " isn’t answering. Your words are still here.")
	}
	if status >= 200 && status < 300 {
		if o != nil && o["ok"] == false {
			if o["reason"] == "moved" {
				return str("The menu moved on. Nothing was sent.")
			}
			return str("That did not go through. Try again.")
		}
		return nil
	}
	if e, ok := rmText(o["error"], 300); ok && e != "" && status < 500 {
		return str(e)
	}
	return str(machine + " did not take that. Try again.")
}

// m17Answered is remote-machine.ts · answered.
func m17Answered(status int) bool { return status != 0 && status < 500 }

// m17CardCall is remote-machine.ts · CardCall.
type m17CardCall struct {
	Route string
	Body  map[string]any
	// HasBody: a call that sends {} (the trust) as well as one that sends fields.
	HasBody bool
}

// MarshalJSON writes {"route", "body"} with the body only when the call sends one.
func (c m17CardCall) MarshalJSON() ([]byte, error) {
	if !c.HasBody {
		return json.Marshal(struct {
			Route string `json:"route"`
		}{c.Route})
	}
	return json.Marshal(struct {
		Route string         `json:"route"`
		Body  map[string]any `json:"body"`
	}{c.Route, c.Body})
}

// encodeURIComponent is JS's.
func encodeURIComponent(s string) string {
	const keep = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_.!~*'()"
	var b strings.Builder
	for _, c := range []byte(s) {
		if strings.IndexByte(keep, c) >= 0 {
			b.WriteByte(c)
		} else {
			b.WriteString("%" + strings.ToUpper(string("0123456789abcdef"[c>>4])) + strings.ToUpper(string("0123456789abcdef"[c&15])))
		}
	}
	return b.String()
}

func m17TerminalRoute(id, what string) string {
	return "api/terminal/" + encodeURIComponent(id) + "/" + what
}

// m17MenuCall is remote-machine.ts · menuCall.
func m17MenuCall(cardID string, choice *RemoteChoice, act map[string]any) m17CardCall {
	return m17CardCall{Route: m17TerminalRoute(cardID, "menu"), Body: map[string]any{"menu": choice.ID, "brief": briefID(choice.About), "act": act}, HasBody: true}
}

// m17ReplyCall is remote-machine.ts · replyCall: nil when the words go nowhere.
func m17ReplyCall(cardID string, choice *RemoteChoice, words string) *m17CardCall {
	text := jsTrim(words)
	if text == "" {
		return nil
	}
	if choice == nil {
		return &m17CardCall{Route: m17TerminalRoute(cardID, "input"), Body: map[string]any{"text": text}, HasBody: true}
	}
	if hasWordsRow(&choice.WaitChoice) {
		c := m17MenuCall(cardID, choice, map[string]any{"kind": "words", "text": text})
		return &c
	}
	return nil
}

// m17StopCall is remote-machine.ts · stopCall.
func m17StopCall(cardID string) m17CardCall {
	return m17CardCall{Route: "api/watch/card/" + encodeURIComponent(cardID) + "/stop"}
}

// m17TrustCall and m17LaunchCheckRoute are remote-machine.ts' trustCall and launchCheckRoute.
func m17TrustCall(cardID string) m17CardCall {
	return m17CardCall{Route: m17TerminalRoute(cardID, "trust"), Body: map[string]any{}, HasBody: true}
}

func m17LaunchCheckRoute(id string) string { return m17TerminalRoute(id, "launch-check") }

var m17LaunchKinds = []string{"folder-missing", "folder-not-directory", "folder-untrusted", "command-missing", "exited", "served-context-lost", "resume-route-unavailable"}

// m17LaunchFailureOfBody is remote-machine.ts · launchFailureOf: {failure} → its block, or nil.
func m17LaunchFailureOfBody(raw json.RawMessage) *LaunchFailure {
	var body any
	if json.Unmarshal(raw, &body) != nil {
		return nil
	}
	o, ok := rmObj(body)
	if !ok {
		return nil
	}
	f, ok := rmObj(o["failure"])
	if !ok {
		return nil
	}
	kind := rmOneOf(f["kind"], m17LaunchKinds...)
	why, okWhy := rmText(f["why"], 2000)
	fix, okFix := rmText(f["fix"], 2000)
	if kind == "" || !okWhy || !okFix {
		return nil
	}
	lines, _ := rmStrings(f["lastLines"])
	if len(lines) > 12 {
		lines = lines[len(lines)-12:]
	}
	last := make([]string, 0, len(lines))
	for _, l := range lines {
		u := utf16.Encode([]rune(l))
		if len(u) > 400 {
			l = string(utf16.Decode(u[:400]))
		}
		last = append(last, l)
	}
	out := &LaunchFailure{Kind: kind, Why: why, Fix: fix, Blocked: f["blocked"] == true, LastLines: last}
	if n, ok := f["exitCode"].(float64); ok && n == math.Trunc(n) && !math.IsInf(n, 0) {
		e := int(n)
		out.ExitCode = &e
	}
	if at, ok := f["at"].(float64); ok {
		out.At = at
	}
	return out
}

// m17LaunchFailureOf is a launch check's own answer (the failure itself, or null), read as the remote one is.
func m17LaunchFailureOf(raw json.RawMessage) *LaunchFailure {
	if len(raw) == 0 {
		return nil
	}
	return m17LaunchFailureOfBody(json.RawMessage(`{"failure":` + string(raw) + `}`))
}

// m17BadgeOf is bar-reach.ts · badgeOf: a workspace's icon, else its initial.
func m17BadgeOf(raw any) string {
	ws, _ := rmObj(raw)
	if ic, ok := rmText(ws["icon"], 1e9); ok && jsTrim(ic) != "" {
		return ic
	}
	name, _ := rmText(ws["name"], 1e9)
	name = jsTrim(name)
	if name == "" {
		return "?"
	}
	return jsUpperCase(string([]rune(name)[0]))
}

// m17MachineMark is remote-hitl.ts · machineMark: its first letter, upper.
func m17MachineMark(name string) string {
	trimmed := jsTrim(name)
	if trimmed == "" {
		return "?"
	}
	return jsUpperCase(string([]rune(trimmed)[0]))
}
