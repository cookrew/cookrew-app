package app

import (
	"strconv"
	"strings"
	"time"

	"github.com/egoist/mygo/ui"
)

// The menus over the box: the menu the agent waits on (WaitChoices.tsx), who
// the words go to (WhoPicker.tsx) and the new agent's model and effort
// (NewAgentTune.tsx).

// THE MENU COMES AND GOES (wait-choices.css · wc-in, wc-out), where it used to pop in whole and
// vanish in one frame: it rises 6 into place from nothing over 160 ms as the agent starts waiting
// (waitBoxIn); once it is answered (the filled row read first) or the agent goes on, the menu last
// shown stays where it stood and sinks 4 as it fades over 160 ms, easing in (waitBoxOut), taking
// no taps. Only the coming and the going move: a new question in the same box takes its size at
// once (Colors, which the box never changes, stands in for "nothing else").
//
// The going is the box's own, not an ElementTransition's Exit: the column it stands in is held by
// its foot, so an Exit's copy, which takes no room, would fall with the column's top behind the box.
var (
	waitBoxIn = ui.ElementTransition{Duration: 160 * time.Millisecond, Ease: ui.CubicBezier(0.2, 0.8, 0.2, 1), Colors: true,
		Enter: &ui.Motion{Y: 6, Opacity: 0}}
	waitBoxOut = ui.Animation{Duration: 160 * time.Millisecond, Ease: ui.CubicBezier(0.42, 0, 1, 1)}
)

// waitShown is the menu the box last showed, kept for its going (waitOver).
type waitShown struct {
	to, name string
	row      whoRow
	v        *waitView
}

// waitOver is what stands over the box for to: the menu it waits on, else the one last shown on
// its way out, else nothing (a place held, steady.go).
func (s *Store) waitOver(c *ui.Context, k Ink, to, name string, row whoRow, pw float64) {
	p := &s.pr
	if v := s.waitViewOf(to); v != nil {
		p.waitShown = &waitShown{to, name, row, v}
		s.waitBox(c, k, to, name, row, v, pw, false)
		return
	}
	if g := p.waitShown; g != nil && g.to == to {
		if s.waitBox(c, k, g.to, g.name, g.row, g.v, pw, true) {
			p.waitShown = nil
		}
		return
	}
	p.waitShown = nil
	steadyGap(c)
}

