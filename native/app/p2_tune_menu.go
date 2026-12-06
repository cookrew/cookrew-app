package app

import "github.com/egoist/mygo/ui"

// The new agent's model and effort, as a menu risen over its chip
// (prompt/NewAgentTune.tsx, global-prompt.css · .cr-prompt-menu,
// .cr-prompt-tune-knob, .cr-prompt-menu-family; ModelDial.tsx · ModelList,
// look "menu"). riseOver puts it at the chip's left, 6 over the chip's top.

// p2TuneMenu draws the menu with its left at x and its foot at bottom (from the stage's foot).
func (s *Store) p2TuneMenu(c *ui.Context, k Ink, harness string, x, bottom float32) {
	p := &s.pr
	offer, g := s.offerOf(harness), s.promptGateway()
	if offer == nil {
		return
	}
	if p.tunes == nil {
		p.tunes = map[string]LaunchTune{}
	}
	tune := offeredPick(p.tunes[harness], offer, g)
	merged := mergesGateway(offer, g) && g != nil
	set := func(knob, value string) {
		next := withLaunchKnob(p.tunes[harness], knob, value)
		// The effort is kept across a model change where the new model takes it.
		if knob == "model" && next.Effort != "" && !containsStr(newTuneLevels(offer, g, value), next.Effort) {
			next.Effort = ""
		}
		p.tunes[harness], p.focus = next, true
	}
	// .cr-prompt-menu button: 7px 10px, 12px/1.2 mono, 7 round; checked on the second paper in the seal.
	item := func(knob, label string, on bool, do func()) {
		// Chrome sets JetBrains Mono's glyphs a pixel higher in the line box than MyGo's centring
		// does: centred 1 short of the foot, they land where the renderer's do.
		r := ui.Row(c).Height(28.4).Padding(0, 10, 2, 10).Radius(k.R(7)).AlignItems(ui.Center).Children(func() {
			col := k.Ink
			if on {
				col = k.Seal
			}
			ui.Text(c, label).Font(Mono).FontSize(12).LineHeight(1).TextColor(col).NoWrap()
		}).Key("tune-" + knob + "-" + label).Label(label).OnClick(do)
		if on {
			r.Background(k.Paper2)
		}
	}
	// .cr-prompt-menu-family: 600 9.5px/1, .08em, ink-soft at .8, 6 10 2 in; a hairline and 6 over it,
	// except in the first knob.
	family := func(t string, first bool) {
		if !first {
			ui.Box(c).Height(6)
			ui.Box(c).Height(1).Background(k.Hair2)
		}
		// 6 over the words in the page; 4 here, for the same glyph placement as the rows (2 at 9.5px/1).
		ui.Box(c).Height(17.5).Padding(4, 10, 4, 10).Justify(ui.Center).Children(func() {
			ui.Text(c, t).Font(Mono).FontSize(9.5).FontWeight(600).LineHeight(1).LetterSpacing(0.76).
				TextColor(k.InkSoft).Opacity(0.8).NoWrap()
		})
		ui.Box(c).Height(2) // its margin's 2 under it
	}
	k.Panel(ui.Column(c).Absolute().Left(x).Bottom(bottom).MinWidth(170).Padding(4).Radius(k.R(10)).Background(k.Card).
		InsetShadow(0, 0, 0, 1, k.Hair2).Shadow(0, 10, 30, 0, k.shadow(ui.RGB(40, 30, 15).Alpha(0.16))), "menu").
		Key("tune-menu").Label("The new agent's model and effort").Children(func() {
		first := true
		if merged {
			family("MODEL", true)
			def := "default"
			if g.DefaultModel != "" {
				def = "default · " + shortRoute(g.DefaultModel)
			}
			item("model", def, tune.Model == "", func() { set("model", "") })
			rows := newAgentRows(offer, g)
			for i, r := range rows {
				if i == 0 || rows[i-1].Section != r.Section {
					family(modelSectionLabel[r.Section], true)
				}
				r := r
				item("model", r.Label, tune.Model == r.Value, func() { set("model", r.Value) })
			}
			first = false
		} else if len(offer.Model) > 0 {
			family("MODEL", true)
			item("model", "default", tune.Model == "", func() { set("model", "") })
			for _, m := range offer.Model {
				m := m
				item("model", m, tune.Model == m, func() { set("model", m) })
			}
			first = false
		}
		if levels := newTuneLevels(offer, g, tune.Model); len(levels) > 0 {
			family("EFFORT", first)
			item("effort", "default", tune.Effort == "", func() { set("effort", "") })
			for _, e := range levels {
				e := e
				item("effort", e, tune.Effort == e, func() { set("effort", e) })
			}
		}
	})
}
