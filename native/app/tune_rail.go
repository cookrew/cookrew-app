package app

import (
	"strconv"
	"strings"

	"github.com/egoist/mygo/ui"
)

// The rail as rows in the tune menu (nodes/TuneRail.tsx, ModelDial.tsx;
// header.css · .cr-tune-rail.menu, agent-roster.css · .cr-tune-*): each dial
// a chip — its label, its value, its flag — whose list opens in place.

// tuneRail draws the rail for p.
func (s *Store) tuneRail(c *ui.Context, k Ink, p *tuneProps) {
	view := p.view
	label := "Model and effort"
	if p.route != nil {
		label = "Model, effort and route"
	}
	ui.Column(c).FillWidth().Padding(6).Gap(6).Label(label).Children(func() {
		if p.model != nil {
			s.modelDial(c, k, p, p.model, view.Locked, view.Caveat)
		}
		for _, d := range view.Dials {
			if d.Knob == "route" || p.model != nil && d.Knob == "model" {
				continue
			}
			s.typedDial(c, k, p.id, d, view.Locked, view.Caveat)
		}
		if p.route != nil && p.model == nil {
			s.routeDial(c, k, p.id, p.route, view.Locked)
		}
		if view.Locked != nil {
			ui.Text(c, *view.Locked).Font(Mono).FontSize(10).TextColor(k.Muted).Wrap().Padding(2, 4)
		}
		if p.err != "" {
			ui.Text(c, p.err).Font(Mono).FontSize(10).TextColor(k.Wait).Wrap().Padding(2, 4).Label("alert: " + p.err)
		}
	})
}

// tuneChip is a dial's chip: its label, value and flags. tone is "", "pending" or "refused".
func tuneChip(c *ui.Context, k Ink, key, label, title, value string, flags []string, tone string, open bool, click func()) {
	b := ui.Column(c).FillWidth().Padding(7, 8).Gap(2).Radius(k.R(4)).Border(1, k.Hair2).Background(k.Paper2.Alpha(0.5))
	if open {
		b.Border(1, k.InkSoft)
	}
	tapButton(b.Key(key).Label(title), k.Ink, k.R(4), false, click)
	b.Children(func() {
		ui.Row(c).FillWidth().Gap(8).AlignItems(ui.Center).Children(func() {
			ui.Text(c, label).Font(Mono).FontSize(8).LetterSpacing(0.5).TextColor(k.Muted).Width(30).Shrink(0).NoWrap()
			ui.Text(c, value).Font(Mono).FontSize(12).TextColor(k.Ink).MaxLines(2).Grow(1).Shrink(1).MinWidth(0)
		})
		// What else there is to say stands under the value: beside it, it left the value an ellipsis.
		for _, f := range flags {
			col := k.Muted
			switch tone {
			case "pending":
				col = k.Gold
			case "refused":
				col = k.Wait
			}
			ui.Text(c, f).Font(Mono).FontSize(9).LetterSpacing(0.2).TextColor(col).MaxLines(2).FillWidth().Padding(0, 0, 0, tuneChipLead)
		}
	})
}

// tuneRow is one option; state is current, asked or plain.
func tuneRow(c *ui.Context, k Ink, key, text, title, state string, group, disabled bool, pick func()) {
	col, weight := k.Ink, 400
	switch state {
	case "current":
		col, weight = k.Seal, 700
	case "asked":
		col, weight = k.Gold, 600
	}
	if group && state == "plain" {
		col = k.SealText
	}
	r := ui.Row(c).FillWidth().Padding(4, 6).Radius(k.R(3))
	if state == "current" {
		r.InsetShadow(0, 0, 0, 1, k.Seal)
	}
	r.Children(func() {
		ui.Text(c, text).Font(Mono).FontSize(11).FontWeight(weight).TextColor(col).MaxLines(3).FillWidth() // whole: models differ at their ends
	}).Key(key).Label(title)
	if disabled {
		r.Opacity(0.55)
		return
	}
	if r.Hovered() {
		r.Background(k.GoldSoft)
	}
	tapFeel(r.OnClick(pick), k.Ink, k.R(3))
}

