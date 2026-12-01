package app

import (
	"strconv"
	"strings"

	"github.com/egoist/mygo/ui"
)

// The menus over the box: the menu the agent waits on (WaitChoices.tsx), who
// the words go to (WhoPicker.tsx) and the new agent's model and effort
// (NewAgentTune.tsx).

// waitBox is the agent's own menu, mirrored (wait-choices.css · .wc-box): its face, NEEDS YOU,
// the question, a row per option with its key, in a red frame, as wide as 520 at most.
func (s *Store) waitBox(c *ui.Context, k Ink, to, name string, row whoRow, v *waitView, pw float64) {
	ch := v.choice
	how, what := footWords(v)
	if s.pr.failed != "" {
		how = s.pr.failed
	}
	box := ui.Column(c).Width(float32(min(520, pw))).AlignSelf(ui.Start).Padding(8, 9, 6, 9).Gap(6).Radius(12).Background(k.Card).
		InsetShadow(0, 0, 0, 1.5, k.Wait).Shadow(0, 10, 28, 0, k.Shadow).Key("wait-box").Label(ch.Question)
	if v.sent != noneSent {
		box.Opacity(0.85)
	}
	box.Children(func() {
		ui.Row(c).Gap(8).Padding(0, 2).AlignItems(ui.Start).Children(func() {
			ui.Box(c).Size(22, 22).Margin(1, 0, 0, 0).Children(func() {
				Avatar(c, FaceOf(to, HarnessOf(row.Preset), "waiting", row.Orch, "small"), 22)
			})
			ui.Column(c).Gap(1).Grow(1).Shrink(1).MinWidth(0).Children(func() {
				ui.Row(c).Gap(4).Children(func() {
					ui.Text(c, name).Font(Mono).FontSize(9.5).LineHeight(1.3).TextColor(k.Wait)
					ui.Text(c, "NEEDS YOU").Font(Mono).FontSize(9.5).LineHeight(1.3).FontWeight(600).LetterSpacing(0.76).TextColor(k.Wait)
				})
				ui.Text(c, ch.Question).Font(Serif).FontSize(13).LineHeight(1.3).FontWeight(600).TextColor(k.Ink)
				ui.Text(c, subWords(ch)).Font(Mono).FontSize(10).LineHeight(1.4).TextColor(k.Muted)
			})
		})
		if ch.Steps != nil {
			ui.Row(c).Gap(8).AlignItems(ui.Center).Children(func() {
				step := func(glyph, label string, dir int) {
					ui.Text(c, glyph).Font(Mono).FontSize(13).TextColor(k.Ink).Padding(0, 6).Key("wait-" + label).Label(label).OnClick(func() {
						s.answerMenu(to, ch, map[string]any{"kind": "step", "dir": dir}, nil)
						delete(s.pr.answers, to)
					})
				}
				step("‹", "Previous question", -1)
				ui.Text(c, strconv.Itoa(ch.Steps.Done)+" of "+strconv.Itoa(ch.Steps.Total)+" answered").Font(Mono).FontSize(10).TextColor(k.InkSoft)
				step("›", "Next question", 1)
			})
		}
		ui.Scroll(c).MaxHeight(360).Children(func() {
			ui.Column(c).Gap(6).Children(func() {
				if a := ch.About; a != nil {
					if a.Title != nil {
						ui.Text(c, *a.Title).Font(Mono).FontSize(11).FontWeight(700).TextColor(k.Ink)
					}
					for _, n := range a.Notes {
						ui.Text(c, n).Font(Mono).FontSize(10).TextColor(k.InkSoft)
					}
					if a.Partial {
						ui.Text(c, "↑ top scrolled off").Font(Mono).FontSize(9).TextColor(k.Muted)
					}
					if len(a.Body) > 0 {
						ui.Text(c, strings.Join(a.Body, "\n")).Font(Mono).FontSize(11).TextColor(k.Ink).Padding(6, 8).Radius(6).
							Background(k.Paper2).Label("What the agent asks to do")
					}
				}
				for _, r := range ch.Review {
					ui.Column(c).Children(func() {
						ui.Text(c, r.Question).Font(Mono).FontSize(10).TextColor(k.InkSoft)
						ui.Text(c, r.Answer).Font(Mono).FontSize(11).TextColor(k.Ink)
					})
				}
				ui.Column(c).Gap(5).Children(func() {
					for i := range ch.Options {
						s.waitRow(c, k, to, v, i)
					}
				})
			})
		})
		ui.Row(c).Justify(ui.SpaceBetween).Padding(0, 2).Children(func() {
			ui.Text(c, Caps(how)).Font(Mono).FontSize(9).LineHeight(1.4).LetterSpacing(0.54).TextColor(k.Muted).Key("wait-how").Label(how)
			ui.Text(c, Caps(what)).Font(Mono).FontSize(9).LineHeight(1.4).LetterSpacing(0.54).TextColor(k.Muted)
		})
	})
}