// waitBox is the agent's own menu, mirrored (wait-choices.css · .wc-box): its face, NEEDS YOU,
// the question, a row per option with its key, in a red frame, as wide as 520 at most. Leaving,
// it fades out (waitBoxOut) and takes no taps; it reports whether it is gone.
func (s *Store) waitBox(c *ui.Context, k Ink, to, name string, row whoRow, v *waitView, pw float64, leaving bool) bool {
	ch := v.choice
	how, what := footWords(v)
	if failed := s.failedNow(); failed != "" {
		how = failed
	}
	// .wc-box sits 10 over the prompt's top (bottom: calc(100% + 10px)); this column's foot is 8,
	// and the box's own content runs a pixel tall (MyGo's line boxes), so it starts 3 down.
	// On a phone the box is the row less the pill (prompt_box.go): the menu takes the pill's width too,
	// as wide as the bar, where at the box's width every option wrapped to three or four lines.
	lead := s.pr.overLead
	box := ui.Column(c.Key("wait-box")).Width(min(520, float32(pw)+lead)).AlignSelf(ui.Start).Margin(0, 0, 3, -lead).Padding(8, 9, 6, 9).Gap(6).Radius(k.R(12)).Background(k.Card).
		InsetShadow(0, 0, 0, 1.5, k.Wait).Shadow(0, 10, 28, 0, k.shadow(k.Shadow)).Label(ch.Question).Transition(waitBoxIn)
	if k.sorbet != nil {
		box.Radius(k.R(22)).Padding(12).Gap(9)
	}
	opacity := float32(1)
	if v.sent != noneSent {
		opacity = 0.85
	}
	target := float32(0)
	if leaving {
		target = 1
	}
	out := box.AnimateTo("wc-out", target, waitBoxOut)
	if out > 0 {
		box.Opacity(opacity*(1-out)).Translate(0, 4*out).HitTest(p6NoHit)
	} else if opacity < 1 {
		box.Opacity(opacity)
	}
	gone := leaving && out >= 1
	if gone {
		c.AnimationFrame() // the next frame builds the column without it
	}
	box.Children(func() {
		ui.Row(c).Gap(8).Padding(0, 2).AlignItems(ui.Start).Children(func() {
			ui.Box(c).Size(22, 22).Margin(1, 0, 0, 0).Children(func() {
				s.inkFace(c, FaceOf(to, HarnessOf(row.Preset), "waiting", row.Orch, "small"), 22, "waiting")
			})
			ui.Column(c).Gap(1).Grow(1).Shrink(1).MinWidth(0).Children(func() {
				ui.Row(c).Gap(4).Children(func() {
					ui.Text(c, name).Font(Mono).FontSize(9.5).LineHeight(1.3).TextColor(k.Wait)
					ui.Text(c, "NEEDS YOU").Font(Mono).FontSize(9.5).LineHeight(1.3).FontWeight(600).LetterSpacing(0.76).TextColor(k.Wait)
				})
				if k.sorbet != nil {
					agentMetaLine(c, k, s.agentMeta(k, to, row.Preset))
				}
				question := ui.Text(c, ch.Question).Font(k.face()).FontSize(13).LineHeight(1.3).FontWeight(600).TextColor(k.Ink)
				if k.sorbet != nil {
					question.FontSize(sorbetTitle).FontWeight(800)
				}
				ui.Text(c, subWords(ch)).Font(Mono).FontSize(10).LineHeight(1.4).TextColor(k.Muted)
			})
		})
		if ch.Steps != nil {
			ui.Row(c).Gap(8).AlignItems(ui.Center).Children(func() {
				step := func(glyph, label string, dir int) {
					tapFeel(ui.Text(c, glyph).Font(Mono).FontSize(13).TextColor(k.Ink).Padding(0, 6).Key("wait-"+label).Label(label).OnClick(func() {
						if leaving {
							return
						}
						s.answerMenu(to, ch, map[string]any{"kind": "step", "dir": dir}, nil)
						delete(s.pr.answers, to)
					}), k.Ink, 0)
				}
				step("‹", "Previous question", -1)
				ui.Text(c, strconv.Itoa(ch.Steps.Done)+" of "+strconv.Itoa(ch.Steps.Total)+" answered").Font(Mono).FontSize(10).TextColor(k.InkSoft)
				step("›", "Next question", 1)
			})
		}
		ui.Scroll(c).MaxHeight(360).Children(func() {
			ui.Column(c).Gap(6).Children(func() {
				if ch.About != nil {
					waitAbout(c, k, ch.About)
				}
				for _, r := range ch.Review {
					ui.Column(c).Children(func() {
						ui.Text(c, r.Question).Font(Mono).FontSize(10).TextColor(k.InkSoft)
						ui.Text(c, r.Answer).Font(Mono).FontSize(11).TextColor(k.Ink)
					})
				}
				ui.Column(c).Gap(5).Children(func() {
					for i := range ch.Options {
						s.waitRow(c, k, to, v, i, leaving)
					}
				})
			})
		})
		ui.Row(c).Justify(ui.SpaceBetween).Padding(0, 2).Children(func() {
			ui.Text(c, Caps(how)).Font(Mono).FontSize(9).LineHeight(1.4).LetterSpacing(0.54).TextColor(k.Muted).Key("wait-how").Label(how)
			ui.Text(c, Caps(what)).Font(Mono).FontSize(9).LineHeight(1.4).LetterSpacing(0.54).TextColor(k.Muted)
		})
	})
	return gone
}

// waitAbout is what a permission asks to do: its title, why it asks, and what would run or change.
func waitAbout(c *ui.Context, k Ink, a *WaitAbout) {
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
		ui.Text(c, strings.Join(a.Body, "\n")).Font(Mono).FontSize(11).TextColor(k.Ink).Padding(6, 8).Radius(k.R(6)).
			Background(k.Paper2).Label("What the agent asks to do")
	}
}

// waitRow is one option (wait-choices.css · .wc-row) on this machine's own
// menu: its look (waitRowLook) and the tap that answers it here.
func (s *Store) waitRow(c *ui.Context, k Ink, to string, v *waitView, i int, leaving bool) {
	r := waitRowLook(c, k, func(v float64) float32 { return float32(v) }, v, i, false)
	if v.sent != noneSent || leaving {
		return
	}
	ch, o := v.choice, v.choice.Options[i]
	tapFeel(r.OnClick(func() {
		s.tapRow(to, i)
		if isAt(ch.EscIndex, i) || o.Role == "type" {
			s.pr.focus = true
		}
	}), k.Ink, k.R(9))
}

