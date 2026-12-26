package app

import (
	"github.com/egoist/mygo/ui"
)

// THE ONE TUNE BUTTON (nodes/CardTune.tsx, TuneMenu.tsx; global-prompt.css ·
// .cr-tune-menu-btn): it sits in the prompt box, aimed at the agent the box
// talks to, reads `model · effort`, and opening it drops the whole rail (MDL,
// EFF, RTE) as rows rising over the box. It decides nothing: tuneRailView,
// the model list and the route dial's lines do (tuning.go, model_pick.go).

// tuneMenu is the open button's state; one button shows at a time.
type tuneMenu struct {
	id    string // the agent whose panel is shown ("" = closed)
	open  string // the dial whose list is open: a knob, "model" for the one list, "route"
	query string
	all   bool
	// x is the button's left, from the box's, where a phone's tray (which clips what rises out of
	// it) leaves the panel to the box (cardTunePanel).
	x   float32
	hot bool // the button is under the pointer: its own press toggles the panel
}

// tunePanelW is the panel's width at least; a longer model name widens it (tunePanelWidth) up to
// tunePanelMost, past which the name takes a second line.
const (
	tunePanelW    = 260
	tunePanelMost = 460
	tuneRowInset  = 2*6 + 2*6 + 2 + 8 // the rail's and a row's insets, the border, the scrollbar's side
	tuneChipLead  = 30 + 8            // a dial's caption and its gap
)

// tunePanelWidth is how wide the panel stands so its model names are whole, within room.
func tunePanelWidth(c *ui.Context, p *tuneProps, m *tuneMenu, room float32) float32 {
	w := float32(tunePanelW)
	if md := p.model; md != nil {
		if md.current != nil {
			w = max(w, tuneChipLead+wordsWidth(c, modelChipText(*md.current), Mono, 12, 0)+tuneRowInset+4)
		}
		if m.open == "model" {
			for _, r := range md.rows {
				w = max(w, wordsWidth(c, r.Label, Mono, 11, 700)+tuneRowInset)
			}
		}
	}
	if p.route != nil && m.open == "route" {
		for _, v := range p.route.choices {
			w = max(w, wordsWidth(c, v, Mono, 11, 700)+tuneRowInset)
		}
	}
	return max(min(w, tunePanelMost, room), min(tunePanelW, room))
}

// tuneProps is CardTune's composition: the rail, the one model list when it merges, the route dial.
type tuneProps struct {
	id      string
	view    *TuneRailView
	model   *modelDialProps
	route   *routeDialProps
	err     string
	summary struct {
		model  string
		effort *string
	}
}

type modelDialProps struct {
	rows    []ModelRow
	current *string
	reading *string
	ask     *ModelAsk
	turn    *string
	note    *string
}

type routeDialProps struct {
	state       *CardRouteState
	choices     []string
	notRoutable *string
}

// tunePropsOf is CardTune.tsx for agent id; nil when the card has no dials to draw.
func (s *Store) tunePropsOf(id string) *tuneProps {
	node := s.cardNode(id)
	remote := node.served()
	phase := s.phaseOf(id)
	t := s.tuningOf(id, phase)
	view := tuneRailView(t.state, phase, remote)
	allowed := routeDialAllowed(remote, remote)
	var routeState *CardRouteState
	if allowed {
		routeState = s.routeOf(id, true).state
	}
	var choices []string
	have := false
	if t.state != nil {
		choices, have = t.state.Choices["route"]
		have = have && choices != nil
	}
	p := &tuneProps{id: id, view: view, err: t.error}
	if in := routeDialInput(allowed, choices, have, routeState); in != nil {
		p.route = &routeDialProps{state: routeState, choices: in.Choices, notRoutable: in.NotRoutable}
	}
	var reading *AgentTuning
	var asks []TuneAsk
	harness := ""
	if t.state != nil {
		reading, asks, harness = t.state.Tuning, t.state.Asks, sv(t.state.Harness)
	}
	// THE ONE MODEL LIST: a claude card with a route dial gets one MDL dial for model and route alike.
	if harness == "claude" && p.route != nil && p.route.notRoutable == nil && len(p.route.choices) > 0 {
		var route *string
		if routeState != nil {
			route = &routeState.Route
		}
		current := currentModelValue(route, reading)
		lines := routeDialLines(routeState)
		m := &modelDialProps{rows: modelRows(p.route.choices, modelAliases), current: current, ask: modelAskState(asks, current, reading), note: lines.Note}
		if reading != nil {
			m.reading = cleanModelName(reading.Model)
		}
		if routeState == nil || routeState.Route != "direct" {
			m.turn = lines.Turn
		}
		p.model = m
	}
	if view == nil {
		return nil
	}
	var route *string
	if routeState != nil {
		route = &routeState.Route
	}
	p.summary.model, p.summary.effort = tuneSummary(view.Dials, p.route != nil, route)
	return p
}

