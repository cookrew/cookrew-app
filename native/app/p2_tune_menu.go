package app

import (
	"strconv"
	"strings"

	"github.com/egoist/mygo/ui"
)

// The new agent's model and effort, as a menu risen over its chip
// (prompt/NewAgentTune.tsx, global-prompt.css · .cr-prompt-menu,
// .cr-prompt-tune-knob, .cr-prompt-menu-family; ModelDial.tsx · ModelList,
// look "menu"). riseOver puts it at the chip's left, 6 over the chip's top.
//
// A long list searches and folds exactly as the renderer's ModelList does,
// and the menu is no taller than the room above its chip: the rows scroll
// under it (owner 2026-12-15: the phone's menu ran off the screen, with no
// search and nothing to scroll).

// tuneSearchFrom is ModelDial.tsx · SEARCH_FROM: a list this long gets the box and the fold.
const tuneSearchFrom = 12

// tuneMenuRoom is the width the menu may ask for before a name in it wraps.
const tuneMenuRoom = 360

// p2TuneMenu draws the menu with its left at x and its foot at bottom (from the stage's foot),
// never taller than maxHeight.
func (s *Store) p2TuneMenu(c *ui.Context, k Ink, harness string, x, bottom, maxHeight float32) {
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
	// The menu goes no wider than what the page has right of the chip; on a phone it moves left first.
	page, _ := c.Size()
	x = max(8, min(x, page-tuneMenuRoom-8))
	widest := page - x - 8
	set := func(knob, value string) {
		next := withLaunchKnob(p.tunes[harness], knob, value)
		// The effort is kept across a model change where the new model takes it.
		if knob == "model" && next.Effort != "" && !containsStr(newTuneLevels(offer, g, value), next.Effort) {
			next.Effort = ""
		}
		p.tunes[harness], p.focus = next, true
	}
	// A MODEL pick closes the menu (owner 2026-12-15: 点击模型选中后，popout 的选项卡应该退出，
	// chip 切到新模型); the tray's chip reads the pick and shows the new model at once. The
	// effort rows stay open after their own pick, as the renderer's do.
	pickModel := func(value string) {
		set("model", value)
		p.tuneOpen = false
	}
	// The list the menu shows: the renderer's ModelList folds or searches it (model_pick.go).
	var all []ModelRow
	if merged {
		all = newAgentRows(offer, g)
	}
	searchable := len(all) > tuneSearchFrom
	rows, hidden := all, 0
	query := strings.TrimSpace(p.tuneQuery)
	if searchable {
		rows, hidden = visibleModelRows(all, p.tuneQuery, p.tuneAll, []string{tune.Model})
	}
	// .cr-prompt-menu button: 7px 10px, 12px/1.2 mono, 7 round; checked on the second paper in the seal.
	item := func(knob, label string, on bool, do func()) {
		// Chrome sets JetBrains Mono's glyphs a pixel higher in the line box than MyGo's centring
		// does: centred 1 short of the foot, they land where the renderer's do.
		long := wordsWidth(c, label, Mono, 12, 0) > widest-28
		r := tapFeel(ui.Row(c).MinHeight(28.4).Padding(0, 10, 2, 10).Radius(k.R(7)).AlignItems(ui.Center).Children(func() {
			col := k.Ink
			if on {
				col = k.Seal
			}
			t := ui.Text(c, label).Font(Mono).FontSize(12).LineHeight(1).TextColor(col)
			if long {
				t.LineHeight(1.25).MaxLines(3).Shrink(1).MinWidth(0).MarginY(4) // a name wider than the screen takes a line more
			} else {
				t.NoWrap()
			}
		}).Key("tune-"+knob+"-"+label).Label(label).OnClick(do), k.Ink, k.R(7))
		if on {
			r.Background(k.Paper2)
		}
	}
	// .cr-model-more: the quiet row that unfolds the list, and the one that folds it back.
	quiet := func(label, key string, do func()) {
		tapFeel(ui.Row(c).Height(26).Padding(0, 10, 2, 10).AlignItems(ui.Center).Key(key).Label(label).OnClick(do), k.Ink, 0).Children(func() {
			ui.Text(c, label).Font(Mono).FontSize(11).Italic().TextColor(k.Ink).Opacity(0.7).NoWrap()
		})
	}
	// ModelDial.tsx · ModelList's box: the rows under it narrow to what it says; ⏎ takes the first.
	search := func() {
		in := imeTextInputBase(c.Key("tune-model-search"), &p.tuneQuery).Placeholder("search models").
			Font(Mono).FontSize(11).TextColor(k.Ink).PlaceholderColor(k.Muted).CaretColor(k.Ink).
			FillWidth().Padding(4, 6).Margin(0, 0, 4, 0).Radius(k.R(3)).Border(1, k.Hair2).Label("Search models")
		if in.Submitted() && query != "" && len(rows) > 0 {
			pickModel(rows[0].Value)
		}
		if query != "" && c.Shortcut(0, ui.KeyEscape) {
			// Esc clears the words first; the prompt's own Esc closes the menu on the next one.
			p.tuneQuery = ""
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
	height := max(maxHeight, 120)
	k.Panel(ui.Column(c).Absolute().Left(x).Bottom(bottom).MinWidth(170).MaxWidth(widest).MaxHeight(height).Clip().Padding(4).Radius(k.R(10)).Background(k.Card).
		InsetShadow(0, 0, 0, 1, k.Hair2).Shadow(0, 10, 30, 0, k.shadow(ui.RGB(40, 30, 15).Alpha(0.16))), "menu").
		Key("tune-menu").Label("The new agent's model and effort").Children(func() {
		ui.Scroll(c).FillWidth().MaxHeight(height - 8).Children(func() {
			first := true
			if merged {
				family("MODEL", true)
				def := "default"
				if g.DefaultModel != "" {
					def = "default · " + shortRoute(g.DefaultModel)
				}
				item("model", def, tune.Model == "", func() { pickModel("") })
				if searchable {
					search()
				}
				for i, r := range rows {
					if i == 0 || rows[i-1].Section != r.Section {
						family(modelSectionLabel[r.Section], true)
					}
					r := r
					item("model", r.Label, tune.Model == r.Value, func() { pickModel(r.Value) })
				}
				if query != "" && len(rows) == 0 {
					ui.Text(c, "no model matches “"+query+"”").Font(Mono).FontSize(11).TextColor(k.Ink).Opacity(0.6).Padding(6, 10)
				}
				if query == "" && hidden > 0 {
					quiet(strconv.Itoa(hidden)+" more models…", "tune-model-more", func() { p.tuneAll = true })
				}
				if query == "" && p.tuneAll {
					quiet("fewer", "tune-model-fewer", func() { p.tuneAll = false })
				}
				first = false
			} else if len(offer.Model) > 0 {
				family("MODEL", true)
				item("model", "default", tune.Model == "", func() { pickModel("") })
				for _, m := range offer.Model {
					m := m
					item("model", m, tune.Model == m, func() { pickModel(m) })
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
	})
}
