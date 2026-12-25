package app

import (
	"encoding/json"
	"regexp"
	"strings"

	"github.com/cookrew/cookrew-app/native/core/source"
)

// An agent's turn, as its card reads it: src/shared/turn.ts · TerminalActivity
// (the parts the card needs) and src/shared/turn-view-model.ts ·
// turnViewOf, ported. turn_oracle_test.go asks the TS on random activities.

type Glance struct {
	Status  *string  `json:"status"`
	Tools   []string `json:"tools"`
	Message *string  `json:"message"`
}

type Activity struct {
	TerminalID   string   `json:"terminalId"`
	Agent        bool     `json:"agent"`
	Mirrorless   bool     `json:"mirrorless,omitempty"`
	PaneRead     bool     `json:"paneRead,omitempty"`
	Phase        string   `json:"phase"` // idle thinking waiting replied
	Prompt       *string  `json:"prompt"`
	PendingInput *string  `json:"pendingInput"`
	Lines        []string `json:"lines"`
	Reply        *string  `json:"reply"`
	Glance       *Glance  `json:"glance"`
	Title        *string  `json:"title"`
	TurnCount    int      `json:"turnCount"`
	// WaitChoice is the menu a waiting agent shows (shared/wait-choice.ts), read by the prompt (prompt_wait.go).
	WaitChoice json.RawMessage `json:"waitChoice,omitempty"`
	UpdatedAt  float64         `json:"updatedAt,omitempty"`
	// TurnStartedAt is when the turn in hand began: a working or waiting agent sorts by it (agent-rows.ts · sortKeyOf).
	TurnStartedAt *float64 `json:"turnStartedAt,omitempty"`
	// ReplyStartedAt identifies the turn that supplied a completed reply.
	ReplyStartedAt float64 `json:"replyStartedAt,omitempty"`
	// Failure is why the agent's last turn failed, while it rests on it; nil otherwise, and from an older machine.
	Failure *source.TurnFailure `json:"failure,omitempty"`
	// Unsent: PendingInput was sent, and its Enter never took (main/stuck-send.ts).
	Unsent bool `json:"unsent,omitempty"`
	// The rest of the wire (waitChoice, updatedAt…) is kept as it came, for mergeActivity.
	Rest map[string]json.RawMessage `json:"-"`
}

// Latest is the turn's last word: a live status, a question, or the reply.
type Latest struct {
	Text string `json:"text"`
	Tone string `json:"tone"` // working waiting done
	Full string `json:"full,omitempty"`
}

type TurnView struct {
	Title        *string  `json:"title"`
	Ask          *string  `json:"ask"`
	Tools        []string `json:"tools"`
	Latest       *Latest  `json:"latest"`
	PendingInput *string  `json:"pendingInput"`
	Tail         *string  `json:"tail"`
}

var (
	noticeOpen = regexp.MustCompile(`^\s*<task-notification>`)
	spaces     = regexp.MustCompile(`\s+`)
)

func isHarnessNotice(p *string) bool { return p != nil && noticeOpen.MatchString(*p) }

func tagText(text, name string) (string, bool) {
	m := regexp.MustCompile(`<` + name + `>([\s\S]*?)</` + name + `>`).FindStringSubmatch(text)
	if m == nil {
		return "", false
	}
	inner := strings.TrimSpace(m[1])
	return inner, inner != ""
}

// noticeLine is shared/harness-notice.ts · noticeLine.
func noticeLine(prompt string) string {
	if s, ok := tagText(prompt, "summary"); ok {
		return spaces.ReplaceAllString(s, " ")
	}
	if s, ok := tagText(prompt, "status"); ok {
		return "Background task " + s
	}
	return "Background task reported back"
}

// jsTrim is String.prototype.trim: JS white space and line terminators.
func jsTrim(s string) string {
	return strings.TrimFunc(s, func(r rune) bool {
		switch r {
		case ' ', '\t', '\n', '\v', '\f', '\r', 0xa0, 0x1680, 0x2028, 0x2029, 0x202f, 0x205f, 0x3000, 0xfeff:
			return true
		}
		return r >= 0x2000 && r <= 0x200a
	})
}

