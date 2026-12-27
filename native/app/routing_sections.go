package app

import (
	"fmt"
	"strings"
	"time"

	"github.com/egoist/mygo/ui"
)

// routing/RoutingSections.tsx and AccountCard.tsx.

func (s *Store) routeHarnesses(c *ui.Context, k Ink, st *RouteState, w float32) {
	routeSeg(c, k, "Harnesses", "installed · signed in · in dock · routes — a missing tick is the button", w)
	for _, row := range st.Harnesses {
		ui.Row(c).Width(w).Padding(5, 8).Gap(8).Wrap().AlignItems(ui.Center).Label("Harness " + row.Name).Children(func() {
			ui.Text(c, row.Name).Font(Sans).FontSize(12.5).FontWeight(700).TextColor(k.Ink).SingleLine().Width(130)
			for _, t := range harnessTicks(row) {
				switch {
				case t.OK:
					routeTick(c, k, "✓ "+t.Label, "ok")
				case t.Line != "":
					verb := "sign in"
					if t.Label == "installed" {
						verb = "install"
					}
					label, busy := verb+" · "+t.Line, s.runningLabel(t.Line)
					if busy != "" {
						label = busy
					}
					l := t.Line
					b := routeLineBtn(c, k, label, w-18, true, busy != "", func() { s.runSetupLine(l) })
					b.Label(verb + ": " + row.Name)
				case t.Why != "":
					routeTick(c, k, "✗ "+t.Label, "bad").Label(t.Why)
				default:
					routeTick(c, k, "— "+t.Label, "dim")
				}
			}
		})
		ui.Box(c).Width(w).Height(1).Background(k.Hair2)
	}
}

