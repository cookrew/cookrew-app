package app

import (
	"context"
	"fmt"
	"slices"
	"strings"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// p7BoardPop is .cr-board-pop: what the box can do, then RosterPanel (popover).
func (s *Store) p7BoardPop(c *ui.Context, k Ink, b *boardPanel, w, h float32, actions []boardAction) {
	pw := min(560, w-24)
	ui.Column(c).Absolute().Right(12).Top(55).Width(pw).OnClick(func() {}).Children(func() {
		// .cr-board-actions: flush over the panel, the rule's 2px on three sides, 6 in, rows 2 apart.
		if len(actions) > 0 {
			ui.Column(c).Width(pw).Padding(8, 8, 6, 8).Gap(2).Background(k.Card).
				DrawOver(func(p *ui.Painter, r ui.Rect) {
					p.Fill(ui.Rect{X: r.X, Y: r.Y, W: r.W, H: 2}, k.Rule, 0)
					p.Fill(ui.Rect{X: r.X, Y: r.Y + 2, W: 2, H: r.H - 2}, k.Rule, 0)
					p.Fill(ui.Rect{X: r.X + r.W - 2, Y: r.Y + 2, W: 2, H: r.H - 2}, k.Rule, 0)
				}).Children(func() {
				for _, a := range actions {
					// .cr-board-action: 16 | the verb | its hint at .65, 8 apart, 8 in.
					ui.Row(c).Width(pw-16).Height(31).Padding(0, 8).Gap(8).Radius(4).AlignItems(ui.Center).Label(a.label).OnClick(func() { s.closeBoard(); a.run() }).Children(func() {
						ui.Box(c).Size(16, 16).Shrink(0).AlignItems(ui.Center).Justify(ui.Center).Children(func() { CrGlyph(c, "plus", k.Ink, 14) })
						ui.Text(c, a.label).Font(Sans).FontSize(12).FontWeight(700).TextColor(k.Ink).NoWrap()
						ui.Text(c, a.hint).Font(Sans).FontSize(12).TextColor(k.Ink).Opacity(.65).SingleLine().Shrink(1).MinWidth(0)
					})
				}
			})
		}
		s.p7RosterPanel(c, k, b, pw, min(h*.72, 720), len(actions))
	})
}

// p7RosterPanel is RosterPanel.tsx, variant popover, w wide and at most maxH tall.
func (s *Store) p7RosterPanel(c *ui.Context, k Ink, b *boardPanel, w, maxH float32, actionCount int) {
	st := &b.p7
	if !st.set || st.filterFor != s.List.ActiveID {
		st.filter, st.filterFor, st.set = p7DefaultFilter(s.List.ActiveID), s.List.ActiveID, true
	}
	inner := w - 26
	searching := strings.TrimSpace(b.query) != ""
	all := s.boardRows(b)
	agents := s.p7Rows(all)
	var items []boardRow
	for _, r := range all {
		if r.kind != "agent" {
			items = append(items, r)
		}
	}
	// The facets speak for the whole crew of the loaded workspace, whatever
	// the search has narrowed the list to (RosterPanel.tsx · facets from `all`).
	crew := agents
	if searching {
		query, hits := b.query, b.hits
		b.query, b.hits = "", nil
		crew = s.p7Rows(s.boardRows(b))
		b.query, b.hits = query, hits
	}
	var scoped []p7Row
	for _, r := range crew {
		if s.List.ActiveID == "" || r.workspace == s.List.ActiveID {
			scoped = append(scoped, r)
		}
	}
	var filtered []p7Row
	for _, r := range agents {
		if st.filter.passes(r) {
			filtered = append(filtered, r)
		}
	}
	counts := map[string]int{"agent": len(filtered)}
	for _, it := range items {
		counts[it.kind]++
	}
	kind := st.kind
	if kind == "" || (kind != "all" && counts[kind] == 0) {
		kind = "all"
	}
	active := 0
	for _, r := range agents {
		if r.active {
			active++
		}
	}
	var entries []p7Entry
	quietN := 0
	if searching {
		entries = p7SearchEntries(filtered, items, kind)
	} else {
		live, quiet := p7Split(filtered)
		quietN = len(quiet)
		for _, r := range live {
			entries = append(entries, p7Entry{kind: "agent", agent: r})
		}
		if s.Workspace != nil {
			for _, card := range s.Workspace.Nodes {
				if card.Kind == "terminal" {
					continue
				}
				if r, ok := boardArtifact(card, s.List.ActiveID, nil); ok {
					entries = append(entries, p7Entry{kind: "element", item: r})
				}
			}
		}
		if st.showQuiet {
			for _, r := range quiet {
				entries = append(entries, p7Entry{kind: "agent", agent: r})
			}
		}
	}
	groups := p7Facets(scoped, &st.filter)

	// The room the list may take: the panel's height less its edges and the rows above and below.
	chrome := float32(2 + 10 + 12 + 25)
	ui.Column(c).Width(w).MaxHeight(maxH).Padding(11, 13, 13, 13).Gap(10).Background(k.Card).Radius(12).InsetShadow(0, 0, 0, 1, k.Hair2).
		Shadow(0, 1, 2, 0, ui.RGB(40, 30, 15).Alpha(.06)).Shadow(0, 10, 28, 0, ui.RGB(40, 30, 15).Alpha(.1)).Key("board-panel").Children(func() {
		// .tf-head
		ui.Row(c).Width(inner).Height(25).Gap(8).AlignItems(ui.Center).Children(func() {
			CrGlyph(c, "agent", k.Ink, 14)
			ui.Text(c, "BOARD").Font(Serif).FontSize(18).FontWeight(600).TextColor(k.Ink).Grow(1).Basis(0).NoWrap()
			count := fmt.Sprintf("%d active · %d total", active, len(agents))
			if searching {
				count = p7FoundWords(counts)
			}
			ui.Text(c, count).Font(Mono).FontSize(11).TextColor(k.Muted).TextAlign(ui.End).Grow(1).Basis(0).SingleLine().Margin(0, 4, 0, 0)
			s.boardSelectButton(c, k, b)
		})
		// StrayPanes
		if !searching && len(b.strays) > 0 {
			ui.Column(c).Width(inner).Gap(6).Children(func() { s.boardStrays(c, k, b) })
			chrome += 10 + 40*float32(len(b.strays)) + 16
		}
		// FacetBar: the popover is the hot search; at rest only the chips that are on.
		if s.p7FacetBar(c, k, st, groups, inner) {
			chrome += 10 + 18
		}
		// The kinds a search found.
		if searching && len(filtered)+len(items) > 0 {
			chrome += 10 + 22
			ui.Row(c).Width(inner).Gap(4).Wrap().Children(func() {
				for _, kd := range append([]string{"all"}, p7KindOrder...) {
					if kd != "all" && counts[kd] == 0 {
						continue
					}
					n := counts[kd]
					label := "All"
					if kd == "all" {
						n = len(filtered) + len(items)
					} else {
						label = p7KindMany[kd]
					}
					s.p7KindChip(c, k, b, label, n, kind == kd, kd)
				}
			})
		}
		edit := float32(0)
		if b.pick.editing {
			edit = 10 + 36
			if st.save != nil {
				edit += 10 + 42
			}
		}
		toast := float32(0)
		if b.message != "" {
			toast = 10 + 50
		}
		listMax := max(80, maxH-chrome-edit-toast)
		switch {
		case len(agents) == 0 && len(items) == 0:
			ui.Text(c, "No agents yet.").Font(Mono).FontSize(11).TextColor(k.Muted).Padding(8, 10)
		default:
			ui.Scroll(c).Width(inner).MaxHeight(listMax).TrackScroll(&b.scroll).Key("board-results").InsetShadow(0, 1, 0, 0, k.Hair2).Children(func() {
				ui.Column(c).Width(inner).Padding(1, 0, 0, 0).Children(func() {
					if searching && len(filtered)+len(items) == 0 && actionCount == 0 && !b.loading && !b.searching {
						ui.Text(c, "Nothing matches “"+strings.TrimSpace(b.query)+"” — in any agent's name, current task or checkpoint history, or in this workspace's browsers and notes.").
							Font(Mono).FontSize(11).TextColor(k.Muted).Padding(8, 10).Wrap().Width(inner)
					}
					for _, e := range entries {
						s.p7BoardEntry(c, k, b, e, inner)
					}
					if quietN > 0 {
						label := fmt.Sprintf("+ %d QUIET · SHOW", quietN)
						if st.showQuiet {
							label = fmt.Sprintf("HIDE %d QUIET", quietN)
						}
						ui.Box(c).Width(inner).Padding(9).Background(k.Paper2).BorderWidth(0, 0, 1, 0).BorderColor(k.Hair2).AlignItems(ui.Center).
							Label(label).OnClick(func() { st.showQuiet = !st.showQuiet }).Children(func() {
							ui.Text(c, label).Font(Mono).FontSize(8.5).LetterSpacing(.51).TextColor(k.Muted).NoWrap()
						})
					}
					if b.loading || b.searching {
						ui.Text(c, "Searching the board…").Font(Mono).FontSize(11).TextColor(k.Muted).Padding(8, 10)
					}
				})
			})
		}
		s.boardEditBar(c, k, b)
		if b.pick.editing && st.save != nil {
			s.p7TeamSaveBar(c, k, b, inner)
		}
		if b.message != "" {
			ui.Text(c, b.message).Font(Mono).FontSize(11.5).TextColor(k.Ink).Padding(9.5, 11.5).Margin(0, 10, 0, 10).Width(inner-20).Wrap().
				Background(k.Paper2).Radius(4).InsetShadow(0, 0, 0, 1.5, k.SealText)
		}
	})
}

// p7BoardEntry draws one entry of the list.
func (s *Store) p7BoardEntry(c *ui.Context, k Ink, b *boardPanel, e p7Entry, w float32) {
	switch e.kind {
	case "agent":
		s.p7AgentRow(c, k, b, e.agent, w)
	case "element":
		r := e.item
		open := func() {
			if b.pick.editing {
				b.pick.toggle(r.id)
				return
			}
			s.openBoardRow(b, r)
		}
		card := s.itemCard(r.id)
		if r.kind == "browser" && card != nil {
			s.p7BrowserRow(c, k, b, *card, s.workspaceName(r.workspace), w, open)
			return
		}
		s.p7NoteRow(c, k, b, r, card, w, open)
	case "head":
		ui.Row(c).Width(w).Height(28).Padding(6, 10, 4, 10).Gap(8).AlignItems(ui.End).Background(k.Card).BorderWidth(0, 0, 1, 0).BorderColor(k.Hair2).Children(func() {
			word := p7KindMany[e.of]
			ui.Text(c, strings.ToUpper(word[:1])+word[1:]).Font(Serif).FontSize(13).FontWeight(600).LetterSpacing(.13).TextColor(k.Ink).NoWrap()
			ui.Text(c, fmt.Sprint(e.count)).Font(Mono).FontSize(11).TextColor(k.Muted).NoWrap()
		})
	case "more":
		label := fmt.Sprintf("All %d %s →", e.count, p7KindMany[e.of])
		ui.Text(c, label).Font(Mono).FontSize(11).TextColor(k.SealText).Padding(6, 10).Width(w).BorderWidth(0, 0, 1, 0).BorderColor(k.Hair).
			Label(label).OnClick(func() { b.p7.kind = e.of; b.scroll.Y = 0 })
	}
}

// p7FacetBar is FacetBar; it reports whether it drew a row.
func (s *Store) p7FacetBar(c *ui.Context, k Ink, st *p7BoardState, groups []p7FacetGroup, w float32) bool {
	type shown struct {
		g    p7FacetGroup
		item p7FacetItem
	}
	var chips []shown
	on := false
	for _, g := range groups {
		if len(*g.field) > 0 {
			on = true
		}
		for _, it := range g.items {
			v := it.value
			if it.id != "" {
				v = it.id
			}
			if !st.hot && !slices.Contains(*g.field, v) {
				continue
			}
			chips = append(chips, shown{g, it})
		}
	}
	if !on && len(chips) == 0 {
		return false
	}
	ui.Row(c).Width(w).Gap(4).Wrap().Padding(0, 2).Key("board-facets").Children(func() {
		if on {
			p7Chip(c, k, "CLEAR", false).Label("CLEAR").OnClick(func() { st.filter, st.hot = p7Filter{}, false })
		}
		for _, ch := range chips {
			v := ch.item.value
			if ch.item.id != "" {
				v = ch.item.id
			}
			field := ch.g.field
			label := fmt.Sprintf("%s %d", ch.item.value, ch.item.count)
			p7Chip(c, k, label, false).Label(label).OnClick(func() {
				st.hot = true
				if i := slices.Index(*field, v); i >= 0 {
					*field = slices.Delete(slices.Clone(*field), i, i+1)
				} else {
					*field = append(slices.Clone(*field), v)
				}
			})
		}
	})
	return true
}

// p7KindChip is .roster-kind in the ink: a pill, ink when on.
func (s *Store) p7KindChip(c *ui.Context, k Ink, b *boardPanel, label string, n int, on bool, kd string) {
	bg, fg, edge, num := k.Card, k.InkSoft, k.Hair2, k.Muted
	if on {
		bg, fg, edge, num = k.Ink, k.Paper, k.Ink, k.Paper3
	}
	ui.Row(c).Height(22).Padding(0, 9).Gap(6).Radius(11).Background(bg).InsetShadow(0, 0, 0, 1, edge).AlignItems(ui.Center).
		Label(label).OnClick(func() { b.p7.kind = kd; b.scroll.Y = 0 }).Children(func() {
		ui.Text(c, Caps(label)).Font(Mono).FontSize(11).LetterSpacing(.44).TextColor(fg).NoWrap()
		ui.Text(c, fmt.Sprint(n)).Font(Mono).FontSize(11).TextColor(num).NoWrap()
	})
}

// p7TeamSaveBar is TeamSaveBar.tsx under the edit bar: the name, CANCEL, SAVE TEAM.
func (s *Store) p7TeamSaveBar(c *ui.Context, k Ink, b *boardPanel, w float32) {
	const file = "TeamSaveBar.tsx"
	t := b.p7.save
	cancel := func() { b.p7.save = nil }
	ui.Row(c).Width(w).Padding(6, 10).Gap(6).Wrap().AlignItems(ui.Center).Key("board-team-save").Children(func() {
		in := ui.TextInputBase(c.Key("board-team-name"), &t.name).AutoFocus().Label("Team name").Placeholder(tsw(file, "Team name")).
			PlaceholderColor(k.Muted).CaretColor(k.Ink).Font(Mono).FontSize(12).TextColor(k.Ink).Height(30).Padding(0, 9).
			Background(k.Paper).Radius(3).InsetShadow(0, 0, 0, 1, k.SealText).Grow(1).Basis(160).MinWidth(0)
		if in.Submitted() {
			s.p7SaveTeam(b, t)
		}
		p7Button(c, k, tsw(file, "CANCEL"), false, false, cancel)
		p7Button(c, k, tsw(file, "SAVE TEAM"), true, t.saving || jsTrim(t.name) == "", func() { s.p7SaveTeam(b, t) }).Key("board-team-save-go")
		if t.refused != "" {
			ui.Text(c, t.refused).Font(Mono).FontSize(11).TextColor(k.Wait).Width(w - 20).Wrap()
		}
	})
}

// p7SaveTeam is RosterPanel's onSave: a private save of the pick, said in the panel's toast.
func (s *Store) p7SaveTeam(b *boardPanel, t *teamSave) {
	teams, _ := s.src.(source.Teams)
	name := jsTrim(t.name)
	if teams == nil || t.saving || name == "" {
		return
	}
	t.saving = true
	later(s, time.Minute, func(ctx context.Context) (struct{}, error) { return struct{}{}, teams.TeamSave(ctx, name, t.ids) },
		func(_ struct{}, err error) {
			t.saving = false
			if err != nil {
				t.refused = wordsOf(err)
				return
			}
			if b.p7.save == t {
				b.p7.save = nil
			}
			s.p7Toast(b, tsw("RosterPanel.tsx", "Saved team ")+name+tsw("RosterPanel.tsx", ". New workspace now offers it under FROM TEMPLATE."))
		})
}

// p7Toast is the panel's .roster-toast: five seconds, then gone.
func (s *Store) p7Toast(b *boardPanel, text string) {
	b.message = text
	time.AfterFunc(5*time.Second, func() {
		if s.update == nil {
			return
		}
		s.update(func() {
			if b.message == text {
				b.message = ""
			}
		})
	})
}

// p7BrowserRow is BrowserRow.tsx: the tile, the name and its chips, the still and the page it shows.
func (s *Store) p7BrowserRow(c *ui.Context, k Ink, b *boardPanel, card Card, workspaceName string, w float32, open func()) {
	editing := b.pick.editing
	query := strings.TrimSpace(b.query)
	terms := termsOf(query)
	tab := activeBrowserTab(card)
	tabs := len(browserTabs(card))
	p7RowShell(c, k, k.Moss, editing && b.pick.has(card.ID), card.Name, open, func() {
		if editing {
			boardTick(c, k, b.pick.has(card.ID))
		}
		p7ElementTile(c, k, "browser")
		body := w - 23 - 24 - 9
		if editing {
			body -= 16 + 9
		}
		ui.Column(c).Width(body).Gap(3).Key("browser-row-" + card.ID).Children(func() {
			ui.Row(c).FillWidth().Height(18).Gap(6).AlignItems(ui.Center).Children(func() {
				if query != "" {
					marked(c, k, markParts(card.Name, terms), Mono, 12.5, k.Ink).FontWeight(600).SingleLine().Shrink(1).MinWidth(0)
				} else {
					ui.Text(c, card.Name).Font(Mono).FontSize(12.5).FontWeight(600).TextColor(k.Ink).SingleLine().Shrink(1).MinWidth(0).Margin(1, 0, 0, 0)
				}
				p7Chip(c, k, "BROWSER", false)
				if tabs > 1 {
					p7Chip(c, k, fmt.Sprintf("%d TABS", tabs), false)
				}
				p7Chip(c, k, workspaceName, true)
			})
			ui.Row(c).Width(body).Gap(10).AlignItems(map[bool]ui.Align{true: ui.Start, false: ui.Center}[query != ""]).Children(func() {
				if img := s.browserStill(card.ID); img != nil {
					ui.Image(c, img).Size(108, 60).Fit(ui.Cover).InsetShadow(0, 0, 0, 1, k.Hair2).Label(card.Name)
				} else {
					ui.Box(c).Size(108, 60).Background(k.Paper).InsetShadow(0, 0, 0, 1, k.Hair2).AlignItems(ui.Center).Justify(ui.Center).Children(func() {
						CrGlyph(c, "browser", k.Dim, 15.4)
					})
				}
				if query == "" {
					spans := []ui.Span{{Text: tab.URL, Font: Mono, Size: 11, Color: k.InkSoft}}
					if tab.Title != "" {
						spans = []ui.Span{{Text: tab.Title, Font: Mono, Size: 11, Color: k.InkSoft}, {Text: " — " + tab.URL, Font: Mono, Size: 11, Color: k.Muted}}
					}
					ui.RichText(c, spans...).SingleLine().Grow(1).MinWidth(0)
					return
				}
				lines, hidden := siteLines(card, query, sitesShown)
				// .ags-sites: each site 10 in, the showing tab's seal dot at its top left.
				sw := body - 108 - 10
				ui.Column(c).Width(sw).Gap(5).Children(func() {
					for _, l := range lines {
						site := ui.Column(c).Width(sw).Gap(1).Padding(0, 0, 0, 10)
						if l.active {
							site.DrawOver(func(p *ui.Painter, r ui.Rect) {
								p.FillPath(new(ui.Path).Circle(r.X+2.5, r.Y+8.5, 2.5), k.Seal)
							})
						}
						site.Children(func() {
							if len(l.title) > 0 {
								marked(c, k, l.title, Serif, 13, k.Ink).SingleLine().Width(sw - 10)
							}
							marked(c, k, l.url, Mono, 11, k.InkSoft).MaxLines(2).Width(sw - 10)
						})
					}
					if hidden > 0 {
						site := "sites"
						if hidden == 1 {
							site = "site"
						}
						ui.Text(c, fmt.Sprintf("+ %d more %s", hidden, site)).Font(Mono).FontSize(10.5).TextColor(k.Muted).Margin(0, 0, 0, 10)
					}
				})
			})
		})
	})
}
