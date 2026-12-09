package app

import (
	"encoding/json"
	"fmt"
	"sort"
	"strings"
	"time"

	"github.com/egoist/mygo/ui"
)

// The Agents stop's live agents as slips over the crew (owner 12-09, L65; demo rounds
// outputs/agents-reply-strips/demo12.html). An agent that works, waits on the owner or holds
// an unread reply leaves the crew and stands at the top as a slip, its face in the round left
// end: one whole line, in the order their turns began, oldest on top. Its prompt line names who
// sent it ("You:", or the agent that asked it with cookrew ask). A first press on its face opens
// the slip a little taller with the latest turn as a conversation, the sender on the right and
// the agent under it on the left; a second press goes to the agent's full view. Closing a done
// agent's slip is reading it (turn:seen): it goes idle and back to the crew, first in line.
// The crew under it holds only the resting and the offline, the most recently rested first.
var crewSlipsOn = true

// slipsOn is whether this store's Agents stop draws slips (tests of the old crew turn the switch off; crew_slips_main_test.go).
func (s *Store) slipsOn() bool { return crewSlipsOn || s.slips.force }

// crewSlips is the slips' state on the Store.
type crewSlips struct {
	// open is the agent whose slip a press on its face opened ("" none).
	open string
	// h is the slips' height last frame, the crew fits under it.
	h float64
	// asks is who last asked each agent (cable:signal ask; to → mark).
	asks map[string]askMark
	// force: a test's store draws slips while the old crew's tests run without them.
	force bool
}

// askMark is one cable:signal ask as the slips keep it: who asked, and when (epoch ms).
type askMark struct {
	from string
	at   float64
}

// slipAskWindow is how far before a turn's start an ask still counts as its prompt (ms):
// the signal is minted when the prompt is in the receiver's pane, the turn starts on it.
const slipAskWindow = 15000

// heardCableSignal keeps who asked whom (src/shared/cable-signal.ts · CableSignal).
func (s *Store) heardCableSignal(payload json.RawMessage) {
	var sig struct {
		From string  `json:"from"`
		To   string  `json:"to"`
		Kind string  `json:"kind"`
		At   float64 `json:"at"`
	}
	if json.Unmarshal(payload, &sig) != nil || sig.Kind != "ask" || sig.From == "" || sig.To == "" {
		return
	}
	if s.slips.asks == nil {
		s.slips.asks = map[string]askMark{}
	}
	s.slips.asks[sig.To] = askMark{from: sig.From, at: sig.At}
}

// slipLive is whether a stands as a slip: working, waiting, done or failed, or opened from the crew.
func (s *Store) slipLive(a FleetAgent) bool {
	switch s.statusOf(a) {
	case "working", "waiting", "done", "failed":
		return true
	}
	return a.ID == s.slips.open
}

// slipSince is when a's turn began (epoch ms on its machine), for the slips' order.
func (s *Store) slipSince(a FleetAgent) float64 {
	if act := s.activityOf(a); act != nil && act.TurnStartedAt != nil {
		return *act.TurnStartedAt
	}
	if a.PhaseSince != nil {
		return *a.PhaseSince
	}
	return 0
}

// slipSplit is the workspace's live agents in turn order, and a copy of it holding only the
// resting (most recently rested first) and then the offline, for the crew under the slips.
func (s *Store) slipSplit(ws *FleetWorkspace) ([]FleetAgent, *FleetWorkspace) {
	var live, idle, off []FleetAgent
	for _, a := range ws.Agents {
		switch {
		case s.slipLive(a):
			live = append(live, a)
		case a.Phase == "offline":
			off = append(off, a)
		default:
			idle = append(idle, a)
		}
	}
	sort.SliceStable(live, func(i, j int) bool { return s.slipSince(live[i]) < s.slipSince(live[j]) })
	since := func(a FleetAgent) float64 {
		if a.PhaseSince != nil {
			return *a.PhaseSince
		}
		return 0
	}
	recent := func(xs []FleetAgent) {
		sort.SliceStable(xs, func(i, j int) bool { return since(xs[i]) > since(xs[j]) })
	}
	recent(idle)
	recent(off)
	rest := *ws
	rest.Agents = append(idle, off...)
	return live, &rest
}

// slipFacePress is a press on a face, in a slip or in the crew: the first opens its slip,
// the second (on the slip already open) goes to its full view.
func (s *Store) slipFacePress(id string) {
	if s.slips.open == id {
		s.openFull(id)
		return
	}
	s.slipClose()
	s.slips.open = id
}