func (s *Store) routeAccounts(c *ui.Context, k Ink, st *RouteState, w float32) {
	r := s.routing
	if st.Status != "online" {
		routeSeg(c, k, "Models & accounts", "", w)
		routeEmpty(c, k, "NO GATEWAY", "each harness on its own login · one model per harness · nothing to meter", w)
		return
	}
	ui.Row(c).Width(w).Margin(10, 0, 4, 0).AlignItems(ui.Center).Children(func() {
		ui.Text(c, "MODELS & ACCOUNTS").Font(Mono).FontSize(8.5).LetterSpacing(1).TextColor(k.InkSoft).Grow(1)
		routeBtn(c, k, "Add", false, false, func() { r.addOpen = !r.addOpen })
	})
	if r.addOpen {
		ui.Column(c).Width(min(w, 360)).AlignSelf(ui.End).Background(k.Card).Border(2, k.Rule).Shadow(4, 4, 0, 0, k.shadow(k.Rule)).Children(func() {
			item := func(title, hint, line string) {
				busy := ""
				if line != "" {
					busy = s.runningLabel(line)
				}
				if busy != "" {
					hint = busy
				}
				it := ui.Column(c).FillWidth().Padding(7, 10).Gap(2).Label(title).Children(func() {
					ui.Text(c, title).Font(Sans).FontSize(12.5).FontWeight(700).TextColor(k.Ink)
					ui.Text(c, hint).Font(Mono).FontSize(10.5).TextColor(k.Muted).Wrap().Width(min(w, 360) - 24)
				})
				if line == "" || busy != "" {
					it.Opacity(0.5)
				} else {
					tapFeel(it.OnClick(func() { r.addOpen = false; s.runSetupLine(line) }), k.Ink, 0)
				}
			}
			su := st.Setup
			item("Subscription", su.AddSubscriptionLine+" · claude login · gemini auth", su.AddSubscriptionLine)
			// Keys are typed into Magpie's own page, never a terminal (routing/magpie-card.ts).
			settings := func(title, hint string) {
				tapFeel(ui.Column(c).FillWidth().Padding(7, 10).Gap(2).Label(title).OnClick(func() { r.addOpen = false; s.openMagpieSettings() }), k.Ink, 0).Children(func() {
					ui.Text(c, title).Font(Sans).FontSize(12.5).FontWeight(700).TextColor(k.Ink)
					ui.Text(c, hint).Font(Mono).FontSize(10.5).TextColor(k.Muted).Wrap().Width(min(w, 360) - 24)
				})
			}
			settings("API key", "opens Magpie’s settings: Providers › Add, the key typed there, never in a terminal")
			// Unknown or unavailable is not consent: offered only after both switches read as on.
			if s.modelGuide.remoteOn() {
				settings("Another computer’s Magpie", "opens Magpie’s settings: Providers › Add › Remote magpie, address and key typed there")
			}
			item("Local", su.AddLocalLine, su.AddLocalLine)
			group, hint := "", "needs two models in the catalog"
			if su.AddGroupLine != nil {
				group, hint = *su.AddGroupLine, *su.AddGroupLine
			} else if st.Withheld.AddGroupLine {
				hint = routeHidden
			}
			item("Routing group", hint, group)
			auto, why := "", "run the auto-group script once"
			if su.AddAutoGroupLine != nil && *su.AddAutoGroupLine != "" {
				auto, why = *su.AddAutoGroupLine, *su.AddAutoGroupLine
			} else if st.Withheld.AddAutoGroupLine {
				why = routeHidden
			}
			item("Auto group (local tier)", why, auto)
		})
	}
	now := float64(time.Now().UnixMilli())
	for _, q := range st.Quotas {
		routeAccount(c, k, q, now, w)
	}
	routeSeg(c, k, "Settings", "", w)
	picks := func(label string, opts []string, on func(string) bool, set func(string), note string) {
		// On one row where it fits; a long list of models takes more rows, and a long note its own.
		taken := 16 + wordsWidth(c, Caps(label), Mono, 9.5, 0) + float32(len([]rune(label)))
		for _, id := range opts {
			taken += 6 + wordsWidth(c, id, Mono, 11, 0) + 17
		}
		noted := wordsWidth(c, note, Sans, 11, 0)
		under := note != "" && (noted > w/3 || taken+6+w/3 > w)
		row := ui.Row(c).Width(w).Gap(6).Padding(2, 8).AlignItems(ui.Center).Label(label)
		if taken > w || under {
			row.Wrap()
		}
		row.Children(func() {
			ui.Text(c, Caps(label)).Font(Mono).FontSize(8.5).LetterSpacing(1).TextColor(k.InkSoft).NoWrap()
			for _, id := range opts {
				bg, border, fg := k.Paper2, k.Hair2, k.Ink
				if on(id) {
					bg, border, fg = k.Gold, k.Rule, k.OnGold
				}
				tapFeel(ui.Box(c).Padding(2, 7).Background(bg).Border(1.5, border).Label(label+" "+id).OnClick(func() { set(id) }), k.Ink, 0).Children(func() {
					ui.Text(c, id).Font(Mono).FontSize(11).TextColor(fg).MaxWidth(w - 16 - 17) // a longer name breaks inside its button
				})
			}
			switch {
			case under:
				ui.Text(c, note).Font(Sans).FontSize(11).TextColor(k.Muted).Width(w - 16)
			case note != "":
				ui.Text(c, note).Font(Sans).FontSize(11).TextColor(k.Muted).SingleLine().Width(w / 3)
			}
		})
	}
	note := ""
	if st.DefaultModel == nil {
		switch {
		case st.Withheld.DefaultModel:
			note = routeHidden
		case st.Withheld.ProviderData:
			note = "direct · model choices hidden on this device"
		default:
			note = "direct — pick a model to route new cards"
		}
	}
	var choices []string
	if !st.Withheld.ProviderData {
		choices = routeChoices(st.Models)
	}
	picks("Default", choices, func(id string) bool {
		if st.Withheld.DefaultModel {
			return false
		}
		if id == "direct" {
			return st.DefaultModel == nil
		}
		return st.DefaultModel != nil && *st.DefaultModel == id
	}, s.setDefaultRoute, note)
	mcpNote := "each agent starts its own · from the next spawn"
	if st.SharedMcp {
		mcpNote = "one copy of each MCP server for every agent · Magpie library · " + mcpLibraryLine(st.McpServers)
	}
	picks("MCP", []string{"shared", "own"}, func(id string) bool { return (id == "shared") == st.SharedMcp },
		func(id string) { s.setSharedMcp(id == "shared") }, mcpNote)
	count := fmt.Sprint(len(st.Models))
	if st.Withheld.EndpointInventory || st.Withheld.ProviderData {
		count = routeHidden
	}
	arrow := "▸"
	if r.catalogue {
		arrow = "▾"
	}
	ui.Column(c).Width(w).Border(1.5, k.Hair2).Background(k.Paper2).Children(func() {
		tapFeel(ui.Text(c, Caps(arrow+" Model catalogue · "+count+" · /v1/models")).Font(Mono).FontSize(8.5).LetterSpacing(1).TextColor(k.InkSoft).
			Padding(6, 10).Label("Model catalogue").OnClick(func() { r.catalogue = !r.catalogue }), k.Ink, 0)
		if r.catalogue {
			for _, m := range st.Models {
				owner := m.OwnedBy
				if m.Group {
					owner = "routing group"
				}
				reason := "—"
				if m.Reasoning {
					reason = strings.Join(m.Levels, " · ")
					if reason == "" {
						reason = "reasoning"
					}
				}
				ctx := "—"
				if m.ContextWindow != nil {
					ctx = jsNum(jsRound(*m.ContextWindow/1000)) + "k"
				}
				if w < 720 {
					// A narrow panel: the model's name on its own line, what is known of it under.
					ui.Column(c).Width(w-3).Padding(3, 10).Gap(1).Children(func() {
						ui.Text(c, m.ID).Font(Mono).FontSize(11.5).TextColor(k.Ink)
						ui.Text(c, owner+" · "+reason+" · "+ctx).Font(Mono).FontSize(10.5).TextColor(k.Muted)
					})
					continue
				}
				ui.Row(c).Padding(3, 10).Gap(6).Children(func() {
					cols := []float32{230, 110, 170, 70}
					// The names have the width the panel has to give: models differ at their ends.
					cols[0] = max(cols[0], min(wordsWidth(c, m.ID, Mono, 11.5, 0)+2, w-20-3-18-110-170-70))
					for i, cell := range []string{m.ID, owner, reason, ctx} {
						ui.Text(c, cell).Font(Mono).FontSize(11.5).TextColor(k.Ink).SingleLine().Width(cols[i])
					}
				})
			}
		}
	})
}

