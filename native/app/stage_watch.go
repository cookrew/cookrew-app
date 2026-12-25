package app

import (
	"context"
	"encoding/json"
	"strings"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// What an agent waits on (subagent-store.ts, monitor-store.ts,
// stage/MonitorsPanel.tsx, zoom/ink-status.ts · waitingWordOf): its
// subagents this turn and its live monitors, per card, as the desktop's
// terminal:subagents / terminal:monitors and the console's subagents /
// monitors events say them; the word under its face; and the panel the word
// opens while it watches.

// SubagentInfo is one child an agent's turn dealt (shared/subagents.ts).
type SubagentInfo struct {
	ID          string        `json:"id"`
	Type        string        `json:"type"`
	Description string        `json:"description"`
	Background  bool          `json:"background"`
	State       string        `json:"state"` // running done failed
	StartedAt   float64       `json:"startedAt"`
	LastAt      float64       `json:"lastAt"`
	Tokens      float64       `json:"tokens"`
	Latest      string        `json:"latest"`
	Workflow    *WorkflowInfo `json:"workflow,omitempty"`
}

type WorkflowInfo struct {
	Phases []string            `json:"phases"`
	Phase  *string             `json:"phase"`
	Agents []WorkflowAgentInfo `json:"agents"`
}

type WorkflowAgentInfo struct {
	ID     string  `json:"id"`
	Label  string  `json:"label"`
	Phase  string  `json:"phase"`
	State  string  `json:"state"`
	Tokens float64 `json:"tokens"`
	Latest string  `json:"latest"`
}

// MonitorInfo is a Monitor or a background Bash task (shared/monitors.ts).
type MonitorInfo struct {
	ID          string   `json:"id"`
	Kind        string   `json:"kind,omitempty"`
	Description string   `json:"description"`
	StartedAt   float64  `json:"startedAt"`
	TimeoutMs   *float64 `json:"timeoutMs"`
	Events      int      `json:"events"`
	LastEvent   *string  `json:"lastEvent"`
	LastAt      float64  `json:"lastAt"`
	Ended       *string  `json:"ended"`
}

// watchTries and watchRetry bound loadWatches' asking while the daemon starts.
var (
	watchTries = 30
	watchRetry = 2 * time.Second
)

type watches struct {
	subs map[string][]SubagentInfo
	mons map[string][]MonitorInfo
}

// loadWatches reads every card's lists once (the desktop; the console's stream opens with them).
func (s *Store) loadWatches(ctx context.Context) {
	w, ok := s.src.(source.Watches)
	if !ok {
		return
	}
	// The sweep announces a card only when its list moves: a list missed at
	// launch (the daemon still starting) would stay missed. Asked again until
	// both answer.
	var subs, mons json.RawMessage
	for try := 0; ; try++ {
		var serr, merr error
		subs, serr = w.Subagents(ctx)
		mons, merr = w.Monitors(ctx)
		if (serr == nil && merr == nil) || try >= watchTries {
			break
		}
		select {
		case <-ctx.Done():
			return
		case <-time.After(watchRetry):
		}
	}
	s.update(func() {
		if len(subs) > 0 {
			s.applyWatch(source.Change{Kind: source.SubagentsChanged, Payload: json.RawMessage(`{"lists":` + string(subs) + `}`)})
		}
		if len(mons) > 0 {
			s.applyWatch(source.Change{Kind: source.MonitorsChanged, Payload: json.RawMessage(`{"lists":` + string(mons) + `}`)})
		}
	})
}

// applyWatch takes one card's list ({terminalId, subagents|monitors}) or every card's ({lists}).
func (s *Store) applyWatch(c source.Change) {
	w := &s.deep.watch
	if w.subs == nil {
		w.subs, w.mons = map[string][]SubagentInfo{}, map[string][]MonitorInfo{}
	}
	var row struct {
		TerminalID string          `json:"terminalId"`
		Subagents  []SubagentInfo  `json:"subagents"`
		Monitors   []MonitorInfo   `json:"monitors"`
		Lists      json.RawMessage `json:"lists"`
	}
	if json.Unmarshal(c.Payload, &row) != nil {
		return
	}
	if c.Kind == source.SubagentsChanged {
		if len(row.Lists) > 0 {
			var all map[string][]SubagentInfo
			if json.Unmarshal(row.Lists, &all) == nil {
				w.subs = map[string][]SubagentInfo{}
				for id, l := range all {
					if len(l) > 0 {
						w.subs[id] = l
					}
				}
			}
		} else if row.TerminalID != "" {
			if len(row.Subagents) == 0 {
				delete(w.subs, row.TerminalID)
			} else {
				w.subs[row.TerminalID] = row.Subagents
			}
		}
		return
	}
	if len(row.Lists) > 0 {
		var all map[string][]MonitorInfo
		if json.Unmarshal(row.Lists, &all) == nil {
			w.mons = map[string][]MonitorInfo{}
			for id, l := range all {
				if len(l) > 0 {
					w.mons[id] = l
				}
			}
		}
	} else if row.TerminalID != "" {
		if len(row.Monitors) == 0 {
			delete(w.mons, row.TerminalID)
		} else {
			w.mons[row.TerminalID] = row.Monitors
		}
	}
}

func (s *Store) subsOf(id string) []SubagentInfo { return s.deep.watch.subs[id] }
func (s *Store) monsOf(id string) []MonitorInfo  { return s.deep.watch.mons[id] }

func runningCount(subs []SubagentInfo) int {
	n := 0
	for _, x := range subs {
		if x.State == "running" {
			n++
		}
	}
	return n
}

func delegatingWord(n int) string {
	if n == 1 {
		return "waiting for 1 subagent"
	}
	return "waiting for " + itoa(n) + " subagents"
}

func shellRunningWord(n int) string { return "shell running · " + itoa(n) }

func shellCount(tasks []MonitorInfo) int {
	n := 0
	for _, task := range tasks {
		if task.Kind == "shell" {
			n++
		}
	}
	return n
}

// waitingWordOf is the word under a face with background activity, and its tone. An agent the
// feed calls offline while a monitor, a shell or a subagent of its own still runs is not offline
// (owner 12-06, 12-18): it says what it is watching.
func waitingWordOf(status string, running, live, shells int, fallback string) (string, string) {
	switch status {
	case "working", "waiting", "failed":
		return fallback, status
	}
	var parts []string
	tone := "monitoring"
	// One kind says it its own way ("monitoring · 2"); with more than one, every count comes first
	// ("2 monitors · 1 shell"), never "monitoring · 2 · 1 shell" (owner 12-15: 修一下数字顺序).
	kinds := 0
	for _, n := range []int{running, live, shells} {
		if n > 0 {
			kinds++
		}
	}
	if running > 0 {
		parts = append(parts, delegatingWord(running))
		tone = "delegating"
	}
	if live > 0 {
		word := monitoringWord(live)
		if kinds > 1 {
			word = countWord(live, "monitor")
		}
		parts = append(parts, word)
	}
	if shells > 0 {
		word := shellRunningWord(shells)
		if kinds > 1 {
			word = countWord(shells, "shell")
		}
		parts = append(parts, word)
	}
	if len(parts) == 0 {
		return fallback, status
	}
	return strings.Join(parts, " · "), tone
}

func countWord(n int, noun string) string {
	if n != 1 {
		noun += "s"
	}
	return itoa(n) + " " + noun
}

// stateWord draws the head's word (stage/StageView.tsx · .zv-fv-state): while it
// watches, a button that opens what it is watching.
func (s *Store) stateWord(c *ui.Context, k Ink, a *FleetAgent, status string) {
	s.stateWordSized(c, k, a, status, 10.5)
}

// stateWordSized is stateWord at size (a phone's head sets it at the caption's 10).
func (s *Store) stateWordSized(c *ui.Context, k Ink, a *FleetAgent, status string, size float32) {
	if dir := s.shellFolder(a.ID); dir != "" {
		// A shell neither works nor rests: where it is says more.
		ui.Text(c, dir).Font(Mono).FontSize(size).LineHeight(1.2).TextColor(k.InkSoft).SingleLine().Shrink(1).MinWidth(0)
		return
	}
	word, tone := s.shownWord(a.ID, status, agentWord(*a, status))
	col := k.InkSoft
	switch tone {
	case "delegating":
		col = k.Ink
	case "monitoring":
		col = k.Watch
	}
	t := ui.Text(c, Caps(word)).Font(Mono).FontSize(size).LetterSpacing(size / 10).LineHeight(1.2).TextColor(col).NoWrap()
	if k.sorbet != nil {
		t.Font(k.Face).FontWeight(700).LetterSpacing(0).SingleLine().Shrink(1).MinWidth(0)
	}
	if tasks := s.monsOf(a.ID); len(tasks) > 0 {
		label := "What is it watching?"
		if shellCount(tasks) > 0 {
			label = watchLabel(tasks)
		}
		tapFeel(t.Key("fv-watch").Label(label).OnClick(func() { s.deep.watchOn = !s.deep.watchOn }), k.Ink, 0)
		// The deck's neighbours draw their own words; only the sheet in front owns the panel.
		if a.ID == s.full {
			s.deep.watchWord, s.deep.watchWordOK = t, true
		}
	}
}

// watchLabel is the panel's (and its word's) name: monitors only, or background activity once a
// shell runs among them.
func watchLabel(mons []MonitorInfo) string {
	if shellCount(mons) > 0 {
		return "Background activity"
	}
	return "Monitors"
}

// monitorsPanel is what the word opens: each live monitor, how long it has
// watched, its events and the newest, and its timeout (MonitorsPanel.tsx).
func (s *Store) monitorsPanel(c *ui.Context, k Ink, a *FleetAgent, w float32, activityBelowTools bool) {
	word, wordOK := s.deep.watchWord, s.deep.watchWordOK
	s.deep.watchWord, s.deep.watchWordOK = ui.Element{}, false
	mons := s.monsOf(a.ID)
	if !s.deep.watchOn || len(mons) == 0 {
		s.deep.watchOn = false
		return
	}
	if c.Shortcut(0, ui.KeyEscape) {
		s.deep.watchOn = false
		return
	}
	pw := min(420, w-28)
	top := float32(58)
	if activityBelowTools {
		top = 65
	}
	panel := ui.Column(c).Absolute().Top(top).Left(14).Width(pw).Padding(10, 12, 8, 12).Gap(8).Radius(k.R(12)).Background(k.Card).
		InsetShadow(0, 0, 0, 1, k.Hair2).Shadow(0, 14, 34, 0, k.shadow(k.Shadow)).ZIndex(6).Key("monitors").Label(watchLabel(mons)).OnClick(func() {}).Children(func() {
		s.watchPanelBody(c, k, a.ID, pw-24, func() { s.deep.watchOn = false })
	})
	// A press outside closes it (MonitorsPanel.tsx · onDown), and goes on to what is under the
	// pointer, as on the desktop. The word that opened it toggles it itself: it is asked first so
	// a press on it isn't read as outside (closed here, then reopened by its own click).
	if onWord := wordOK && word.PressedInside(); !onWord && panel.PressedOutside() {
		s.deep.watchOn = false
	}
}

// watchPanelBody is the panel's inside, iw wide: its heading and ×, each monitor and shell, the
// subagents it is also parked on, and what watching means. The full view's sheet and an ACTIVE
// block draw the same one.
func (s *Store) watchPanelBody(c *ui.Context, k Ink, id string, iw float32, close func()) {
	mons := s.monsOf(id)
	var parked []SubagentInfo
	for _, x := range s.subsOf(id) {
		if x.State == "running" {
			parked = append(parked, x)
		}
	}
	shells := shellCount(mons)
	monitorCount := len(mons) - shells
	heading := monitoringWord(monitorCount)
	if monitorCount == 0 {
		heading = shellRunningWord(shells)
	}
	now := float64(time.Now().UnixMilli())
	item := func(key, title, small, body string) {
		ui.Column(c).Width(iw).Padding(7, 9).Gap(2).Radius(k.R(8)).Background(k.Wash).Key(key).Children(func() {
			ui.Text(c, title).Font(k.face()).FontSize(12.5).FontWeight(600).LineHeight(1.3).TextColor(k.Ink).SingleLine()
			if small != "" {
				ui.Text(c, small).Font(Mono).FontSize(10).LetterSpacing(0.6).TextColor(k.Muted)
			}
			if body != "" {
				ui.Text(c, body).Font(Mono).FontSize(11.5).LineHeight(1.4).TextColor(k.InkSoft).Wrap().MaxLines(3).Margin(2, 0, 0, 0)
			}
		})
	}
	ui.Row(c).Width(iw).Gap(8).AlignItems(ui.Center).Children(func() {
		ui.Text(c, Caps(heading)).Font(Mono).FontSize(10).LetterSpacing(1.2).TextColor(k.Watch).Grow(1)
		tapFeel(ui.Box(c).Size(20, 20).Radius(k.R(10)).Border(1, k.Hair2).AlignItems(ui.Center).Justify(ui.Center).Children(func() {
			ui.Text(c, "×").Font(Mono).FontSize(13).TextColor(k.Muted)
		}).Key("monitors-close").Label("Close").OnClick(close), k.Ink, k.R(10))
	})
	ui.Scroll(c).Width(iw).MaxHeight(300).Children(func() {
		ui.Column(c).Width(iw).Gap(8).Children(func() {
			for _, m := range mons {
				if m.Kind == "shell" {
					continue
				}
				small := ageWords(now - m.StartedAt)
				if m.Events > 0 {
					small += " · " + itoa(m.Events) + " event"
					if m.Events != 1 {
						small += "s"
					}
				}
				if m.TimeoutMs != nil {
					if until := m.StartedAt + *m.TimeoutMs - now; until > 0 {
						small += " · ends in " + ageWords(until)
					}
				}
				body := "No event yet."
				if m.LastEvent != nil {
					body = *m.LastEvent
				}
				item("mon-"+m.ID, m.Description, small, body)
			}
			if monitorCount > 0 && shells > 0 {
				ui.Text(c, Caps(shellRunningWord(shells))).Font(Mono).FontSize(10).LetterSpacing(1.2).TextColor(k.Watch)
			}
			for _, task := range mons {
				if task.Kind == "shell" {
					item("shell-"+task.ID, task.Description, ageWords(now-task.StartedAt), "")
				}
			}
		})
	})
	if len(parked) > 0 {
		n := "Also parked on " + itoa(len(parked)) + " subagent"
		if len(parked) != 1 {
			n += "s"
		}
		ui.Text(c, n).Font(Mono).FontSize(10).LetterSpacing(0.6).TextColor(k.Muted)
		for _, x := range parked {
			body := x.Latest
			if body == "" {
				body = "Working."
			}
			item("parked-"+x.ID, x.Type, "", body)
		}
	}
	if monitorCount > 0 {
		ui.Text(c, "Watching: its events wake the agent. Nothing here acts on it.").Font(Mono).FontSize(10).LineHeight(1.3).TextColor(k.Muted)
	}
}
