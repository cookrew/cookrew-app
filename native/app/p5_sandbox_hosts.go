package app

import (
	"context"
	"encoding/json"
	"math"
	"strings"
	"unicode/utf16"
)

// THE ACCOUNT'S SANDBOX HOSTS (routing/sandbox-hosts.ts, dev 0.6.109): this
// computer over IPC (sandbox:list / sandbox:create / sandbox:destroy), every
// other online machine through the call it already answers on another
// (api/sandboxes). A machine that answers 404, or nothing, makes no sandboxes
// and is not shown.
//
// The renderer no longer draws them — nothing imports sandbox-hosts.ts since the
// devices view went to the canvas, only its test does — so this is the same
// flow over this machine's bridge and another machine's, kept honest by an
// oracle against that module and by a flow test; a panel that draws it is a
// component's to add.

const (
	p5SandboxLocal    = "local"
	p5SandboxNameMax  = 60
	p5SandboxWordsMax = 200
)

// p5SandboxHostCopy is SANDBOX_HOST_COPY.
var p5SandboxHostCopy = struct {
	Head, Lede, None, Create, Creating, Remove, Removing, Task, Unreadable, Failed, NoAnswer string
	Says, On                                                                                 func(string) string
}{
	Head: "Sandboxes", Lede: "Sandbox devices run their own Cookrew in a microVM on this computer and use its Magpie.",
	None: "None running.", Create: "New sandbox", Creating: "Starting…", Remove: "Remove", Removing: "Removing…",
	Task: "First task (optional)", Unreadable: "Its sandboxes could not be read just now.", Failed: "That did not work. Try again.",
	NoAnswer: "No answer",
	Says:     func(name string) string { return name + " says:" },
	On:       func(name string) string { return "On " + name },
}

// p5SandboxRow is shared/sandbox.ts · SandboxRow.
type p5SandboxRow struct {
	SandboxID string   `json:"sandboxId"`
	Name      string   `json:"name"`
	StartedAt *float64 `json:"startedAt"`
	EndAt     *float64 `json:"endAt"`
	Step      string   `json:"step"`
	DeviceID  string   `json:"deviceId"`
	Error     string   `json:"error"`
	NoAnswer  bool     `json:"noAnswer,omitempty"`
}

// p5SandboxHost is SandboxHostView.
type p5SandboxHost struct {
	MachineID string         `json:"machineId"`
	Name      string         `json:"name"`
	Local     bool           `json:"local"`
	Rows      []p5SandboxRow `json:"rows"`
	Problem   string         `json:"problem"`
}

// p5SandboxMachine is the fleet's row for one machine (zoom-fleet · AccountMachine, the fields read).
type p5SandboxMachine struct {
	ID      string `json:"id"`
	Name    string `json:"name"`
	Online  bool   `json:"online"`
	Current bool   `json:"current"`
	Sandbox bool   `json:"sandbox"`
}

// p5SandboxAnswer is SandboxAnswer (or a refusal {ok:false, why}), plus the
// machine call's answer, which carries a status and a body.
type p5SandboxAnswer struct {
	OK     bool            `json:"ok"`
	Why    string          `json:"why"`
	HasWhy bool            `json:"-"`
	Rows   []p5SandboxRow  `json:"rows,omitempty"`
	Status int             `json:"status,omitempty"`
	Body   json.RawMessage `json:"body,omitempty"`
}

// p5SandboxAPI is SandboxApi: the five calls the module makes, each absent
// where this window has none (a page served by a machine has no sandboxList).
type p5SandboxAPI struct {
	Machines func(ctx context.Context) ([]p5SandboxMachine, bool)
	List     func(ctx context.Context) (p5SandboxAnswer, bool)
	Create   func(ctx context.Context, body map[string]any) p5SandboxAnswer
	Destroy  func(ctx context.Context, sandboxID string) p5SandboxAnswer
	Call     func(ctx context.Context, machineID, method, route string, body map[string]any) (p5SandboxAnswer, bool)
}

func p5WhyOf(a p5SandboxAnswer) string {
	if a.HasWhy && a.Why != "" {
		return a.Why
	}
	return p5SandboxHostCopy.Failed
}