func routeAccount(c *ui.Context, k Ink, q RouteQuota, now float64, w float32) {
	title := q.Provider
	if q.Alias != nil {
		title = *q.Alias
	}
	var sub []string
	if a := maskAccount(q.Account); a != "" {
		sub = append(sub, a)
	}
	if q.Plan != nil && *q.Plan != "" {
		sub = append(sub, *q.Plan)
	}
	ui.Column(c).Width(w).Padding(6, 8, 7, 8).Gap(4).Label("Account " + title).Children(func() {
		ui.Row(c).Width(w - 16).Gap(8).AlignItems(ui.Center).Children(func() {
			ui.Text(c, title).Font(Sans).FontSize(12.5).FontWeight(700).TextColor(k.Ink)
			ui.Text(c, strings.Join(sub, " · ")).Font(Sans).FontSize(11).TextColor(k.Muted).Grow(1)
			kind := "ok"
			if q.Error != nil {
				kind = "dim"
			}
			routeTick(c, k, q.Kind, kind)
		})
		switch {
		case q.Error != nil:
			routeBad(c, k, *q.Error, w)
		case q.Kind == "local":
			ui.Text(c, "local · free").Font(Sans).FontSize(11).TextColor(k.Muted)
		case q.Kind == "balance":
			bal := "—"
			if q.Balance != nil {
				bal = *q.Balance
			}
			ui.RichText(c, ui.Span{Text: bal + " ", Font: Mono, Size: 14, Weight: 700, Color: k.Ink}, ui.Span{Text: "prepaid balance", Font: Sans, Size: 11, Color: k.Muted})
		case len(q.Windows) == 0:
			say := "no allowance read yet"
			if q.Kind == "key" {
				say = "key · no allowance to read"
			}
			ui.Text(c, say).Font(Sans).FontSize(11).TextColor(k.Muted)
		default:
			for _, win := range q.Windows {
				v := windowViewOf(win, now)
				barW := w - 16 - 110 - 120 - 110 - 30
				if barW < 60 {
					routeWindowNarrow(c, k, v, w-16) // a phone: no room for four columns
					continue
				}
				ui.Row(c).Gap(10).AlignItems(ui.Center).Children(func() {
					ui.Text(c, v.Name).Font(Mono).FontSize(11).TextColor(k.InkSoft).SingleLine().Width(110)
					ui.Box(c).Size(barW, 7).Border(1.5, k.Rule).Background(k.Card).Children(func() {
						if v.LeftFill != nil {
							fill := k.Gold
							if v.Hot {
								fill = routeRose
							}
							ui.Box(c).Size(float32(*v.LeftFill)*(barW-3), 4).Background(fill)
						}
					})
					lc := k.Ink
					if v.Hot {
						lc = k.legible(routeRose)
					}
					ui.Text(c, v.Left).Font(Mono).FontSize(11).TextColor(lc).SingleLine().Width(120)
					ui.Text(c, v.Resets).Font(Mono).FontSize(11).TextColor(k.Muted).SingleLine().Width(110).TextAlign(ui.End)
				})
				var detail []string
				if v.Tokens != "" {
					detail = append(detail, v.Tokens)
				} else if v.Note != "" {
					detail = append(detail, v.Note)
				}
				if v.Value != "" {
					detail = append(detail, v.Value)
				}
				if len(detail) > 0 {
					ui.Text(c, strings.Join(detail, " · ")).Font(Mono).FontSize(10).TextColor(k.Muted).Margin(0, 0, 0, 120)
				}
			}
		}
		if f := quotaFacts(q, now); len(f) > 0 {
			ui.Text(c, strings.Join(f, " · ")).Font(Mono).FontSize(10).TextColor(k.Muted)
		}
	})
	ui.Box(c).Width(w).Height(1).Background(k.Hair2)
}