// slipClose closes the open slip; a done agent's is then read, and goes back to the crew.
func (s *Store) slipClose() {
	id := s.slips.open
	if id == "" {
		return
	}
	s.slips.open = ""
	if a := s.slipAgent(id); a != nil && s.statusOf(*a) == "done" {
		s.m17TurnSeen(id)
	}
}

func (s *Store) slipAgent(id string) *FleetAgent {
	if ws := s.openWorkspace(); ws != nil {
		for i := range ws.Agents {
			if ws.Agents[i].ID == id {
				return &ws.Agents[i]
			}
		}
	}
	return nil
}

// slipSender is who sent a's prompt in hand: the agent that asked it, or "" for the owner.
func (s *Store) slipSender(ws *FleetWorkspace, a FleetAgent) *FleetAgent {
	m, ok := s.slips.asks[a.ID]
	if !ok {
		return nil
	}
	if act := s.activityOf(a); act != nil && act.TurnStartedAt != nil && m.at < *act.TurnStartedAt-slipAskWindow {
		return nil // an ask of an earlier turn
	}
	for i := range ws.Agents {
		if ws.Agents[i].ID == m.from {
			return &ws.Agents[i]
		}
	}
	return nil
}

// slipRole is the role a's card holds: its name, and whether it is for this session only.
func (s *Store) slipRole(id string) (string, bool) {
	n := s.cardNode(id)
	switch {
	case n == nil:
	case n.SessionRole != nil:
		return n.SessionRole.Name, true
	case n.Role != nil:
		return *n.Role, false
	}
	return "", false
}

// slipAgo is a short age that fits the slip's round end: now, 4m, 5h, 9d.
func slipAgo(ms float64) string {
	if ms <= 0 {
		return ""
	}
	m := int(time.Since(time.UnixMilli(int64(ms))).Minutes())
	switch {
	case m < 1:
		return "now"
	case m < 60:
		return fmt.Sprintf("%dm", m)
	case m < 48*60:
		return fmt.Sprintf("%dh", m/60)
	}
	return fmt.Sprintf("%dd", m/(24*60))
}

var slipIn = ui.ElementTransition{Duration: 260 * time.Millisecond, Ease: ui.CubicBezier(0.2, 0.8, 0.2, 1), Colors: true,
	Enter: &ui.Motion{Y: -8, Opacity: 0}}

// crewSlipsDraw draws the live agents' slips at the top of the stop and returns the height
// they take (last frame's), which the crew under them keeps clear.
func (s *Store) crewSlipsDraw(c *ui.Context, k Ink, ws *FleetWorkspace, live []FleetAgent, w, h float64) float64 {
	if len(live) == 0 {
		s.slips.h = 0
		return 0
	}
	narrow := p6Narrow(w)
	// On a desk the crew's view tools (3 · 4 · 5, the screen) stand at the stage's top right: the slips start under them.
	side, top := 28.0, 56.0
	if narrow {
		side, top = 10, 6
	}
	room := w - s.crewLeft - 2*side
	width := min(room, 1040)
	x := s.crewLeft + side + (room-width)/2
	maxH := (h - s.crewTop) * 0.7
	if s.slips.open != "" {
		// A press anywhere else only closes the open slip (ShelfCard.tsx · useOutsidePress).
		ui.Box(c).Absolute().Left(0).Top(0).Size(f32(w), f32(h)).ZIndex(40).Key("slip-outside").OnClick(s.slipClose)
	}
	col := At(ui.Scroll(c.Key("crew-slips")).Width(f32(width)).MaxHeight(f32(maxH)).ZIndex(41).Children(func() {
		ui.Column(c).Width(f32(width)).Gap(10).Padding(4, 0, 14, 0).Children(func() {
			for _, a := range live {
				s.slip(c, k, ws, a, f32(width), narrow)
			}
		})
	}), x, s.crewTop+top)
	if b := col.Bounds(); b.H > 0 {
		s.slips.h = float64(b.H) + top
	}
	// The ages under the faces move on.
	c.After(30 * time.Second)
	return s.slips.h
}