func tuneNote(c *ui.Context, k Ink, text string) {
	ui.Text(c, text).Font(Mono).FontSize(9.5).TextColor(k.Muted).Wrap().Padding(4, 6)
}

// typedDial is TuneRail.tsx · Dial: MDL or EFF as the harness records it.
func (s *Store) typedDial(c *ui.Context, k Ink, id string, d TuneDial, locked, caveat *string) {
	m := &s.cards.tune
	open := m.open == d.Knob
	reading := "not recorded yet"
	if d.Reading != nil {
		reading = *d.Reading
	}
	var flags []string
	tone := ""
	if d.Outcome != nil {
		tone = *d.Outcome
		if tone == "pending" {
			flags = append(flags, "→ "+sv(d.Asked))
		} else {
			flags = append(flags, "! "+sv(d.Asked))
		}
	}
	ui.Column(c).FillWidth().Children(func() {
		tuneChip(c, k, "dial-"+d.Knob, d.Label, d.Title+": "+reading, chipText(d), flags, tone, open, func() {
			if open {
				m.open = ""
			} else {
				m.open = d.Knob
			}
		})
		if !open {
			return
		}
		ui.Column(c).FillWidth().Padding(4, 0, 0, 0).Label(d.Title).Children(func() {
			for _, row := range d.Rows {
				value := row.Value
				tuneRow(c, k, "row-"+d.Knob+"-"+value, value, value, row.State, false, locked != nil, func() { s.turnDial(id, d.Knob, value) })
			}
			if d.Note != nil {
				tuneNote(c, k, *d.Note)
			}
			if caveat != nil {
				tuneNote(c, k, *caveat)
			}
		})
	})
}

// routeDial is TuneRail.tsx · RouteDial: the route the gateway carries the card on.
func (s *Store) routeDial(c *ui.Context, k Ink, id string, r *routeDialProps, locked *string) {
	m := &s.cards.tune
	open := m.open == "route"
	lines := routeDialLines(r.state)
	if r.notRoutable != nil {
		lines = RouteDialLines{Value: "direct", Note: r.notRoutable}
	}
	reading := lines.Value
	value := shortRoute(lines.Value)
	if r.state == nil && r.notRoutable == nil {
		reading, value = "not read yet", "—"
	}
	tone := ""
	switch lines.Flag {
	case "offline":
		tone = "refused"
	case "restart":
		tone = "pending"
	}
	var flags []string
	if lines.Turn != nil {
		flags = append(flags, strings.Replace(*lines.Turn, "this turn → ", "→ ", 1))
	}
	if lines.Note != nil {
		flags = append(flags, *lines.Note)
	}
	title := strings.Join(append([]string{"Route: " + reading}, flags...), " · ")
	canOpen := r.notRoutable == nil
	ui.Column(c).FillWidth().Children(func() {
		tuneChip(c, k, "dial-route", "RTE", title, value, flags, tone, open, func() {
			if !canOpen {
				return
			}
			if open {
				m.open = ""
			} else {
				m.open = "route"
			}
		})
		if !open || !canOpen {
			return
		}
		ui.Column(c).FillWidth().Padding(4, 0, 0, 0).Label("Route").Children(func() {
			for _, v := range r.choices {
				state := "plain"
				if r.state != nil && r.state.Route == v {
					state = "current"
				}
				tuneRow(c, k, "row-route-"+v, v, v, state, strings.HasPrefix(v, "group/"), locked != nil, func() { s.pickRoute(id, v) })
			}
			tuneNote(c, k, "groups first · a pick applies on the card's next restart")
		})
	})
}