func firstLine(text string) string {
	for _, l := range strings.Split(text, "\n") {
		if jsTrim(l) != "" {
			return jsTrim(l)
		}
	}
	return ""
}

func said(text, tone string) *Latest {
	line, whole := firstLine(text), jsTrim(text)
	if whole == line {
		return &Latest{Text: line, Tone: tone}
	}
	return &Latest{Text: line, Tone: tone, Full: whole}
}

var interrupt = regexp.MustCompile(`(?i)\s*\((?:[^)]*esc to interrupt[^)]*)\)\s*$`)

// stripStatus drops a live status's \"(esc to interrupt)\" tail.
func stripStatus(status *string) *string {
	if status == nil || *status == "" {
		return nil
	}
	c := jsTrim(interrupt.ReplaceAllString(*status, ""))
	if c == "" {
		return nil
	}
	return &c
}

func ptr(s string) *string { return &s }

// TurnViewOf is turn-view-model.ts · turnViewOf.
func TurnViewOf(a *Activity) TurnView {
	empty := TurnView{Tools: []string{}}
	if a == nil {
		return empty
	}
	var pending *string
	if a.PendingInput != nil && *a.PendingInput != "" {
		pending = ptr(firstLine(*a.PendingInput))
	}
	inTurn := a.Phase == "thinking" || a.Phase == "waiting"
	if a.Prompt == nil && !inTurn {
		v := empty
		v.PendingInput = pending
		for i := len(a.Lines) - 1; i >= 0; i-- {
			if jsTrim(a.Lines[i]) != "" {
				v.Tail = ptr(a.Lines[i])
				break
			}
		}
		return v
	}
	var latest *Latest
	switch {
	case a.Phase == "thinking":
		text := "Working…"
		if a.Glance != nil {
			if s := stripStatus(a.Glance.Status); s != nil {
				text = *s
			}
		}
		latest = &Latest{Text: text, Tone: "working"}
	case a.Phase == "waiting":
		msg := ""
		if a.Glance != nil && a.Glance.Message != nil {
			msg = *a.Glance.Message
		}
		if msg == "" {
			msg = "Needs your input"
		}
		latest = said(msg, "waiting")
	case a.Reply != nil && *a.Reply != "":
		latest = said(*a.Reply, "done")
	}
	notice := isHarnessNotice(a.Prompt)
	v := TurnView{Tools: []string{}, Latest: latest, PendingInput: pending}
	switch {
	case a.Title != nil && *a.Title != "":
		v.Title = ptr(firstLine(*a.Title))
	case notice && a.Prompt != nil:
		v.Title = ptr(noticeLine(*a.Prompt))
	}
	if a.Prompt != nil && !notice {
		v.Ask = ptr(firstLine(*a.Prompt))
	}
	if inTurn && a.Glance != nil && a.Glance.Tools != nil {
		v.Tools = a.Glance.Tools
	}
	return v
}

// MergeActivity is turn-view-model.ts · mergeActivity: a mirrorless report
// keeps what the mirrored one knew of the turn.
func MergeActivity(known *Activity, in Activity) Activity {
	if !in.Mirrorless || known == nil {
		return in
	}
	if known.Mirrorless && !in.PaneRead && !known.PaneRead {
		return in
	}
	if in.PaneRead && !in.Agent {
		return in
	}
	out := *known
	out.Mirrorless = true
	out.Phase = in.Phase
	// The menu is of this wait, read off the pane: kept from what was known, a question asked while
	// no terminal was open here showed in the live look alone, or an answered one came back.
	out.WaitChoice = in.WaitChoice
	if working(in.Phase) {
		out.Failure = nil // the turn it was of is over
	}
	if in.PaneRead {
		out.PaneRead = true
		out.Lines = in.Lines
		// A pane read now carries the live glance too: with no mirror, the
		// pane is the only place the thinking line and the tool line come
		// from, and keeping a stale one left the block saying "working".
		if in.Glance != nil {
			out.Glance = in.Glance
		}
		out.UpdatedAt = in.UpdatedAt
	}
	return out
}