// slip is one live agent's slip: its face in the round left end, its words, a round right end.
func (s *Store) slip(c *ui.Context, k Ink, ws *FleetWorkspace, a FleetAgent, width float32, narrow bool) {
	status := s.statusOf(a)
	open := s.slips.open == a.ID
	end := float32(76)
	if narrow {
		end = 60
	}
	face := end - 10
	inked := s.faceStatus(a.ID, status)
	word, tone := s.shownWord(a.ID, status, StatusWord(status))
	col, weight := stateColor(k, status)
	col = toneColor(k, tone, col)
	turn := TurnViewOf(s.activityOf(a))
	row := ui.Row(c.Key("slip-"+a.ID)).Width(width).MinHeight(end).Radius(k.R(end/2)).Background(k.Card).
		Shadow(0, 6, 18, 0, k.shadow(k.Shadow)).Transition(slipIn)
	if open {
		row = row.AlignItems(ui.Start).InsetShadow(0, 0, 0, 1, k.Hair2)
	} else {
		row = row.AlignItems(ui.Center)
	}
	row.Children(func() {
		// The face, round in the slip's round end; its press opens, its second the full view.
		ui.Box(c).Size(end, end).AlignItems(ui.Center).Justify(ui.Center).Children(func() {
			fb := ui.Box(c).Size(face, face).Radius(k.FaceR(face/2)).Background(k.Paper).Shadow(0, 2, 8, 0, k.shadow(k.Shadow)).Children(func() {
				s.avatarLive(c, FaceOf(a.ID, a.Harness, inked, a.Orch, weightFor(face)), face, inked, s.p6FaceNow())
				s.faceMarks(c, k, a.ID, status, face, weightFor(face))
			}).Key("slip-face-" + a.ID).Label(a.Name + ", " + word).OnClick(func() { s.slipFacePress(a.ID) })
			if s.agentTakesDrops(fb, a.ID, a.Name) {
				fb.Border(2, k.Gold)
			}
			s.cardMenuPress(fb, a.ID)
		})
		ui.Column(c).Grow(1).Shrink(1).MinWidth(0).Padding(10, 6, 10, 4).Gap(3).Children(func() {
			s.slipHead(c, k, a, word, col, weight, turn)
			if open {
				s.slipOpenBody(c, k, ws, a, status, turn, width-2*end, narrow)
			} else {
				s.slipLines(c, k, ws, a, status, turn)
			}
		})
		ui.Box(c).Size(end, end).AlignItems(ui.Center).Justify(ui.Center).Children(func() {
			s.slipKnob(c, k, a, status, open, end, turn)
		})
	})
}

// slipHead is the slip's first line: its name, its role, its state and how long it has been in it.
func (s *Store) slipHead(c *ui.Context, k Ink, a FleetAgent, word string, col ui.Color, weight int, turn TurnView) {
	ui.Row(c).Gap(8).AlignItems(ui.Center).Children(func() {
		ui.Text(c, a.Name).Font(k.face()).FontSize(15).FontWeight(600).TextColor(k.Ink).SingleLine().Shrink(1)
		if role, dashed := s.slipRole(a.ID); role != "" {
			b := ui.Row(c).Padding(0, 6).Radius(k.R(999)).Background(k.Paper).Border(1, k.SealText)
			if dashed {
				b.BorderStyle(ui.BorderDashed)
			}
			b.Children(func() {
				ui.Text(c, Caps(role)).Font(Mono).FontSize(9.5).LetterSpacing(0.8).TextColor(k.SealText).NoWrap()
			})
		}
		ui.Text(c, word).Font(Mono).FontSize(11).FontWeight(weight).TextColor(col).NoWrap()
		if ago := slipAgo(s.slipSince(a)); ago != "" {
			ui.Text(c, ago).Font(Mono).FontSize(11).TextColor(k.Muted).NoWrap()
		}
	})
}

// slipPrompt is the prompt in hand and who sent it.
func (s *Store) slipPrompt(ws *FleetWorkspace, a FleetAgent, turn TurnView) (string, *FleetAgent) {
	text := ""
	switch {
	case turn.Ask != nil:
		text = *turn.Ask
	case a.Task != nil:
		text = *a.Task
	}
	return strings.Join(strings.Fields(text), " "), s.slipSender(ws, a)
}

