package app

import (
	"context"
	"encoding/json"
	"regexp"
	"strconv"
	"strings"
	"time"
	"unicode/utf16"

	"github.com/cookrew/cookrew-app/native/core/source"

	"github.com/egoist/mygo/ui"
)

// M17 · zoom/AgentFailure.tsx and zoom/TurnRefused.tsx: what a card says in
// place of its latest when it cannot start (shared/launch-failure.ts) or the
// model service refused its turn (shared/turn-failure.ts), and the one thing
// to press: Trust this folder, Use simple mode.

// LaunchFailure is shared/launch-failure.ts · LaunchFailure.
type LaunchFailure struct {
	Kind      string   `json:"kind"`
	Why       string   `json:"why"`
	Fix       string   `json:"fix"`
	Blocked   bool     `json:"blocked"`
	ExitCode  *int     `json:"exitCode"`
	LastLines []string `json:"lastLines"`
	At        float64  `json:"at"`
}

// m17TurnFailure is shared/turn-failure.ts · turnFailure: the refusal's first
// line, at most 200 UTF-16 units, or nil for a turn that was not refused. A
// turn that ended on the credit refusal is refused too, and its line is that one.
func m17TurnFailure(reply *string, lines []string) *string {
	text := ""
	if reply != nil {
		text = *reply
	} else {
		for i := len(lines) - 1; i >= 0; i-- {
			if jsTrim(lines[i]) != "" {
				text = lines[i]
				break
			}
		}
	}
	first := ""
	for _, line := range strings.Split(text, "\n") {
		if jsTrim(line) != "" {
			first = jsTrim(line)
			break
		}
	}
	if !turnFailedRe.MatchString(first) {
		// The day's credit ran out mid-turn: the refusal stands last, after the turn's own words (credit_refusal.go).
		if first = creditRefusal(text); first == "" {
			return nil
		}
	}
	u := utf16.Encode([]rune(first))
	if len(u) > 200 {
		u = u[:200]
		// A cut surrogate pair stays as JS leaves it: one lone unit (shown as U+FFFD).
	}
	out := string(utf16.Decode(u))
	return &out
}

var (
	m17StatusRe   = regexp.MustCompile(`\b[45]\d\d\b`)
	m17NotReached = regexp.MustCompile(`(?i)connect|timed? ?out|network|disconnect|fetch failed|ENOTFOUND|ECONN`)
)

// m17RefusalKind is shared/turn-failure.ts · refusalKind.
func m17RefusalKind(raw string) string {
	if kind := creditRefusalKind(raw); kind != "" {
		return kind
	}
	status := 0
	if m := m17StatusRe.FindString(raw); m != "" {
		status, _ = strconv.Atoi(m)
	}
	switch {
	case status == 401 || status == 403:
		return "key"
	case status == 429:
		return "limit"
	case status >= 500:
		return "service"
	case status != 0:
		return "request"
	case m17NotReached.MatchString(raw):
		return "reach"
	}
	return "service"
}

// m17RefusedCopy is shared/first-run-copy.ts · REFUSED_COPY.
var m17RefusedCopy = map[string]string{
	"request":        "The model service refused this request.",
	"key":            "The model service refused the key.",
	"limit":          "The model service says it has had too many requests. Try again in a moment.",
	"service":        "The model service had a problem on its side. Try again in a moment.",
	"reach":          "The model service could not be reached.",
	"credit":         creditUsedUp,
	"credit-all":     creditAllGiven,
	"too-long":       failureTooLong,
	"signed-out":     failureSignedOut,
	"usage":          failureUsage,
	"DETAILS":        "What it said",
	"SIMPLE_WHY":     "Simple mode may fix this, because more services accept it. For every Claude Code agent on this endpoint, it leaves out hooks, MCP servers and CLAUDE.md.",
	"SIMPLE_GO":      "Use simple mode",
	"SIMPLE_WORKING": "Restarting…",
	"SIMPLE_DONE":    "Simple mode is on and this agent has restarted. Send your task again.",
	"SIMPLE_SAVED":   "Simple mode is on for every Claude Code agent on this endpoint. This one picks it up when it next starts.",
	"SIMPLE_FAILED":  "That could not be changed. Try again.",
}

// m17TrustLabel is AgentFailure.tsx · TrustFolder's words for its state.
func m17TrustLabel(state string) string {
	switch state {
	case "done":
		return "Trusted. Send again to start it."
	case "failed":
		return "Could not trust it. Try again"
	}
	return "Trust this folder"
}