// routeWindowNarrow is an allowance's window on a phone: its name, what is left and when it comes
// back on one wrapping line, the bar under them.
func routeWindowNarrow(c *ui.Context, k Ink, v windowView, w float32) {
	ink, fill := k.Ink, k.Gold
	if v.Hot {
		ink, fill = k.legible(routeRose), routeRose
	}
	ui.Row(c).Width(w).Gap(8).Wrap().AlignItems(ui.Center).Children(func() {
		for _, said := range []struct {
			text string
			ink  ui.Color
		}{{v.Name, k.InkSoft}, {v.Left, ink}, {v.Resets, k.Muted}} {
			if said.text != "" {
				ui.Text(c, said.text).Font(Mono).FontSize(11).TextColor(said.ink).NoWrap()
			}
		}
	})
	ui.Box(c).Size(w, 7).Border(1.5, k.Rule).Background(k.Card).Children(func() {
		if v.LeftFill != nil {
			ui.Box(c).Size(float32(*v.LeftFill)*(w-3), 4).Background(fill)
		}
	})
	detail := v.Tokens
	if detail == "" {
		detail = v.Note
	}
	if v.Value != "" {
		detail = strings.TrimPrefix(detail+" · "+v.Value, " · ")
	}
	if detail != "" {
		ui.Text(c, detail).Font(Mono).FontSize(10).TextColor(k.Muted).Width(w)
	}
}

func (s *Store) routeLive(c *ui.Context, k Ink, st *RouteState, w float32) {
	if st.Status == "absent" {
		return
	}
	small := func(t string) { ui.Text(c, t).Font(Sans).FontSize(11).TextColor(k.Muted).Padding(4, 8) }
	switch {
	case st.Withheld.EndpointInventory || st.Withheld.ProviderData:
		routeSeg(c, k, "Live routes", "", w)
		small("Live routes are hidden on this device.")
		return
	case st.Status == "offline":
		routeSeg(c, k, "Live routes", "", w)
		small("gateway offline — cards run direct until it is back")
		return
	case len(st.Live) == 0:
		routeSeg(c, k, "Live routes", "", w)
		small("no routed turn yet")
		return
	}
	n := min(len(st.Live), 6)
	routeSeg(c, k, "Live routes", fmt.Sprintf("last %d · /v1/magpie/route?session= · click a row to zoom the card", n), w)
	names := map[string]string{}
	if s.Workspace != nil {
		for _, card := range s.Workspace.Nodes {
			names[card.ID] = card.Name
		}
	}
	for _, d := range st.Live[:n] {
		name := names[d.TerminalID]
		if name == "" {
			name = d.TerminalID
		}
		model := "—"
		if d.Model != nil {
			model = *d.Model
		}
		at := time.UnixMilli(int64(d.At)).Format("15:04:05")
		id := d.TerminalID
		if w < 700 || wordsWidth(c, routeHeadOf(d)+model, Mono, 11, 0) > w-62-110-40-36-110-20 {
			// A phone, or names longer than the panel can spare: the columns do not fit, so it is said in a sentence that wraps.
			words := at + "  " + name + " → " + routeHeadOf(d) + " → " + model
			if facts := decisionFacts(d); facts != "" {
				words += " · " + facts
			}
			tapFeel(ui.Text(c, words).Font(Mono).FontSize(11).TextColor(k.Ink).Width(w).Padding(4, 8).Label("Route of "+name).OnClick(func() {
				s.routing.open = false
				s.openFull(id)
			}), k.Ink, 0)
			ui.Box(c).Width(w).Height(1).Background(k.Hair2)
			continue
		}
		tapFeel(ui.Row(c).Width(w).Padding(4, 8).Gap(6).AlignItems(ui.Center).Label("Route of "+name).OnClick(func() {
			s.routing.open = false
			s.openFull(id)
		}), k.Ink, 0).Children(func() {
			// The route and the model take the width the panel can spare: they are what the row tells.
			cols := []float32{62, 110, 20, 160, 20, 190, w - 640}
			for _, i := range []int{3, 5} {
				cell := map[int]string{3: routeHeadOf(d), 5: model}[i]
				if more := min(wordsWidth(c, cell, Mono, 11, 0)+2-cols[i], cols[6]-110); more > 0 {
					cols[i], cols[6] = cols[i]+more, cols[6]-more
				}
			}
			for i, cell := range []string{at, name, "→", routeHeadOf(d), "→", model, decisionFacts(d)} {
				ui.Text(c, cell).Font(Mono).FontSize(11).TextColor(k.Ink).SingleLine().Width(max(0, cols[i])).Tooltip(cell)
			}
		})
	}
}

