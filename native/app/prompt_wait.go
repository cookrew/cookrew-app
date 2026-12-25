package app

import (
	"encoding/json"
	"regexp"
	"strconv"
	"strings"
	"time"
	"unicode/utf16"
)

// A waiting agent's menu, mirrored over the prompt (prompt/WaitChoices.tsx,
// prompt/wait-answer.ts, shared/wait-choice.ts): the rules for its keys, its
// rows' names, its footer and the answer's life. What an answer names and what
// a row sends are held to the daemon's by one table, tests/fixtures/
// wait-answer-cases.json (prompt_wait_cases_test.go).

type WaitOption struct {
	Key     string  `json:"key"`
	Label   string  `json:"label"`
	Detail  *string `json:"detail"`
	Role    string  `json:"role,omitempty"`
	Checked *bool   `json:"checked,omitempty"`
}

type WaitAbout struct {
	Title   *string  `json:"title"`
	Notes   []string `json:"notes"`
	Body    []string `json:"body"`
	Partial bool     `json:"partial"`
	Sum     *string  `json:"sum,omitempty"`
}

type WaitChoice struct {
	Kind     string       `json:"kind"` // menu | yn
	Question string       `json:"question"`
	Sub      *string      `json:"sub"`
	Options  []WaitOption `json:"options"`
	Cursor   *int         `json:"cursor"`
	EscIndex *int         `json:"escIndex"`
	Steps    *struct {
		Done  int `json:"done"`
		Total int `json:"total"`
	} `json:"steps,omitempty"`
	Review []struct {
		Question string `json:"question"`
		Answer   string `json:"answer"`
	} `json:"review,omitempty"`
	About *WaitAbout `json:"about,omitempty"`
	// Tool is whose question box it is, when its keys are its own (wait_tools.go); Typing, that its words row is open.
	Tool   string `json:"tool,omitempty"`
	Typing bool   `json:"typing,omitempty"`
}

const (
	keyEsc   = "\x1b"
	keyUp    = "\x1b[A"
	keyDown  = "\x1b[B"
	keyLeft  = "\x1b[D"
	keyRight = "\x1b[C"
	// The answer's beats (wait-answer.ts).
	waitFill   = 600 * time.Millisecond
	waitRetry  = 5000 * time.Millisecond
	waitFailed = 4000 * time.Millisecond
)

var answerFailed = map[string]string{
	"moved":   "the menu moved on · nothing sent",
	"refused": "that answer did not go through · try again",
}

// waitChoiceOf is the menu an agent's activity carries, while it waits on one (useWaitChoice).
func waitChoiceOf(a Activity) *WaitChoice {
	if a.Phase != "waiting" || len(a.WaitChoice) == 0 || string(a.WaitChoice) == "null" {
		return nil
	}
	var c WaitChoice
	if json.Unmarshal(a.WaitChoice, &c) != nil || len(c.Options) == 0 {
		return nil
	}
	return &c
}

func (c *WaitChoice) option(i int) *WaitOption {
	if i < 0 || i >= len(c.Options) {
		return nil
	}
	return &c.Options[i]
}

func isAt(p *int, i int) bool { return p != nil && *p == i }

var ruleRowRE = regexp.MustCompile(`(?i)^yes, and don.?t ask again`)

func isRuleRow(o *WaitOption) bool {
	if o == nil {
		return ruleRowRE.MatchString("")
	}
	return ruleRowRE.MatchString(o.Label)
}

func (c *WaitChoice) onWordsRow() bool {
	return c.Cursor != nil && c.option(*c.Cursor) != nil && c.option(*c.Cursor).Role == "type"
}

func (c *WaitChoice) onRuleRow() bool { return c.Cursor != nil && isRuleRow(c.option(*c.Cursor)) }

func (c *WaitChoice) ticks() bool {
	for _, o := range c.Options {
		if o.Role == "toggle" {
			return true
		}
	}
	return false
}

// rowKeys is what a row sends, one entry per write (wait-choice.ts · rowKeys); nil when it cannot.
func rowKeys(c *WaitChoice, index int) []string {
	o := c.option(index)
	if o == nil {
		return nil
	}
	if c.Tool != "" {
		return toolRowKeys(c, index)
	}
	if c.Kind == "yn" {
		return []string{o.Key + "\r"}
	}
	moved := func() (string, bool) {
		if c.Cursor == nil {
			return "", false
		}
		step := index - *c.Cursor
		arrow := keyUp
		if step > 0 {
			arrow = keyDown
		}
		if step < 0 {
			step = -step
		}
		return strings.Repeat(arrow, step), true
	}
	thenEnter := func() []string {
		m, ok := moved()
		if !ok {
			return nil
		}
		if m != "" {
			return []string{m, "\r"}
		}
		return []string{"\r"}
	}
	if o.Role == "type" {
		if isAt(c.Cursor, index) {
			return []string{}
		}
		if !c.ticks() {
			return []string{o.Key}
		}
		m, ok := moved()
		if !ok {
			return nil
		}
		return []string{m}
	}
	if o.Role == "submit" || c.onWordsRow() || c.onRuleRow() || isRuleRow(o) || u16len(o.Key) != 1 {
		return thenEnter()
	}
	return []string{o.Key}
}

// choiceKeys is a row's keys as one string; ok false when it cannot be done.
func choiceKeys(c *WaitChoice, index int) (string, bool) {
	k := rowKeys(c, index)
	if k == nil {
		return "", false
	}
	return strings.Join(k, ""), true
}

func staysOpen(o *WaitOption) bool { return o != nil && (o.Role == "toggle" || o.Role == "type") }

func hasWordsRow(c *WaitChoice) bool {
	if c == nil {
		return false
	}
	for _, o := range c.Options {
		if o.Role == "type" {
			return true
		}
	}
	return false
}