// m17TrustState is the outcome main answered, as the button reads it.
func m17TrustState(outcome string) string {
	if outcome == "trusted" || outcome == "already-trusted" {
		return "done"
	}
	return "failed"
}

// m17SimpleState is simple-fix.ts · stateOf.
func m17SimpleState(raw json.RawMessage) string {
	var a struct {
		OK        bool `json:"ok"`
		Restarted bool `json:"restarted"`
	}
	if json.Unmarshal(raw, &a) != nil || !a.OK {
		return "failed"
	}
	if a.Restarted {
		return "done"
	}
	return "saved"
}

// m17Fixable is TurnRefusedView's test: a request the service refused, offered, not settled.
func m17Fixable(offer bool, kind, state string) bool {
	return offer && kind == "request" && (state == "idle" || state == "working" || state == "failed")
}

// m17Cards is the M17 parts of the cards' state, by agent.
type m17Cards struct {
	// asked is the phase a launch check was asked at; failure what it said.
	asked   map[string]string
	failure map[string]*LaunchFailure
	trust   map[string]string // idle working done failed
	offer   map[string]bool
	offered map[string]bool
	fix     map[string]*m17Fix
	raw     map[string]bool // "What it said" unfolded
	// bar is the bar group's open card (m17_bar.go).
	bar *m17BarCard
	// barKeeps are this frame's dock and prompt box: a press on them keeps the bar's
	// card (BarCards.tsx · KEEPS), any other press closes it (m17_bar.go · m17BarPressedAway).
	barKeeps []ui.Element
	// face is where a bar face last stood, in stage coordinates (m17_bar.go).
	face     map[string]rect
	faceSeen map[string]bool
	// remoteLogs are the other machines' activity logs, by machine (m17_remote_hitl.go).
	remoteLogs map[string]*m17RemoteLog
	// shots are the workspace tiles' pictures of their pages (m17_tile_shot.go).
	shots map[string]*m17Shot
	// art is the activity log's browsers and notes (m17_artifacts.go).
	art m17Artifacts
	// proof is this machine's proof to the registry (m17_trust_row.go).
	proof m17TrustRow
	// remote is the devices stop's card of another machine's agent (m17_remote_pick.go).
	remote *m17RemotePick
	// blurred: the window is not in front (SetWindowFocused); fullSeen the reply in full
	// view already read (m17_hitl_bar.go); snoozeWake the snooze end a frame is asked for.
	blurred    bool
	fullSeen   string
	snoozeWake float64
}

type m17Fix struct{ state, raw string }

func (m *m17Cards) ensure() {
	if m.asked == nil {
		m.asked, m.failure, m.trust = map[string]string{}, map[string]*LaunchFailure{}, map[string]string{}
		m.offer, m.offered, m.fix, m.raw = map[string]bool{}, map[string]bool{}, map[string]*m17Fix{}, map[string]bool{}
		m.face, m.faceSeen = map[string]rect{}, map[string]bool{}
	}
}

// m17FailureOf is the card's launch failure: asked of its machine while it is
// not running, again when its state moves (RemotePickCard.tsx · useRemoteLaunch,
// as this machine's registry would say it).
func (s *Store) m17FailureOf(a FleetAgent) *LaunchFailure {
	s.m17.ensure()
	if a.Phase != "offline" {
		delete(s.m17.asked, a.ID)
		delete(s.m17.failure, a.ID)
		return nil
	}
	src, ok := s.src.(source.CardLaunch)
	if !ok {
		return nil
	}
	if s.m17.asked[a.ID] != a.Phase {
		s.m17.asked[a.ID] = a.Phase
		id := a.ID
		go func() {
			ctx, cancel := context.WithTimeout(s.ctx, 10*time.Second)
			defer cancel()
			raw, err := src.LaunchCheck(ctx, id)
			if err != nil {
				return
			}
			f := m17LaunchFailureOf(raw)
			s.update(func() { s.m17.ensure(); s.m17.failure[id] = f })
		}()
	}
	return s.m17.failure[a.ID]
}

// m17Refused is the refusal of an agent's last turn ("" when it was not refused).
// statusOf is an agent's state as the crew draws it (agent-rows.ts · phaseOf): a
// turn the model service refused is failed, not done — its last words say so.
func (s *Store) statusOf(a FleetAgent) string {
	if a.Phase == "offline" {
		if s.failedUnseen(a) {
			return "failed"
		}
	} else if s.m17Refused(a) != "" {
		return "failed"
	}
	return InkStatus(a.Phase)
}