// slipLines is a closed slip's words: "[sender]: prompt", then what it does, asks or said.
func (s *Store) slipLines(c *ui.Context, k Ink, ws *FleetWorkspace, a FleetAgent, status string, turn TurnView) {
	if text, from := s.slipPrompt(ws, a, turn); text != "" {
		ui.Row(c).Gap(6).AlignItems(ui.Center).Children(func() {
			s.slipSenderMark(c, k, from, 18)
			ui.Text(c, text).FontSize(13.5).TextColor(k.Ink).SingleLine().Shrink(1)
		})
	}
	switch status {
	case "working":
		if n := len(turn.Tools); n > 0 {
			ui.Text(c, "›_ "+turn.Tools[n-1]).Font(Mono).FontSize(12).TextColor(k.InkSoft).SingleLine()
		} else if turn.Latest != nil && turn.Latest.Text != "" {
			ui.Text(c, turn.Latest.Text).Font(Mono).FontSize(12).TextColor(k.InkSoft).SingleLine()
		}
	case "waiting":
		if turn.Latest != nil {
			ui.Text(c, turn.Latest.Text).FontSize(13.5).TextColor(k.Wait).MaxLines(2)
		}
	default:
		if said := slipSaid(a, turn); said != "" {
			ui.Text(c, said).FontSize(13.5).TextColor(k.Ink).MaxLines(2)
		}
	}
}

// slipSaid is the reply a turn ended on.
func slipSaid(a FleetAgent, turn TurnView) string {
	switch {
	case turn.Latest != nil && turn.Latest.Full != "":
		return strings.TrimSpace(turn.Latest.Full)
	case turn.Latest != nil:
		return strings.TrimSpace(turn.Latest.Text)
	case a.Reply != nil:
		return strings.TrimSpace(*a.Reply)
	}
	return ""
}

// slipSenderMark is who sent a prompt: the asking agent's face and name, or You.
func (s *Store) slipSenderMark(c *ui.Context, k Ink, from *FleetAgent, d float32) {
	ui.Row(c).Gap(5).AlignItems(ui.Center).Children(func() {
		if from == nil {
			ui.Text(c, "You:").Font(Mono).FontSize(12.5).FontWeight(600).TextColor(k.SealText).NoWrap()
			return
		}
		ui.Box(c).Size(d, d).Radius(k.FaceR(d / 2)).Background(k.Paper).Children(func() {
			s.inkFace(c, FaceOf(from.ID, from.Harness, s.statusOf(*from), from.Orch, weightFor(d)), d, s.statusOf(*from))
		})
		ui.Text(c, from.Name+":").Font(Mono).FontSize(12.5).FontWeight(600).TextColor(k.Ink).NoWrap()
	})
}

// slipOpenBody is an open slip: the latest turn as a conversation — the sender's prompt on the
// right, the agent's work, question or reply under it on the left, what is queued after it —
// then its pages and its reply box.
func (s *Store) slipOpenBody(c *ui.Context, k Ink, ws *FleetWorkspace, a FleetAgent, status string, turn TurnView, room float32, narrow bool) {
	bubbleW := room * 0.82
	text, from := s.slipPrompt(ws, a, turn)
	ui.Column(c).Gap(8).Padding(6, 0, 4, 0).Children(func() {
		if text != "" {
			s.slipAsked(c, k, from, text, bubbleW, false)
		}
		var body func()
		switch status {
		case "working":
			line := ""
			if n := len(turn.Tools); n > 0 {
				line = "›_ " + turn.Tools[n-1]
			} else if turn.Latest != nil {
				line = turn.Latest.Text
			}
			if line != "" {
				body = func() { ui.Text(c, line).Font(Mono).FontSize(12).TextColor(k.InkSoft).SingleLine() }
			}
		case "waiting":
			if turn.Latest != nil {
				q := turn.Latest.Text
				body = func() { ui.Text(c, q).FontSize(13.5).FontWeight(600).TextColor(k.Wait).Wrap() }
			}
		default:
			if said := slipSaid(a, turn); said != "" {
				body = func() { ui.Text(c, said).FontSize(13.5).TextColor(k.Ink).Wrap().MaxLines(14) }
			}
		}
		if body != nil {
			ui.Row(c).Children(func() {
				ui.Column(c).MaxWidth(bubbleW).Padding(6, 11).Radius(k.R(14)).Background(k.Paper).InsetShadow(0, 0, 0, 1, k.Hair2).Children(body)
			})
		}
		// Typed in its box while it works: it goes in when this turn ends.
		if turn.PendingInput != nil && strings.TrimSpace(*turn.PendingInput) != "" {
			s.slipAsked(c, k, nil, strings.TrimSpace(*turn.PendingInput), bubbleW, true)
		}
	})
	if thumbs := s.p4AgentThumbs(a); len(thumbs) > 0 {
		one := func(v float64) float32 { return float32(v) }
		ui.Row(c).Gap(9).Margin(4, 0, 0, 0).Children(func() {
			for _, it := range thumbs[:min(3, len(thumbs))] {
				tint := ParseColor(it.Tint)
				if it.Tint == "" {
					tint = k.tintFill(it.ID)
				}
				id := it.ID
				p4SmallPage(c, k, one, it, tint).Label("Open " + it.Kind + ": " + it.Title).Tooltip(it.Title).OnClick(func() { s.openItem(id) })
			}
		})
	}
	wide := float64(min(room-12, 620))
	ui.Box(c).Size(f32(wide), 30).Margin(8, 0, 4, 0).Children(func() {
		s.replyBox(c, k, a, func(v float64) float32 { return float32(v) }, wide, 0, 0)
	})
}