// waitRowLook is one option as wait-choices.css draws it, at scale L (1 on
// this machine's box; another machine's card draws its menu at the card's):
// its key in a pill, its words, the Esc row's hint; filled once sent.
//
// small is .wc-rows.small (a bar card's menu): 28 at least, its words 11.5.
func waitRowLook(c *ui.Context, k Ink, L func(float64) float32, v *waitView, i int, small bool) ui.Element {
	minH, size := L(32), L(12)
	if small {
		minH, size = L(28), L(11.5)
	} else if k.sorbet != nil {
		minH, size = L(sorbetActionH), L(14)
	}
	ch, o := v.choice, v.choice.Options[i]
	filled := v.sent == i
	mark := o.Key
	ink, muted := k.inkOn(filled || o.Role == "submit"), k.Muted
	if k.sorbet != nil && (filled || o.Role == "submit") {
		muted = k.OnGold.Alpha(0.75)
	}
	switch {
	case filled:
		mark = "✓"
	case o.Role == "submit":
		mark = "↵"
	}
	// .wc-row: a hairline ring over the second paper, the cursor's ring replacing it.
	r := ui.Row(c).MinHeight(minH).Padding(L(4), L(9), L(4), L(6)).Gap(L(9)).AlignItems(ui.Center).Radius(k.R(L(9))).Background(k.Paper2)
	// A ring at a scale above 1 is a path: a 1 CSS px line at 1.4 is one strong
	// pixel and two faint in Chrome, two whole ones from an inset fill.
	big := L(1) > 1.01
	if !big {
		r = r.InsetShadow(0, 0, 0, L(1), k.Hair2)
	}
	r = r.Children(func() {
		ui.Box(c).MinWidth(L(22)).Height(L(22)).Padding(0, L(4)).Radius(k.R(L(6))).Background(k.Hair).AlignItems(ui.Center).Justify(ui.Center).Children(func() {
			key := ui.Text(c, mark).Font(Mono).FontSize(L(11)).FontWeight(600).LineHeight(1).TextColor(k.Ink)
			if L(1) > 1 {
				// JetBrains Mono at a card's scale: its box at a fraction, set where Chrome sets it.
				p4Snap(c, key, p4SnapPhase, p4SnapLift)
			}
		})
		ui.Column(c).Gap(L(1)).Grow(1).Shrink(1).MinWidth(0).Children(func() {
			var label ui.Element
			if big {
				// At a card's scale the lines fall on fractional pixels: set each where Chrome does.
				label = p4GridLines(c, o.Label, ui.Span{Font: Sans, Size: size, Color: ink}, size*1.3, 0)
			} else {
				label = ui.Text(c, o.Label).Font(Sans).FontSize(size).LineHeight(1.3).TextColor(ink)
				if k.sorbet != nil {
					label.Font(k.Face).FontWeight(600)
				}
			}
			if small {
				label = p1BodyLift(label, size, size*1.3) // Inter at 11.5 in a bar card: Chrome's row, by rule
			}
			if o.Detail != nil {
				ui.Text(c, *o.Detail).Font(Sans).FontSize(L(10)).TextColor(muted)
			}
		})
		if o.Checked != nil {
			ui.Text(c, map[bool]string{true: "✓", false: ""}[*o.Checked]).Font(Mono).FontSize(L(12)).TextColor(k.Seal).Width(L(14))
		}
		if isAt(ch.EscIndex, i) {
			esc := ui.Text(c, "esc · then type").Font(Mono).FontSize(L(9.5)).TextColor(k.Muted)
			if small {
				esc.Translate(0, -1)
			} else if big {
				p4Snap(c, esc, p4SnapPhase, p4SnapLift)
			}
		}
		if o.Role == "type" {
			ui.Text(c, "type · the box ↓").Font(Mono).FontSize(L(9.5)).TextColor(k.Muted)
		}
	}).Key("wait-row-" + strconv.Itoa(i)).Label(rowLabel(ch, i))
	switch {
	case filled:
		r.Background(k.Gold)
	case o.Role == "type":
		r.Background(ui.Transparent).Border(L(1), k.Muted).BorderStyle(ui.BorderDashed)
	case o.Role == "submit":
		r.Background(k.Gold)
	}
	if v.sent != noneSent {
		if !filled {
			r.Opacity(0.4)
		}
		return r
	}
	if big {
		ring, deep := k.Hair2, L(1)
		if isAt(ch.Cursor, i) {
			ring, deep = k.Ink, L(1.5)
		}
		return p4RingBelow(r, L(9), deep, ring)
	}
	if isAt(ch.Cursor, i) {
		r.InsetShadow(0, 0, 0, L(1.5), k.Ink)
	}
	return r
}