// waitRow is one option (wait-choices.css · .wc-row): its key in a pill, its words, the Esc row's hint.
func (s *Store) waitRow(c *ui.Context, k Ink, to string, v *waitView, i int) {
	ch, o := v.choice, v.choice.Options[i]
	filled := v.sent == i
	mark := o.Key
	switch {
	case filled:
		mark = "✓"
	case o.Role == "submit":
		mark = "↵"
	}
	r := ui.Row(c).MinHeight(32).Padding(4, 9, 4, 6).Gap(9).AlignItems(ui.Center).Radius(9).Background(k.Paper2).Children(func() {
		ui.Box(c).MinWidth(22).Height(22).Padding(0, 4).Radius(6).Background(k.Hair).AlignItems(ui.Center).Justify(ui.Center).Children(func() {
			ui.Text(c, mark).Font(Mono).FontSize(11).FontWeight(600).LineHeight(1).TextColor(k.Ink)
		})
		ui.Column(c).Gap(1).Grow(1).Shrink(1).MinWidth(0).Children(func() {
			ui.Text(c, o.Label).Font(Sans).FontSize(12).LineHeight(1.3).TextColor(k.Ink)
			if o.Detail != nil {
				ui.Text(c, *o.Detail).Font(Sans).FontSize(10).TextColor(k.Muted)
			}
		})
		if o.Checked != nil {
			ui.Text(c, map[bool]string{true: "✓", false: ""}[*o.Checked]).Font(Mono).FontSize(12).TextColor(k.Seal).Width(14)
		}
		if isAt(ch.EscIndex, i) {
			ui.Text(c, "esc · then type").Font(Mono).FontSize(9.5).TextColor(k.Muted)
		}
		if o.Role == "type" {
			ui.Text(c, "type · the box ↓").Font(Mono).FontSize(9.5).TextColor(k.Muted)
		}
	}).Key("wait-row-" + strconv.Itoa(i)).Label(rowLabel(ch, i))
	switch {
	case filled:
		r.Background(k.Gold)
	case o.Role == "type":
		r.Background(ui.Transparent).Border(1, k.Muted).BorderStyle(ui.BorderDashed)
	case o.Role == "submit":
		r.Background(k.Gold)
	}
	if v.sent != noneSent {
		if !filled {
			r.Opacity(0.4)
		}
		return
	}
	if isAt(ch.Cursor, i) {
		r.InsetShadow(0, 0, 0, 1.5, k.Ink)
	}
	r.OnClick(func() {
		s.tapRow(to, i)
		if isAt(ch.EscIndex, i) || o.Role == "type" {
			s.pr.focus = true
		}
	})
}