func (s *Store) m17Refused(a FleetAgent) string {
	act := s.activityOf(a)
	if act == nil || (act.Phase != "replied" && act.Phase != "idle") {
		return ""
	}
	return turnFailureLine(*act)
}

// m17SimpleFix settles: a fix that is not working ends when the next turn starts (simple-fix.ts).
func (s *Store) m17SimpleFix(a FleetAgent) *m17Fix {
	s.m17.ensure()
	f := s.m17.fix[a.ID]
	if f != nil && f.state != "working" {
		if act := s.activityOf(a); act != nil && (act.Phase == "thinking" || act.Phase == "waiting") {
			delete(s.m17.fix, a.ID)
			return nil
		}
	}
	return f
}

func (s *Store) m17AskOffer(id string) bool {
	s.m17.ensure()
	src, ok := s.src.(source.SimpleMode)
	if !ok {
		return false
	}
	if !s.m17.offered[id] {
		s.m17.offered[id] = true
		go func() {
			ctx, cancel := context.WithTimeout(s.ctx, 10*time.Second)
			defer cancel()
			yes, err := src.SimpleOffer(ctx, id)
			if err == nil {
				s.update(func() { s.m17.offer[id] = yes })
			}
		}()
	}
	return s.m17.offer[id]
}

func (s *Store) m17PressSimple(id, raw string) {
	s.m17.ensure()
	if f := s.m17.fix[id]; f != nil && f.state == "working" {
		return
	}
	src, ok := s.src.(source.SimpleMode)
	if !ok {
		return
	}
	s.m17.fix[id] = &m17Fix{"working", raw}
	go func() {
		ctx, cancel := context.WithTimeout(s.ctx, 60*time.Second)
		defer cancel()
		ans, err := src.UseSimple(ctx, id)
		state := "failed"
		if err == nil {
			state = m17SimpleState(ans)
		}
		s.update(func() { s.m17.fix[id] = &m17Fix{state, raw} })
	}()
}

func (s *Store) m17PressTrust(id string, trust func(context.Context, string) (json.RawMessage, error)) {
	s.m17.ensure()
	s.m17.trust[id] = "working"
	go func() {
		ctx, cancel := context.WithTimeout(s.ctx, 30*time.Second)
		defer cancel()
		raw, err := trust(ctx, id)
		state := "failed"
		var f *LaunchFailure
		if err == nil {
			var ans struct {
				Outcome string          `json:"outcome"`
				Failure json.RawMessage `json:"failure"`
			}
			if json.Unmarshal(raw, &ans) == nil {
				state = m17TrustState(ans.Outcome)
				f = m17LaunchFailureOf(ans.Failure)
			}
		}
		s.update(func() {
			s.m17.trust[id] = state
			if err == nil {
				s.m17.failure[id] = f
			}
		})
	}()
}

// m17FailureView is AgentFailure: why, Trust this folder, the fix, its last lines.
// trust is the machine that answers it (nil: none, and no button).
func (s *Store) m17FailureView(c *ui.Context, k Ink, L func(float64) float32, w float32, f *LaunchFailure, agentID string, trust func(context.Context, string) (json.RawMessage, error)) {
	// agent-card.css · .ag-failure: its parts flush, each line at the latest's 16
	// (set at CSS's own breaks: a path's slash is not one, p4Lines).
	ui.Column(c).Width(w).Key("ag-failure").Label(f.Why).Children(func() {
		p4Lines(c, f.Why, ui.Span{Font: Mono, Size: L(11.5), Weight: 600, Color: k.Ink}, w, L(16), 0)
		if f.Kind == "folder-untrusted" && agentID != "" && trust != nil {
			state := s.m17.trust[agentID]
			if state == "" {
				state = "idle"
			}
			label := m17TrustLabel(state)
			b := m17FailureGo(c, k, L, label)
			if state == "working" || state == "done" {
				b.Opacity(0.6)
			} else {
				tapFeel(b.OnClick(func() { s.m17PressTrust(agentID, trust) }), k.Ink, k.R(L(6)))
			}
		}
		p4Lines(c, f.Fix, ui.Span{Font: Mono, Size: L(11.5), Color: k.InkSoft}, w, L(16), 0)
		if len(f.LastLines) > 0 {
			p4Lines(c, strings.Join(f.LastLines, "\n"), ui.Span{Font: Mono, Size: L(11.5), Color: k.InkSoft}, w, L(16), 0).Margin(L(4), 0, 0, 0)
		}
	})
}