// slipAsked is a prompt on the right of an open slip: the bubble, its sender's face beside it,
// the sender's name over it; queued ones dimmed, marked as waiting their turn.
func (s *Store) slipAsked(c *ui.Context, k Ink, from *FleetAgent, text string, maxW float32, queued bool) {
	name := "You"
	if from != nil {
		name = from.Name
	}
	row := ui.Row(c).Justify(ui.End).Gap(7).AlignItems(ui.End)
	if queued {
		row = row.Opacity(0.6)
	}
	row.Children(func() {
		ui.Column(c).AlignItems(ui.End).Gap(2).Children(func() {
			ui.Text(c, name).Font(Mono).FontSize(10.5).TextColor(k.Muted).NoWrap()
			ui.Row(c).MaxWidth(maxW).Gap(6).Padding(6, 11).Radius(k.R(14)).Background(k.Paper2).AlignItems(ui.Center).Children(func() {
				if queued {
					ui.Text(c, "QUEUED").Font(Mono).FontSize(9.5).LetterSpacing(0.8).TextColor(k.Muted).NoWrap()
				}
				ui.Text(c, text).FontSize(13.5).TextColor(k.Ink).Wrap().Shrink(1)
			})
		})
		d := float32(24)
		ui.Box(c).Size(d, d).Radius(k.FaceR(d / 2)).Background(k.SealFill).AlignItems(ui.Center).Justify(ui.Center).Children(func() {
			if from == nil {
				ui.Text(c, "Y").Font(Mono).FontSize(11).FontWeight(700).TextColor(k.OnSeal)
				return
			}
			s.inkFace(c, FaceOf(from.ID, from.Harness, s.statusOf(*from), from.Orch, weightFor(d)), d, s.statusOf(*from))
		})
	})
}

// slipKnob is the slip's round right end: how long it works, that it needs the owner, the
// reply to read; on an open slip what closes it (✓ reads a done one).
func (s *Store) slipKnob(c *ui.Context, k Ink, a FleetAgent, status string, open bool, end float32, turn TurnView) {
	d := end - 22
	glyph, color, size, label := "", k.InkSoft, float32(12), ""
	switch {
	case open && status == "done":
		glyph, color, size, label = "✓", k.Moss, 18, "Read, and let it rest"
	case open:
		glyph, color, size, label = "×", k.InkSoft, 18, "Close"
	case status == "waiting":
		glyph, color, size, label = "!", k.Wait, 20, a.Name+" needs you"
	case status == "done" || status == "failed":
		glyph, color, size, label = "Read", k.Moss, 11, "Read "+a.Name+"'s reply"
	default:
		glyph, label = slipAgo(s.slipSince(a)), a.Name+" is working"
		if glyph == "" {
			glyph, size = "…", 16
		}
	}
	knob := ui.Box(c).Size(d, d).Radius(k.FaceR(d/2)).InsetShadow(0, 0, 0, 1.5, k.Hair2).AlignItems(ui.Center).Justify(ui.Center).
		Key("slip-knob-" + a.ID).Label(label).Children(func() {
		ui.Text(c, glyph).Font(Mono).FontSize(size).FontWeight(600).TextColor(color).NoWrap()
	})
	switch {
	case open:
		knob.OnClick(s.slipClose)
	case status == "done" || status == "failed" || status == "waiting":
		knob.OnClick(func() { s.slipFacePress(a.ID) })
	}
}