// cardTune draws the button in the prompt's tray, and its panel when open; in a phone's tray,
// whose strip clips what rises out of it, the box draws the panel (cardTunePanel).
func (s *Store) cardTune(c *ui.Context, k Ink, id string, ww, wh float32) {
	p := s.tunePropsOf(id)
	if p == nil {
		return
	}
	m := &s.cards.tune
	shown := m.id == id
	label := p.summary.model
	if p.summary.effort != nil {
		label += " · " + *p.summary.effort
	}
	ui.Box(c).Shrink(1).MinWidth(0).MaxWidth(326).Children(func() { s.tuneButton(c, k, p, m, shown, label, wh, ww <= 700) })
}

func (s *Store) tuneButton(c *ui.Context, k Ink, p *tuneProps, m *tuneMenu, shown bool, label string, wh float32, inTray bool) {
	id := p.id
	btn := ui.Row(c).Height(26).Padding(0, 10, 0, 9).Gap(5).AlignItems(ui.Center).Radius(k.R(13)).Background(k.Card).Shrink(1).MinWidth(0).MaxWidth(326)
	m.hot = btn.Hovered()
	hot := shown || m.hot
	if hot {
		btn.InsetShadow(0, 0, 0, 1, k.InkSoft)
	} else {
		btn.InsetShadow(0, 0, 0, 1, k.Hair2)
	}
	fg := k.Ink
	if hot {
		fg = k.Seal
	}
	btn.Draw(func(_ *ui.Painter, r ui.Rect) { m.x = r.X - s.pr.boxX })
	tapFeel(btn.Key("tune-btn").Label("Model, effort and route: "+label).OnClick(func() {
		if shown {
			m.id, m.open = "", ""
			return
		}
		*m = tuneMenu{id: id}
	}), k.Ink, k.R(13)).Children(func() {
		ui.Box(c).Size(6, 6).Radius(k.R(3)).Background(k.Seal)
		ui.Text(c, p.summary.model).Font(Mono).FontSize(11).FontWeight(600).LetterSpacing(0.22).TextColor(fg).SingleLine().Shrink(1).MinWidth(0)
		if p.summary.effort != nil {
			ui.Text(c, "· "+*p.summary.effort).Font(Mono).FontSize(11).FontWeight(600).TextColor(k.InkSoft).NoWrap()
		}
		ui.Text(c, "▾").Font(Mono).FontSize(8).TextColor(fg).Opacity(0.7)
	})
	if !shown || inTray {
		return
	}
	// Open UP, over the button: it sits at the foot of the app.
	page, _ := c.Size()
	s.tunePanel(c, k, p, m, ui.Column(c).Absolute().Left(0).Bottom(32), page-(s.pr.boxX+m.x)-8, min(wh*0.7, 520), btn.Hovered())
}

// cardTunePanel is the open panel of the agent's tune button in a phone's tray, drawn by the box
// over the tray: x is the box's left, bottom the panel's foot from the window's, top the room over it.
func (s *Store) cardTunePanel(c *ui.Context, k Ink, id string, x, bottom, top float32) {
	m := &s.cards.tune
	if m.id != id || id == "" {
		return
	}
	p := s.tunePropsOf(id)
	if p == nil {
		return
	}
	left := max(8, x+m.x)
	page, _ := c.Size()
	// Never past the screen's right edge: a long name moves it left, to the edge's own margin.
	w := tunePanelWidth(c, p, m, page-16)
	left = max(8, min(left, page-w-8))
	s.tunePanel(c, k, p, m, ui.Column(c).Absolute().Left(left).Bottom(bottom), w, max(top, 160), m.hot)
}

// tunePanel is the panel's rail in at, within room wide and at most maxH high; a press outside it closes it.
func (s *Store) tunePanel(c *ui.Context, k Ink, p *tuneProps, m *tuneMenu, at ui.Element, room, maxH float32, overButton bool) {
	panel := at.Width(tunePanelWidth(c, p, m, room)).MaxHeight(maxH).ZIndex(200).
		Background(k.Card).Radius(k.R(12)).Border(1, k.Hair2).Shadow(0, 12, 32, 0, k.shadow(k.Shadow)).Clip().Key("tune-panel")
	panel.Children(func() {
		ui.Scroll(c).FillWidth().MaxHeight(maxH - 2).Children(func() {
			s.tuneRail(c, k, p)
		})
	})
	if panel.PressedOutside() && !overButton {
		m.id, m.open = "", ""
	}
	if c.Shortcut(0, ui.KeyEscape) {
		if m.query != "" {
			m.query = ""
		} else {
			m.id, m.open = "", ""
		}
	}
}