func (s *Store) routeRisks(c *ui.Context, k Ink, st *RouteState, w float32) {
	var tunnels, managed []string
	seen := map[string]bool{}
	for _, row := range st.LoopbackRemotes {
		if seen[row.ID] {
			continue
		}
		seen[row.ID] = true
		if row.Managed {
			managed = append(managed, row.ID)
		} else {
			tunnels = append(tunnels, row.ID)
		}
	}
	for _, id := range tunnels {
		line := "magpie provider rm " + id
		ui.Row(c).Width(w).Gap(8).AlignItems(ui.Center).Children(func() {
			routeBad(c, k, "Remote "+id+" reaches this machine through a local tunnel.", w-200)
			routeBtn(c, k, "Remove "+id, false, false, func() { s.runSetupLine(line) })
		})
	}
	for _, id := range managed {
		routeBad(c, k, "Remote "+id+" is managed by Cookrew.", w)
	}
	for _, row := range st.PlainRemotes {
		routeBad(c, k, "Remote "+row.ID+" ("+row.Host+") is reached without encryption.", w)
	}
	if rr := st.RemoteRisks; rr != nil {
		for _, t := range []string{rr.Plain, rr.Loopback} {
			if t != "" {
				routeBad(c, k, t, w)
			}
		}
	}
}

// routeSetup is the fold with the Setup terminal every button types into.
func (s *Store) routeSetup(c *ui.Context, k Ink, w float32) {
	r := s.routing
	arrow := "▾"
	if r.setupFolded {
		arrow = "▸"
	}
	ui.Column(c).Width(w).Margin(8, 0, 0, 0).Border(1.5, k.Hair2).Background(k.Paper2).Children(func() {
		tapFeel(ui.Text(c, Caps(arrow+" Setup terminal · every button above lands on one line here · the phone drives the same PTY")).
			Font(Mono).FontSize(8.5).LetterSpacing(1).TextColor(k.InkSoft).Padding(6, 10).Label("Setup terminal").
			OnClick(func() { r.setupFolded = !r.setupFolded }), k.Ink, 0)
		if r.setupFolded {
			return
		}
		card := ""
		if s.setupRun != nil {
			card = s.setupRun.card
		}
		if card == "" && s.Workspace != nil {
			for _, n := range s.Workspace.Nodes {
				if n.Kind == "terminal" && n.Preset == "Shell" && n.Name == "Setup" {
					card = n.ID
				}
			}
		}
		if card == "" {
			ui.Text(c, "the Setup card appears on the canvas the first time a button needs it").Font(Sans).FontSize(11).TextColor(k.Muted).Padding(6, 10)
			return
		}
		// The same screen the first run shows (SetupScreen.tsx).
		ui.Box(c).Size(w-3, 240).Clip().Children(func() {
			s.m17SetupPane(c, k, card, w-3, 240, false)
		})
	})
}