func keyChoice(c *WaitChoice, key string) (int, bool) {
	for i, o := range c.Options {
		if o.Key == key {
			return i, true
		}
	}
	return 0, false
}

func choiceID(c *WaitChoice) string {
	parts := []string{c.Kind, c.Question, sv(c.Sub)}
	for _, o := range c.Options {
		if o.Role == "type" {
			parts = append(parts, "\u0001")
		} else {
			parts = append(parts, o.Label)
		}
	}
	return strings.Join(parts, "\u0000")
}

func choiceSig(c *WaitChoice) string {
	parts := []string{c.Kind, c.Question, sv(c.Sub)}
	for _, o := range c.Options {
		tick := ""
		if o.Checked != nil && *o.Checked {
			tick = "✓"
		}
		parts = append(parts, tick+o.Label)
	}
	return strings.Join(parts, "\u0000")
}

// briefID is what a Yes approves, as an answer names it (wait-about.ts · briefId).
func briefID(about *WaitAbout) string {
	if about == nil {
		return ""
	}
	if about.Sum != nil {
		return *about.Sum
	}
	return hashed(strings.Join(append([]string{sv(about.Title)}, about.Body...), "\n"))
}

func hashed(text string) string {
	a, b := uint32(0xdeadbeef), uint32(0x41c6ce57)
	for _, code := range utf16.Encode([]rune(text)) {
		a = (a ^ uint32(code)) * 2654435761
		b = (b ^ uint32(code)) * 1597334677
	}
	a = ((a ^ (a >> 16)) * 2246822507) ^ ((b ^ (b >> 13)) * 3266489909)
	b = ((b ^ (b >> 16)) * 2246822507) ^ ((a ^ (a >> 13)) * 3266489909)
	return strconv.FormatUint(uint64(b), 36) + "." + strconv.FormatUint(uint64(a), 36)
}

// waitAnswer is one answer sent (wait-answer.ts · Answer).
type waitAnswer struct {
	sig    string
	index  int
	choice *WaitChoice
	at     time.Time
}

// waitView is what the box shows: the sent row filling, or the live menu.
type waitView struct {
	choice *WaitChoice
	sent   int // -2: none; -1: a bare Esc
}

const noneSent = -2

func answerView(live *WaitChoice, answer *waitAnswer, now time.Time) *waitView {
	if answer != nil && now.Sub(answer.at) < waitFill {
		return &waitView{answer.choice, answer.index}
	}
	if live != nil && answer != nil && choiceSig(live) == answer.sig && now.Sub(answer.at) < waitRetry {
		return nil
	}
	if live == nil {
		return nil
	}
	return &waitView{live, noneSent}
}

// keyAction is what a key does to the menu on show; ok false: not the box's key.
func keyAction(v *waitView, key string) (index int, keys string, ok bool) {
	if v == nil || v.sent != noneSent {
		return 0, "", false
	}
	c := v.choice
	if key == "Escape" {
		if c.Kind != "menu" {
			return 0, "", false
		}
		if c.EscIndex != nil {
			return *c.EscIndex, keyEsc, true
		}
		return -1, keyEsc, true
	}
	if c.Cursor != nil && c.option(*c.Cursor) != nil && c.option(*c.Cursor).Role == "type" {
		return 0, "", false
	}
	i, found := keyChoice(c, key)
	if !found {
		return 0, "", false
	}
	k, can := choiceKeys(c, i)
	if !can {
		return 0, "", false
	}
	return i, k, true
}

var allDigits = regexp.MustCompile(`^\d+$`)

// keysWord is "1–3" or "y / n": the keys the footer offers.
func keysWord(c *WaitChoice) string {
	if c.Kind == "yn" {
		return "y / n"
	}
	n := 0
	for _, o := range c.Options {
		if allDigits.MatchString(o.Key) {
			n++
		}
	}
	if n == 1 {
		return "1"
	}
	return "1–" + strconv.Itoa(min(n, 9))
}

// rowLabel is a row's accessible name: its key, its words, what the Esc row does.
func rowLabel(c *WaitChoice, index int) string {
	o := c.Options[index]
	esc, typed, key := "", "", ""
	if isAt(c.EscIndex, index) {
		esc = " (Esc, then type)"
	}
	if o.Role == "type" {
		typed = " (type your answer in the box)"
	}
	if o.Key != "" {
		key = o.Key + ": "
	}
	return key + o.Label + esc + typed
}

var (
	bashSubRE   = regexp.MustCompile(`^Bash · ` + jsDot + `*$`)
	dollarSubRE = regexp.MustCompile(`^\$ ` + jsDot + `*$`)
)

// subWords is the line under the question.
func subWords(c *WaitChoice) string {
	shown := sv(c.Sub)
	if c.About != nil && len(c.About.Body) > 0 && c.Sub != nil {
		shown = dollarSubRE.ReplaceAllLiteralString(bashSubRE.ReplaceAllLiteralString(shown, "Bash"), "")
	}
	if shown != "" {
		return shown + " · the agent waits"
	}
	return "the agent waits"
}

// footWords is the footer's two halves: how to answer, then what is going on.
func footWords(v *waitView) (string, string) {
	way := "tap · or " + keysWord(v.choice)
	if hasWordsRow(v.choice) {
		way = "tap a row · or type below"
	}
	if v.sent == noneSent {
		if v.choice.Kind == "menu" {
			way += " · esc cancels"
		}
		return way, "its own menu, mirrored"
	}
	if o := v.choice.option(v.sent); o != nil {
		key := ""
		if o.Key != "" {
			key = " " + o.Key
		}
		return "sent" + key + " · the agent goes on", "closes as it works"
	}
	return "esc sent · the agent goes on", "closes as it works"
}