func m17FailureGo(c *ui.Context, k Ink, L func(float64) float32, label string) ui.Element {
	return ui.Box(c).AlignSelf(ui.Start).Margin(L(4), 0, 0, 0).Padding(L(3), L(10)).Border(1, k.Ink).Radius(k.R(L(6))).Children(func() {
		// font: inherit — the latest's 11.5px on its 16px line, so the button is 24 tall at ×1.
		ui.Text(c, label).Font(Mono).FontSize(L(11.5)).LineHeight(16.0 / 11.5).TextColor(k.Ink).NoWrap()
	}).Key("ag-failure-go").Label(label)
}

// m17RefusedView is TurnRefusedView.
func (s *Store) m17RefusedView(c *ui.Context, k Ink, L func(float64) float32, w float32, id, raw string, offer bool, state string) {
	kind, words := s.m17Why(id, raw)
	fixable := m17Fixable(offer, kind, state)
	ui.Column(c).Width(w).Gap(L(2)).Key("ag-refused").Label(words).Children(func() {
		ui.Text(c, words).Font(Mono).FontSize(L(11.5)).FontWeight(600).LineHeight(1.39).TextColor(k.Ink).Wrap().MaxLines(3)
		if fixable {
			label := m17RefusedCopy["SIMPLE_GO"]
			if state == "working" {
				label = m17RefusedCopy["SIMPLE_WORKING"]
			}
			b := m17FailureGo(c, k, L, label)
			if state == "working" {
				b.Opacity(0.6)
			} else {
				tapFeel(b.OnClick(func() { s.m17PressSimple(id, raw) }), k.Ink, k.R(L(6)))
			}
			ui.Text(c, m17RefusedCopy["SIMPLE_WHY"]).Font(Mono).FontSize(L(10.5)).LineHeight(1.39).TextColor(k.InkSoft).Wrap().MaxLines(3)
		}
		switch state {
		case "failed":
			ui.Text(c, m17RefusedCopy["SIMPLE_FAILED"]).Font(Mono).FontSize(L(10.5)).TextColor(k.InkSoft).Wrap().Label("alert")
		case "done":
			ui.Text(c, m17RefusedCopy["SIMPLE_DONE"]).Font(Mono).FontSize(L(10.5)).TextColor(k.InkSoft).Wrap()
		case "saved":
			ui.Text(c, m17RefusedCopy["SIMPLE_SAVED"]).Font(Mono).FontSize(L(10.5)).TextColor(k.InkSoft).Wrap()
		}
		open := s.m17.raw[id]
		mark := "▸ "
		if open {
			mark = "▾ "
		}
		tapFeel(ui.Text(c, mark+m17RefusedCopy["DETAILS"]).Font(Mono).FontSize(L(10.5)).TextColor(k.Ink).Opacity(0.8).Margin(L(4), 0, 0, 0).
			Key("ag-failure-raw").Label(m17RefusedCopy["DETAILS"]).OnClick(func() { s.m17.raw[id] = !open }), k.Ink, 0)
		if open {
			ui.Text(c, raw).Font(Mono).FontSize(L(11)).TextColor(k.Ink).Opacity(0.8).Wrap().MaxLines(4)
		}
	})
}

// m17CardLatest draws the failure or the refusal where a card's latest goes
// (quick-reply.tsx · CardWords), and says whether it did.
func (s *Store) m17CardLatest(c *ui.Context, k Ink, L func(float64) float32, w float32, a FleetAgent) bool {
	if f := s.m17FailureOf(a); f != nil {
		var trust func(context.Context, string) (json.RawMessage, error)
		if src, ok := s.src.(source.CardLaunch); ok {
			trust = src.TrustFolder
		}
		s.m17FailureView(c, k, L, w, f, a.ID, trust)
		return true
	}
	fix := s.m17SimpleFix(a)
	refused := s.m17Refused(a)
	if refused == "" && (fix == nil || (fix.state != "working" && fix.state != "done")) {
		return false
	}
	raw, state := refused, "idle"
	if t := TurnViewOf(s.activityOf(a)); t.Latest != nil && t.Latest.Full != "" {
		raw = t.Latest.Full
	}
	if fix != nil {
		raw, state = fix.raw, fix.state
	}
	offer := s.m17AskOffer(a.ID) || fix != nil
	s.m17RefusedView(c, k, L, w, a.ID, raw, offer, state)
	return true
}