// p5SandboxRowsOf is parseSandboxRows: a host's list as it answered; rows it
// cannot read are dropped.
func p5SandboxRowsOf(raw json.RawMessage) ([]p5SandboxRow, bool) {
	var top any
	if json.Unmarshal(raw, &top) != nil {
		return nil, false
	}
	var list []any
	if m, ok := top.(map[string]any); ok {
		if arr, ok := m["sandboxes"].([]any); ok {
			list = arr
		}
	} else if arr, ok := top.([]any); ok {
		list = arr
	}
	if list == nil {
		return nil, false
	}
	out := []p5SandboxRow{}
	for _, one := range list {
		m, ok := one.(map[string]any)
		if !ok {
			continue
		}
		id, ok := p5SandboxLine(m["sandboxId"], 128)
		if !ok {
			continue
		}
		row := p5SandboxRow{SandboxID: id, Name: id}
		if name, ok := p5SandboxLine(m["name"], p5SandboxNameMax); ok {
			row.Name = name
		}
		row.StartedAt = p5SandboxTime(m["startedAt"])
		row.EndAt = p5SandboxTime(m["endAt"])
		if step, ok := m["step"].(string); ok && p5SandboxSteps[step] {
			row.Step = step
		}
		if device, ok := p5SandboxLine(m["deviceId"], 128); ok {
			row.DeviceID = device
		}
		if text, ok := p5SandboxLine(m["error"], p5SandboxWordsMax); ok {
			row.Error = text
		}
		row.NoAnswer = m["noAnswer"] == true
		out = append(out, row)
	}
	return out, true
}

var p5SandboxSteps = map[string]bool{"joined": true, "magpie": true, "workspace": true, "agent": true, "ready": true, "failed": true}

// p5SandboxLine is sandbox.ts · line: control characters out, trimmed, cut to
// max UTF-16 units; false for a text that is empty after that.
func p5SandboxLine(v any, max int) (string, bool) {
	s, ok := v.(string)
	if !ok {
		return "", false
	}
	var b strings.Builder
	for _, r := range s {
		if r <= 0x1f || (r >= 0x7f && r <= 0x9f) {
			continue
		}
		b.WriteRune(r)
	}
	plain := strings.TrimSpace(b.String())
	if plain == "" {
		return "", false
	}
	units := utf16.Encode([]rune(plain))
	if len(units) > max {
		plain = string(utf16.Decode(units[:max]))
	}
	return plain, true
}

func p5SandboxTime(v any) *float64 {
	f, ok := v.(float64)
	if !ok || math.IsInf(f, 0) || math.IsNaN(f) {
		return nil
	}
	return &f
}

// p5LocalSandboxHost is localHost: this computer's own, when its bridge has the
// call at all.
func p5LocalSandboxHost(ctx context.Context, api p5SandboxAPI, name, machineID string) *p5SandboxHost {
	if api.List == nil {
		return nil
	}
	answer, present := api.List(ctx)
	if !present {
		return nil
	}
	if !answer.OK {
		if answer.HasWhy {
			return &p5SandboxHost{MachineID: machineID, Name: name, Local: true, Rows: []p5SandboxRow{}, Problem: p5WhyOf(answer)}
		}
		return nil
	}
	return &p5SandboxHost{MachineID: machineID, Name: name, Local: true, Rows: answer.Rows}
}

// p5OtherSandboxHost is otherHost: another machine's, if it answers as a host does.
func p5OtherSandboxHost(ctx context.Context, api p5SandboxAPI, m p5SandboxMachine) *p5SandboxHost {
	if api.Call == nil {
		return nil
	}
	answer, present := api.Call(ctx, m.ID, "GET", "api/sandboxes", nil)
	if !present || answer.Status == 0 || answer.Status == 404 {
		return nil
	}
	if rows, ok := p5SandboxRowsOf(answer.Body); ok && answer.Status == 200 {
		return &p5SandboxHost{MachineID: m.ID, Name: m.Name, Rows: rows}
	}
	// It answered as a host does (owner-only, E2B down): it is one, its list is not to be had.
	if answer.Status == 502 {
		body, _ := p5SandboxAnswerOf(answer.Body)
		return &p5SandboxHost{MachineID: m.ID, Name: m.Name, Rows: []p5SandboxRow{}, Problem: p5WhyOf(body)}
	}
	return nil
}