func (s *Store) whoPicker(c *ui.Context, k Ink, to string, rows []whoRow, harness string, pw float64) {
	p := &s.pr
	first := usersInView(map[bool]string{true: "items", false: "agents"}[s.stop == StopArtifacts], 0, map[bool]string{true: "item", false: ""}[s.promptItem() != ""], s.promptItem(), s.promptArtifacts())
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
	if s.promptItem() != "" {
		recentTitle = "used it"
	}
	// prompt-face.css · .pf-who: 300 wide, 440 at most, 8 in, 14 round, the sumi lift.
	// It closes as any menu does: Escape (or a phone's Back), and a press outside it (owner
	// 12-09, S24: with its field not in focus nothing closed it, and Back left the app).
	if c.Shortcut(0, ui.KeyEscape) || c.Shortcut(0, ui.KeyBack) {
		p.who, p.focus = false, true
		return
	}
	panel := k.Panel(ui.Column(c).Width(300).MaxHeight(440).Padding(8).Radius(k.R(14)).Background(k.Card).InsetShadow(0, 0, 0, 1, k.Hair2).
		Shadow(0, 10, 28, 0, k.shadow(ui.RGB(40, 30, 15).Alpha(0.1))), "menu").Key("who-picker")
	if panel.PressedOutside() {
		p.who = false
		return
	}
	panel.Children(func() {
		// .pf-who-find: 32 tall, 0 10 in, 8 round, the second paper, 12.5px mono.
		find := imeTextInputBase(c.Key("who-find"), &p.whoQuery).Placeholder("Send to…").Font(Mono).FontSize(12.5).TextColor(k.Ink).
			PlaceholderColor(k.Muted).CaretColor(k.Ink).Label("Send to").Height(32).Padding(0, 10).Radius(k.R(8)).Background(k.Paper2)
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
			// .pf-who-title: 10px/1.2, .12em, 8 6 4 round it.
			ui.Text(c, Caps(title)).Font(Mono).FontSize(10).LineHeight(1.2).LetterSpacing(1.2).TextColor(k.Muted).Height(12).Margin(6, 6, 6, 6) // 8 over, 4 under in the page; MyGo sets the glyphs 2 lower
			body()
		}
		// .pf-who-row: 38 tall, 0 8 in, 10 apart, 9 round; the name serif 600 14px, its state 10.5px mono
		// at the right (a waiting one's in the wait colour), ⏎ 6 after it on the row ⏎ points at.
		// The one in the box is on the second paper; the one ⏎ picks is ringed in the ink.
		row := func(key, label, sub, meta string, waiting bool, face func()) {
			h := float32(38)
			if meta != "" {
				h = 50
			}
			// Centred 2 short of the foot: Chrome sets these glyphs a pixel higher than MyGo centres them.
			r := tapFeel(ui.Row(c).Height(h).Padding(0, 8, 2, 8).Gap(10).AlignItems(ui.Center).Radius(k.R(9)).Children(func() {
				ui.Box(c).Size(26, 26).AlignItems(ui.Center).Justify(ui.Center).Children(face)
				if meta != "" {
					sorbetAgentName(c, k, label, meta)
				} else {
					ui.Text(c, label).Font(k.face()).FontSize(14).FontWeight(600).LineHeight(1.2).TextColor(k.Ink).Grow(1).Shrink(1).SingleLine()
				}
				col := k.Muted
				if waiting {
					col = k.Wait
				}
				if sub != "" {
					ui.Text(c, sub).Font(Mono).FontSize(10.5).LineHeight(1).TextColor(col).NoWrap()
				}
				if key == active {
					ui.Text(c, "⏎").Font(Mono).FontSize(11).LineHeight(1).TextColor(k.Muted).Margin(0, 0, 0, 6-10)
				}
			}).Key("who-"+key).Label(label).OnClick(func() { pick(key) }), k.Ink, k.R(9))
			if key == current {
				r.Background(k.Paper2)
			}
			if key == active {
				r.InsetShadow(0, 0, 0, 1.5, k.Ink)
			}
		}
		sub := map[string]string{"waiting": "needs you", "working": "working", "done": "done", "offline": "offline"}
		agentRow := func(a whoRow) {
			row(agentKey(a.ID), a.Name, sub[a.Status], s.agentMeta(k, a.ID, a.Preset), a.Status == "waiting", func() {
				s.inkFace(c, FaceOf(a.ID, HarnessOf(a.Preset), a.Status, a.Orch, weightFor(26)), 26, a.Status)
			})
		}
		ui.Scroll(c).Grow(1).Shrink(1).MinHeight(0).Children(func() {
			ui.Column(c).Children(func() {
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
							// .pf-who-row.new: a 1.5px dashed ring round the harness at 72%.
							row(newKey(h), h, "", "", false, func() {
								ui.Box(c).Size(26, 26).Radius(k.R(13)).AlignItems(ui.Center).Justify(ui.Center).
									Children(func() {
										// .pf-who-face::after: Chrome's short-dash ring (p2DashedRing), inset 0.
										p2DashedRing(c, 26, 1.5, k.Muted).Absolute().Left(0).Top(0)
										// The mark alone, at 72% (its 18px logo where the harness has one).
										if HarnessGlyph(c, h, p2LogoSize) {
											return
										}
										if f := p2GlyphFace(HarnessOf(h)); f != nil {
											Avatar(c, f, 18.7)
										} else {
											newFace(c, h, 18.7)
										}
									})
							})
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