// whoPicker is who the words go to: who waits on you, the most recent, a new agent on each harness.
func (s *Store) whoPicker(c *ui.Context, k Ink, to string, rows []whoRow, harness string, pw float64) {
	p := &s.pr
	first := usersInView(map[bool]string{true: "items", false: "agents"}[s.stop == StopArtifacts], 0, map[bool]string{true: "item", false: ""}[s.item != ""], s.item, s.promptArtifacts())
	waiting, recent := pickerRows(rows, to, first, 4, p.whoQuery)
	news := whoFilter(s.promptHarnesses(), p.whoQuery, func(h string) string { return h })
	keys := whoKeys(waiting, recent, news)
	current := newKey(harness)
	if to != "" {
		current = agentKey(to)
	}
	active := p.whoAt
	if !containsStr(keys, active) {
		active = whoStart(keys, current)
	}
	pick := func(key string) {
		if id, ok := strings.CutPrefix(key, "agent:"); ok {
			s.pickAgent(id)
		} else if h, ok := strings.CutPrefix(key, "new:"); ok {
			p.standIn = ""
			if viewed := s.promptViewed(rows); viewed != "" {
				s.letGo(viewed)
			}
			p.harness, p.who = h, false
		}
		s.pr.focus = true
	}
	recentTitle := "recent"
	if s.item != "" {
		recentTitle = "used it"
	}
	ui.Column(c).Width(300).Padding(8).Gap(6).Radius(12).Background(k.Card).InsetShadow(0, 0, 0, 1, k.Hair2).Shadow(0, 8, 24, 0, k.Shadow).
		Key("who-picker").Children(func() {
		find := ui.TextInputBase(c.Key("who-find"), &p.whoQuery).Placeholder("Send to…").Font(Mono).FontSize(12).TextColor(k.Ink).
			PlaceholderColor(k.Muted).Label("Send to").Padding(4, 6).Radius(6).Background(k.Paper2)
		find.OnTextKey(func(tk ui.TextKey) bool {
			switch tk.Key {
			case ui.KeyDown:
				p.whoAt = whoStep(keys, active, 1)
			case ui.KeyUp:
				p.whoAt = whoStep(keys, active, -1)
			case ui.KeyEnter:
				if active != "" {
					pick(active)
				}
			case ui.KeyEscape:
				p.who, p.focus = false, true
			default:
				return false
			}
			return true
		})
		if !p.whoFocused {
			p.whoFocused = true
			find.Focus()
		}
		group := func(title string, body func()) {
			ui.Text(c, Caps(title)).Font(Mono).FontSize(9).LetterSpacing(0.8).TextColor(k.Muted).Padding(4, 4, 0, 4)
			body()
		}
		row := func(key, label, sub string, face func()) {
			r := ui.Row(c).Height(32).Padding(0, 6).Gap(8).AlignItems(ui.Center).Radius(6).Children(func() {
				ui.Box(c).Size(24, 24).AlignItems(ui.Center).Justify(ui.Center).Children(face)
				ui.Text(c, label).Font(Mono).FontSize(12).FontWeight(700).TextColor(k.Ink).Grow(1).Shrink(1).NoWrap()
				ui.Text(c, sub).Font(Mono).FontSize(10).TextColor(k.Muted)
				if key == active {
					ui.Text(c, "⏎").Font(Mono).FontSize(11).TextColor(k.InkSoft)
				}
			}).Key("who-" + key).Label(label).OnClick(func() { pick(key) })
			if key == active {
				r.Background(k.Paper2)
			}
			if key == current {
				r.InsetShadow(0, 0, 0, 1, k.Ink)
			}
		}
		sub := map[string]string{"waiting": "needs you", "working": "working", "done": "done", "offline": "offline"}
		agentRow := func(a whoRow) {
			row(agentKey(a.ID), a.Name, sub[a.Status], func() { Avatar(c, FaceOf(a.ID, HarnessOf(a.Preset), a.Status, a.Orch, "small"), 22) })
		}
		ui.Scroll(c).MaxHeight(320).Children(func() {
			ui.Column(c).Gap(2).Children(func() {
				if len(waiting) > 0 {
					group("needs you", func() {
						for _, a := range waiting {
							agentRow(a)
						}
					})
				}
				if len(recent) > 0 {
					title := recentTitle
					if jsTrim(p.whoQuery) != "" {
						title = "agents"
					}
					group(title, func() {
						for _, a := range recent {
							agentRow(a)
						}
					})
				}
				if len(news) > 0 {
					group("new agent", func() {
						for _, h := range news {
							row(newKey(h), h, "", func() { newFace(c, h, 20) })
						}
					})
				}
				s.openNowRows(c, k, p.whoQuery, func() { p.who, p.focus = false, true })
			})
		})
		if len(keys) == 0 {
			ui.Text(c, "Nobody called “"+jsTrim(p.whoQuery)+"”").Font(Mono).FontSize(11).TextColor(k.Muted).Padding(4)
		}
	})
}