// modelDial is ModelDial.tsx: the one list, model and route alike, searched and folded when long.
func (s *Store) modelDial(c *ui.Context, k Ink, p *tuneProps, md *modelDialProps, locked, caveat *string) {
	m := &s.cards.tune
	open := m.open == "model"
	var shown *string
	if md.current != nil {
		shown = ptr(modelChipText(*md.current))
	} else {
		shown = md.reading
	}
	reading := "not recorded yet"
	if shown != nil {
		reading = *shown
	}
	tone := ""
	var flags []string
	if md.ask != nil {
		tone = md.ask.Outcome
		mark := "!"
		if tone == "pending" {
			mark = "→"
		}
		flags = append(flags, mark+" "+modelChipText(md.ask.Asked))
	} else if md.turn != nil {
		flags = append(flags, strings.Replace(*md.turn, "this turn → ", "→ ", 1))
	}
	if md.note != nil {
		flags = append(flags, *md.note)
	}
	var title []string
	title = append(title, "Model: "+reading)
	for _, x := range []*string{md.turn, md.note} {
		if x != nil && *x != "" {
			title = append(title, *x)
		}
	}
	value := "—"
	if shown != nil {
		value = *shown
	}
	ui.Column(c).FillWidth().Children(func() {
		tuneChip(c, k, "dial-model", "MDL", strings.Join(title, " · "), value, flags, tone, open, func() {
			if open {
				m.open = ""
			} else {
				m.open, m.query, m.all = "model", "", false
			}
		})
		if !open {
			return
		}
		ui.Column(c).FillWidth().Padding(4, 0, 0, 0).Label("Model").Children(func() {
			var asked *string
			if md.ask != nil {
				asked = &md.ask.Asked
			}
			modelList(c, k, m, md.rows, md.current, asked, locked != nil, func(v string) { s.turnDial(p.id, "model", v) })
			if caveat != nil {
				tuneNote(c, k, *caveat)
			}
		})
	})
}

// modelList is ModelDial.tsx · ModelList: the rows under their section headings.
func modelList(c *ui.Context, k Ink, m *tuneMenu, all []ModelRow, current, asked *string, disabled bool, pick func(string)) {
	searchable := len(all) > 12
	rows, hidden := all, 0
	if searchable {
		rows, hidden = visibleModelRows(all, m.query, m.all, []string{sv(current), sv(asked)})
	}
	if searchable {
		in := imeTextInputBase(c.Key("model-search"), &m.query).Placeholder("search models").Font(Mono).FontSize(11).
			TextColor(k.Ink).PlaceholderColor(k.Muted).CaretColor(k.Ink).FillWidth().Padding(4, 6).Radius(k.R(3)).Border(1, k.Hair2).Label("Search models")
		if in.Submitted() && strings.TrimSpace(m.query) != "" && len(rows) > 0 && !disabled {
			pick(rows[0].Value)
		}
	}
	for i, row := range rows {
		if i == 0 || rows[i-1].Section != row.Section {
			ui.Text(c, modelSectionLabel[row.Section]).Font(Mono).FontSize(9).LetterSpacing(1.08).TextColor(k.Ink).Opacity(0.55).Padding(6, 6, 2, 6)
		}
		state := "plain"
		if asked != nil && row.Value == *asked {
			state = "asked"
		} else if current != nil && row.Value == *current {
			state = "current"
		}
		v := row.Value
		tuneRow(c, k, "row-model-"+v, row.Label, v, state, row.Section == "group", disabled, func() { pick(v) })
	}
	q := strings.TrimSpace(m.query)
	if q != "" && len(rows) == 0 {
		ui.Text(c, "no model matches “"+q+"”").Font(Mono).FontSize(11).TextColor(k.Ink).Opacity(0.6).Padding(6)
	}
	if q == "" && hidden > 0 {
		tapFeel(ui.Text(c, strconv.Itoa(hidden)+" more models…").Font(Mono).FontSize(11).Italic().TextColor(k.Ink).Opacity(0.7).Padding(4, 6).
			Key("model-more").OnClick(func() { m.all = true }), k.Ink, 0)
	}
	if q == "" && m.all {
		tapFeel(ui.Text(c, "fewer").Font(Mono).FontSize(11).Italic().TextColor(k.Ink).Opacity(0.7).Padding(4, 6).Key("model-fewer").OnClick(func() { m.all = false }), k.Ink, 0)
	}
}