// p5SandboxAnswerOf reads a machine's refusal body as an answer {ok:false, why}.
func p5SandboxAnswerOf(body json.RawMessage) (p5SandboxAnswer, bool) {
	var m map[string]any
	if json.Unmarshal(body, &m) != nil {
		return p5SandboxAnswer{}, false
	}
	a := p5SandboxAnswer{}
	if ok, isBool := m["ok"].(bool); isBool && ok {
		a.OK = true
		return a, true
	}
	if why, isStr := m["why"].(string); isStr && why != "" {
		a.Why, a.HasWhy = why, true
	}
	return a, true
}

// p5ReadSandboxHosts is readSandboxHosts: every machine that makes sandboxes,
// this one first; only asks just those ids again.
func p5ReadSandboxHosts(ctx context.Context, api p5SandboxAPI, thisName string, only map[string]bool) []p5SandboxHost {
	var machines []p5SandboxMachine
	if api.Machines != nil {
		if listed, ok := api.Machines(ctx); ok {
			machines = listed
		}
	}
	var current *p5SandboxMachine
	for i := range machines {
		if machines[i].Current {
			current = &machines[i]
			break
		}
	}
	localName, localID := thisName, p5SandboxLocal
	if current != nil {
		localName, localID = current.Name, current.ID
	}
	hosts := []p5SandboxHost{}
	if h := p5LocalSandboxHost(ctx, api, localName, localID); h != nil {
		hosts = append(hosts, *h)
	}
	for _, m := range machines {
		// A sandbox device makes none of its own: it can never be a machine.
		if m.Current || !m.Online || m.Sandbox {
			continue
		}
		if only != nil && !only[m.ID] {
			continue
		}
		if h := p5OtherSandboxHost(ctx, api, m); h != nil {
			hosts = append(hosts, *h)
		}
	}
	return hosts
}

// p5CreateOn is createOn: a new sandbox on that host; "" when it is on its way.
func p5CreateOn(ctx context.Context, api p5SandboxAPI, host p5SandboxHost, firstTask string) string {
	body := map[string]any{}
	if task := strings.TrimSpace(firstTask); task != "" {
		body["firstTask"] = task
	}
	if host.Local {
		if api.Create == nil {
			return p5SandboxHostCopy.Failed
		}
		answer := api.Create(ctx, body)
		return p5WhyOrEmpty(answer)
	}
	if api.Call == nil {
		return p5SandboxHostCopy.Failed
	}
	answer, present := api.Call(ctx, host.MachineID, "POST", "api/sandboxes", body)
	if present && answer.Status == 201 {
		return ""
	}
	if present {
		if a, ok := p5SandboxAnswerOf(answer.Body); ok {
			return p5WhyOf(a)
		}
	}
	return p5SandboxHostCopy.Failed
}

// p5WhyOrEmpty is whyOf over a yes/no answer: "" for a yes, else the words.
func p5WhyOrEmpty(a p5SandboxAnswer) string {
	if !a.OK {
		return p5WhyOf(a)
	}
	return ""
}

// p5DestroyOn is destroyOn: that sandbox taken away, its device off the account.
func p5DestroyOn(ctx context.Context, api p5SandboxAPI, host p5SandboxHost, sandboxID string) string {
	if host.Local {
		if api.Destroy == nil {
			return p5SandboxHostCopy.Failed
		}
		return p5WhyOrEmpty(api.Destroy(ctx, sandboxID))
	}
	if api.Call == nil {
		return p5SandboxHostCopy.Failed
	}
	answer, present := api.Call(ctx, host.MachineID, "POST", "api/sandboxes/"+p5EncodeURIComponent(sandboxID)+"/destroy", nil)
	if present && answer.Status == 200 {
		return ""
	}
	if present {
		if a, ok := p5SandboxAnswerOf(answer.Body); ok {
			return p5WhyOf(a)
		}
	}
	return p5SandboxHostCopy.Failed
}

// p5EncodeURIComponent is encodeURIComponent: everything but A–Z a–z 0–9 - _ . ! ~ * ' ( ).
func p5EncodeURIComponent(s string) string {
	const keep = "-_.!~*'()"
	var b strings.Builder
	for _, c := range []byte(s) {
		switch {
		case c >= 'A' && c <= 'Z', c >= 'a' && c <= 'z', c >= '0' && c <= '9', strings.IndexByte(keep, c) >= 0:
			b.WriteByte(c)
		default:
			b.WriteString("%" + strings.ToUpper(hexByte(c)))
		}
	}
	return b.String()
}

func hexByte(c byte) string {
	const digits = "0123456789abcdef"
	return string([]byte{digits[c>>4], digits[c&0xf]})
}