func containsStr(xs []string, x string) bool {
	for _, y := range xs {
		if y == x && x != "" {
			return true
		}
	}
	return false
}

// newTuneMenu is the new agent's model and effort: a pick keeps it open, so both knobs can be set.
func (s *Store) newTuneMenu(c *ui.Context, k Ink, harness string) {
	p := &s.pr
	offer, g := s.offerOf(harness), s.promptGateway()
	if offer == nil {
		return
	}
	if p.tunes == nil {
		p.tunes = map[string]LaunchTune{}
	}
	tune := offeredPick(p.tunes[harness], offer, g)
	merged := mergesGateway(offer, g)
	set := func(knob, value string) {
		next := withLaunchKnob(p.tunes[harness], knob, value)
		// The effort is kept across a model change where the new model takes it.
		if knob == "model" && next.Effort != "" && !containsStr(newTuneLevels(offer, g, value), next.Effort) {
			next.Effort = ""
		}
		p.tunes[harness], p.focus = next, true
	}
	item := func(knob, label string, on bool, do func()) {
		r := ui.Row(c).Height(26).Padding(0, 8).AlignItems(ui.Center).Radius(6).Children(func() {
			ui.Text(c, label).Font(Mono).FontSize(11).TextColor(k.Ink).NoWrap()
		}).Key("tune-" + knob + "-" + label).Label(label).OnClick(do)
		if on {
			r.Background(k.Paper2).InsetShadow(0, 0, 0, 1, k.Ink)
		}
	}
	family := func(t string) {
		ui.Text(c, t).Font(Mono).FontSize(9).LetterSpacing(0.8).TextColor(k.Muted).Padding(6, 4, 2, 4)
	}
	ui.Scroll(c).Width(280).MaxHeight(360).Padding(6).Radius(12).Background(k.Card).InsetShadow(0, 0, 0, 1, k.Hair2).
		Shadow(0, 8, 24, 0, k.Shadow).Key("tune-menu").Children(func() {
		ui.Column(c).Gap(1).Children(func() {
			if merged {
				family("MODEL")
				def := "default"
				if g.DefaultModel != "" {
					def = "default · " + shortRoute(g.DefaultModel)
				}
				item("model", def, tune.Model == "", func() { set("model", "") })
				for _, r := range newAgentRows(offer, g) {
					item("model", r.Label, tune.Model == r.Value, func() { set("model", r.Value) })
				}
			} else if len(offer.Model) > 0 {
				family("MODEL")
				item("model", "default", tune.Model == "", func() { set("model", "") })
				for _, m := range offer.Model {
					item("model", m, tune.Model == m, func() { set("model", m) })
				}
			}
			if levels := newTuneLevels(offer, g, tune.Model); len(levels) > 0 {
				family("EFFORT")
				item("effort", "default", tune.Effort == "", func() { set("effort", "") })
				for _, e := range levels {
					item("effort", e, tune.Effort == e, func() { set("effort", e) })
				}
			}
		})
	})
}
