package app

import (
	"fmt"
	"strings"

	"github.com/egoist/mygo/ui"
)

// THE CONSOLE'S BAR, ITS RIGHT SIDE, AS THE DESKTOP'S (console/ConsoleHeaderTools.tsx;
// owner 2026-12-05: the console's Devices level works as the desktop's): the
// search box with its `/` and the BOARD it drops (BoardSearch.tsx, RosterPanel
// popover), the account's avatar, and ⋯ (HeaderMore.tsx) — the desktop's order
// (header.go). The rows are drawn with the desktop's own board pieces
// (p7RowShell, p7Chip, p7ElementTile, the faces) and ⋯ with its menu's rows.

// PageFullscreen is the page's full screen (fullscreen.ts), nil where there is none.
type PageFullscreen interface {
	Offered() bool
	On() bool
	Toggle()
}

// consoleFind is ConsoleSearch's state.
type consoleFind struct {
	open      bool
	query     string
	kind      string // all agent browser note
	active    int    // the row the keys stand on, in consoleOfKind(found, kind); -1 none
	lastQuery string
	scroll    ui.ScrollState
	refocus   bool
}

// consoleSearchW is .cr-board-box: 210 wide, 150 where the bar is crowded (max-width 900), 320 open.
func consoleSearchW(w float32, open bool) float32 {
	switch {
	case open:
		return 320
	case w <= 900:
		return 150
	}
	return 210
}

// Where each tool stands from the bar's right: ⋯ at 16, the avatar's 40 (its -8 right margin) 8 before it, the box 8 before that.
const (
	consoleMoreRight   = 16
	consoleAcctRight   = consoleMoreRight + 30 + 8 - 8
	consoleSearchRight = consoleAcctRight + 40 + 8
)

// consoleRows is every row the canvas's machines give (the canvas's own lock held).
func (a *ConsoleApp) consoleRows() []consoleRow {
	a.mu.Lock()
	defer a.mu.Unlock()
	return consoleSearchRows(a.devices.Machines)
}

func (a *ConsoleApp) openFind() {
	a.closeMenu()
	a.moreOpen = false
	a.find.open, a.find.refocus = true, true
}

func (a *ConsoleApp) closeFind() {
	a.find = consoleFind{active: -1, kind: "all"}
}

// pickFind is a row pressed or Enter: the search closes and the row's own place opens (pickRow).
func (a *ConsoleApp) pickFind(r consoleRow) {
	a.closeFind()
	if r.kind == "agent" {
		a.C.Runtime.OpenAt(r.machine, r.workspace, "agents", r.agent, "")
		return
	}
	a.C.Runtime.OpenAt(r.machine, r.workspace, "items", "", r.item)
}

// headerTools draws the box, the avatar and ⋯ on the bar (w wide), and hears `/`.
func (a *ConsoleApp) headerTools(c *ui.Context, k Ink, w float32, username string, rows []consoleRow) {
	f := &a.find
	if f.kind == "" {
		f.kind = "all"
	}
	// `/` from anywhere that is not a text field (BoardSearch.tsx · isBoardKey).
	if !f.open && !a.menuOpen && !a.moreOpen && !a.devices.skinSheet && a.devices.teams.device == nil {
		c.OnWindowShortcut(0, ui.KeySlash, a.openFind)
	}
	// A new query starts the list at its top, every kind showing again.
	if f.query != f.lastQuery {
		f.lastQuery, f.kind, f.active = f.query, "all", -1
		if strings.TrimSpace(f.query) != "" {
			f.active = 0
		}
		f.scroll.Y = 0
	}
	a.searchBox(c, k, w, rows)
	// The app's avatar, in a finger's box: the console holds its own controls to 40px.
	tapFeel(ui.Box(c).Absolute().Right(consoleAcctRight).Top(4).Size(40, 40).AlignItems(ui.Center).Justify(ui.Center).
		Label("Account @"+username).Key("cd-acct").OnClick(func() {
		a.closeFind()
		a.moreOpen = false
		a.toggleMenu()
	}), k.Ink, 0).Children(func() {
		ui.Box(c).Size(24, 24).Radius(k.R(12)).Background(k.Gold).AlignItems(ui.Center).Justify(ui.Center).Children(func() {
			ui.Text(c, consoleInitials(username)).Font(Mono).FontSize(10).FontWeight(600).TextColor(k.OnGold)
		})
	})
	working, _ := consoleWorking(rows)
	moreBg := k.Card
	if a.moreOpen {
		moreBg = k.GoldSoft
	}
	label := "More"
	tapFeel(ui.Box(c).Absolute().Right(consoleMoreRight).Top(10).Size(30, 28).Background(moreBg).Radius(k.R(6)).Border(1, k.Rule).
		Label(label).Key("cd-more").OnClick(func() {
		was := a.moreOpen
		a.closeFind()
		a.closeMenu()
		a.moreOpen = !was
	}), k.Ink, k.R(6)).Children(func() {
		At(k.Glyph(c, "more", k.Ink, 14), 7, 6)
		// .cr-more-btn.busy: a dot while an agent works anywhere.
		if working > 0 {
			ui.Box(c).Absolute().Right(3).Top(3).Size(6, 6).Radius(k.R(3)).Background(k.SealText)
		}
	})
}

// searchBox is ConsoleSearch's box on the bar: at rest its words, the needs-you count and `/`; open, the field and its ×.
func (a *ConsoleApp) searchBox(c *ui.Context, k Ink, w float32, rows []consoleRow) {
	f := &a.find
	bw := consoleSearchW(w, f.open)
	box := ui.Row(c).Absolute().Right(consoleSearchRight).Top(10).Size(bw, 28).Padding(0, 6, 0, 8).Gap(6).AlignItems(ui.Center).Radius(k.R(6)).Key("cd-find-box")
	if !f.open {
		tapFeel(box.Background(k.Card).Border(1, k.Rule).Label("Search every machine").Tooltip("Search every machine ( / )").OnClick(a.openFind), k.Ink, k.R(6)).Children(func() {
			k.Glyph(c, "search", k.Muted, 14)
			ui.Text(c, "Search agents, browsers, notes…").Font(k.face()).FontSize(14).Italic().TextColor(k.Muted).SingleLine().Grow(1).Shrink(1).MinWidth(0)
			if n := consoleWaiting(rows); n > 0 {
				ui.Text(c, fmt.Sprint(n)).Font(Mono).FontSize(10).FontWeight(700).TextColor(k.OnWait).Shrink(0).
					Size(16, 16).TextAlign(ui.Center).LineHeight(1.6).Background(k.WaitFill).Radius(k.R(8)).Tooltip(fmt.Sprintf("%d waiting on you", n))
			}
			if w > 900 {
				ui.Text(c, "/").Font(Mono).FontSize(10).TextColor(k.Muted).Size(18, 17).TextAlign(ui.Center).Shrink(0).
					LineHeight(1.6).Background(k.Paper2).Radius(k.R(3)).Border(1, k.Hair2)
			}
		})
		return
	}
	found := consoleMatch(rows, f.query)
	shown := consoleOfKind(found, f.kind)
	box.Background(k.GlassCard()).InsetShadow(0, 0, 0, 1, k.Ink).OnClick(func() {}).Children(func() {
		k.Glyph(c, "search", k.Ink, 14)
		ui.Box(c).Height(26).Grow(1).MinWidth(0).Children(func() {
			if f.query == "" {
				ui.Text(c, "Search agents, browsers, notes…").Font(k.face()).FontSize(14).Italic().TextColor(k.Muted).SingleLine().
					Absolute().Left(0).Top(3).Right(0)
			}
			in := imeTextInputBase(c.Key("cd-find-query"), &f.query).AutoFocus().Label("Search every machine").Placeholder("Search agents, browsers, notes…").
				PlaceholderColor(ui.Color{}).CaretColor(k.Ink).Height(26).FillWidth().Font(k.face()).FontSize(14).TextColor(k.Ink)
			if f.refocus {
				f.refocus = false
				in.Focus()
			}
			in.OnTextKey(func(tk ui.TextKey) bool {
				switch tk.Key {
				case ui.KeyDown, ui.KeyUp:
					by := 1
					if tk.Key == ui.KeyUp {
						by = -1
					}
					f.active = consoleStep(f.active, len(shown), by)
					return true
				case ui.KeyEnter:
					at := max(f.active, 0)
					if at < len(shown) {
						r := shown[at]
						a.pickFind(r)
						return true
					}
				}
				return false
			})
		})
		label := "Close the search"
		if f.query != "" {
			label = "Clear"
		}
		tapFeel(ui.Box(c).Size(20, 20).Radius(k.R(4)).AlignItems(ui.Center).Justify(ui.Center).Label(label).Key("cd-find-clear").OnClick(func() {
			if f.query != "" {
				f.query, f.refocus = "", true
			} else {
				a.closeFind()
			}
		}), k.Ink, k.R(4)).Children(func() {
			k.CrGlyph(c, "close", k.Muted, 12)
		})
	})
}

// findPop is .cr-board-pop under the bar: the BOARD over every machine the console reads.
// Drawn over the page (after the canvas); a press anywhere else folds it.
func (a *ConsoleApp) findPop(c *ui.Context, k Ink, w, h float32, rows []consoleRow) {
	f := &a.find
	// Esc clears a query first, then folds the list (and is not the canvas's).
	if c.Shortcut(0, ui.KeyEscape) {
		if f.query == "" {
			a.closeFind()
			return
		}
		f.query, f.refocus = "", true
	}
	ui.Box(c).Absolute().Left(0).Top(HeaderH).Right(0).Bottom(0).ZIndex(57).OnClick(a.closeFind)
	pop := ui.Column(c).Absolute().Top(HeaderH + 6).ZIndex(58).OnClick(func() {})
	pw := min(560, w-24)
	if w <= p6NarrowW {
		pop.Left(8).Right(8)
		pw = w - 16
	} else {
		pop.Right(12).Width(pw)
	}
	found := consoleMatch(rows, f.query)
	searching := strings.TrimSpace(f.query) != ""
	pop.Children(func() { a.boardPanel(c, k, found, searching, pw, min(h*.72, 720)) })
}

// boardPanel is ConsoleHeaderTools.tsx · SearchList: BOARD, its count, the kind chips a
// search shows, and the rows — grouped by kind while searching, the plain board at rest.
func (a *ConsoleApp) boardPanel(c *ui.Context, k Ink, rows []consoleRow, searching bool, w, maxH float32) {
	f := &a.find
	counts := consoleKindCounts(rows)
	kind := f.kind
	if kind != "all" && counts[kind] == 0 {
		kind = "all"
	}
	var entries []consoleEntry
	if searching {
		entries = consoleEntries(rows, kind, p7SectionCap)
	} else {
		for i, r := range consoleOfKind(rows, kind) {
			entries = append(entries, consoleEntry{kind: "row", row: r, at: i})
		}
	}
	inner := w - 26
	chips := searching && len(rows) > 0
	chrome := float32(2 + 11 + 13 + 25 + 10)
	if chips {
		chrome += 22 + 10
	}
	ui.Column(c).Width(w).MaxHeight(maxH).Padding(11, 13, 13, 13).Gap(10).Background(k.GlassCard()).Radius(k.R(12)).InsetShadow(0, 0, 0, 1, k.Hair2).
		Shadow(0, 1, 2, 0, k.shadow(ui.RGB(40, 30, 15).Alpha(.06))).Shadow(0, 10, 28, 0, k.shadow(ui.RGB(40, 30, 15).Alpha(.1))).Key("cd-board").Children(func() {
		// .tf-head
		ui.Row(c).Width(inner).Height(25).Gap(8).AlignItems(ui.Center).Children(func() {
			k.CrGlyph(c, "agent", k.Ink, 14)
			ui.Text(c, "BOARD").Font(k.face()).FontSize(18).FontWeight(600).TextColor(k.Ink).Grow(1).Basis(0).NoWrap()
			ui.Text(c, consoleBoardCount(rows, searching)).Font(Mono).FontSize(11).TextColor(k.Muted).TextAlign(ui.End).Grow(1).Basis(0).SingleLine().Margin(0, 4, 0, 0)
		})
		if chips {
			ui.Row(c).Width(inner).Gap(4).Wrap().Role(ui.RoleTabList).Label("Show").Children(func() {
				for _, kd := range append([]string{"all"}, p7KindOrder...) {
					if kd != "all" && counts[kd] == 0 {
						continue
					}
					label, n := "All", len(rows)
					if kd != "all" {
						label, n = p7KindMany[kd], counts[kd]
					}
					a.kindChip(c, k, label, n, kind == kd, kd)
				}
			})
		}
		ui.Scroll(c).Width(inner).MaxHeight(max(80, maxH-chrome)).TrackScroll(&f.scroll).Key("cd-board-list").InsetShadow(0, 1, 0, 0, k.Hair2).Children(func() {
			ui.Column(c).Width(inner).Padding(1, 0, 0, 0).Role(ui.RoleList).Label("Found").Children(func() {
				if len(rows) == 0 {
					say := "No agents yet."
					if searching {
						say = "Nothing matches “" + strings.TrimSpace(f.query) + "”."
					}
					ui.Text(c, say).Font(Mono).FontSize(11).TextColor(k.Muted).Padding(8, 10).Wrap().Width(inner)
					return
				}
				for _, e := range entries {
					a.boardEntry(c, k, e, inner)
				}
			})
		})
	})
}

// kindChip is .roster-kind: a pill, ink when on.
func (a *ConsoleApp) kindChip(c *ui.Context, k Ink, label string, n int, on bool, kd string) {
	bg, fg, edge, num := k.Card, k.InkSoft, k.Hair2, k.Muted
	if on {
		bg, fg, edge, num = k.Ink, k.Paper, k.Ink, k.Paper3
	}
	tapFeel(ui.Row(c).Height(22).Padding(0, 9).Gap(6).Radius(k.R(11)).Background(bg).InsetShadow(0, 0, 0, 1, edge).AlignItems(ui.Center).
		Role(ui.RoleTab).AccessSelected(on).Label(label).Key("cd-kind-"+kd).OnClick(func() { a.find.kind, a.find.active, a.find.scroll.Y = kd, -1, 0 }), k.Ink, k.R(11)).Children(func() {
		ui.Text(c, Caps(label)).Font(Mono).FontSize(11).LetterSpacing(.44).TextColor(fg).NoWrap()
		ui.Text(c, fmt.Sprint(n)).Font(Mono).FontSize(11).TextColor(num).NoWrap()
	})
}

// boardEntry draws one entry: a kind's head, a row, or "All N agents →".
func (a *ConsoleApp) boardEntry(c *ui.Context, k Ink, e consoleEntry, w float32) {
	switch e.kind {
	case "head":
		ui.Row(c).Width(w).Height(28).Padding(6, 10, 4, 10).Gap(8).AlignItems(ui.End).Background(k.Card).BorderWidth(0, 0, 1, 0).BorderColor(k.Hair2).Children(func() {
			word := p7KindMany[e.of]
			ui.Text(c, strings.ToUpper(word[:1])+word[1:]).Font(k.face()).FontSize(13).FontWeight(600).LetterSpacing(.13).TextColor(k.Ink).NoWrap()
			ui.Text(c, fmt.Sprint(e.count)).Font(Mono).FontSize(11).TextColor(k.Muted).NoWrap()
		})
	case "more":
		label := fmt.Sprintf("All %d %s →", e.count, p7KindMany[e.of])
		of := e.of
		tapFeel(ui.Text(c, label).Font(Mono).FontSize(11).TextColor(k.SealText).Padding(6, 10).Width(w).BorderWidth(0, 0, 1, 0).BorderColor(k.Hair).
			Label(label).OnClick(func() { a.find.kind, a.find.active, a.find.scroll.Y = of, -1, 0 }), k.Ink, 0)
	case "row":
		r := e.row
		active := e.at == a.find.active
		if r.kind == "agent" {
			a.agentResult(c, k, r, active, w)
		} else {
			a.elementResult(c, k, r, active, w)
		}
	}
}

// agentResult is ConsoleHeaderTools.tsx · AgentResult, drawn as the desktop's AgentRow:
// the rail by phase, the face, the chips, and its latest line with the phase's word.
func (a *ConsoleApp) agentResult(c *ui.Context, k Ink, r consoleRow, active bool, w float32) {
	phase, word := consolePhaseOf(r.status)
	body := w - 23 - 24 - 9
	p7RowShell(c, k, p7PhaseColor(k, phase), active, r.name, func() { a.pickFind(r) }, func() {
		a.devices.inkFace(c, FaceOf(r.agent, r.preset, r.status, r.orch, "small"), 24, r.status)
		ui.Column(c).Width(body).Gap(3).Children(func() {
			p7NameLine(c, r.name, func() {
				p7Chip(c, k, r.preset, false)
				if r.orch {
					p7Chip(c, k, "ORCH", false)
				}
				p7Chip(c, k, r.workspaceName, true)
				p7Chip(c, k, r.machineName, false).Tooltip(r.machineName)
			})
			if r.line != "" || r.word != "" {
				col := k.InkSoft
				switch phase {
				case "working":
					col = k.SealText
				case "waiting":
					col = k.Wait
				}
				ui.Row(c).Width(body).Gap(8).AlignItems(ui.Center).Children(func() {
					if r.line != "" {
						ui.Text(c, r.line).Font(Sans).FontSize(12.5).TextColor(k.InkSoft).SingleLine().Shrink(1).MinWidth(0)
					}
					ui.Text(c, word).Font(Mono).FontSize(8).LetterSpacing(.64).TextColor(col).NoWrap().Shrink(0)
				})
			}
		})
	}).Key("cd-row-" + r.key)
}

// elementResult is ConsoleHeaderTools.tsx · ElementResult (NoteRow/BrowserRow): the tile, the kind chip, where it is.
func (a *ConsoleApp) elementResult(c *ui.Context, k Ink, r consoleRow, active bool, w float32) {
	body := w - 23 - 24 - 9
	p7RowShell(c, k, k.Moss, active, r.name, func() { a.pickFind(r) }, func() {
		p7ElementTile(c, k, r.kind)
		ui.Column(c).Width(body).Gap(3).Children(func() {
			p7NameLine(c, r.name, func() {
				p7Chip(c, k, strings.ToUpper(r.kind), false)
				p7Chip(c, k, r.workspaceName, true)
				p7Chip(c, k, r.machineName, false).Tooltip(r.machineName)
			})
			if r.line != "" {
				ui.Text(c, r.line).Font(Mono).FontSize(11).TextColor(k.InkSoft).SingleLine().Width(body)
			}
		})
	}).Key("cd-row-" + r.key)
}

// moreMenu is ConsoleMore's menu (HeaderMore.tsx's look, the desktop's rows): what works
// with no machine entered — how many agents work, Account & security, the skin, full
// screen where the browser offers it, Refresh. A row pressed closes it.
func (a *ConsoleApp) moreMenu(c *ui.Context, k Ink, w, h float32, rows []consoleRow) {
	if c.Shortcut(0, ui.KeyEscape) {
		a.moreOpen = false
		return
	}
	s := &a.devices
	sh := &s.shell
	width := min(max(250, 48+sh.moreWidest), w-16)
	sh.moreWidest = 0
	working, total := consoleWorking(rows)
	row := func(icon, label string, on bool, press func()) {
		s.moreItem(c, k, icon, label, on, true, func() {
			a.moreOpen = false
			press()
		}, nil)
	}
	ui.Box(c).Absolute().Left(0).Top(0).Size(w, h).ZIndex(100).OnClick(func() { a.moreOpen = false }).Children(func() {
		menu := ui.Column(c).Absolute().Top(44).Right(consoleMoreRight).Width(width).Padding(4).Background(k.Card).Radius(k.R(12)).
			Border(1, k.Hair2).Shadow(0, 10, 28, 0, k.shadow(k.Shadow)).Key("cd-more-menu")
		k.Panel(menu, "menu").OnClick(func() {}).Children(func() {
			ui.Row(c).FillWidth().Padding(7, 8, 8, 8).Gap(8).AlignItems(ui.Center).Children(func() {
				phase := "idle"
				if working > 0 {
					phase = "thinking"
				}
				s.inkFace(c, FaceOf("cookrew", "", InkStatus(phase), false, "mini"), 14, InkStatus(phase))
				ui.Text(c, fmt.Sprintf("%d/%d WORKING", working, total)).Font(Mono).FontSize(10).LetterSpacing(1).TextColor(k.InkSoft).NoWrap()
			})
			ui.Box(c).FillWidth().Height(1).Background(k.Rule).Margin(0, 0, 4, 0)
			row("lock", "Account & security", false, func() { a.C.Visit(a.C.Config.AccountPage()) })
			row("skin", "Skin: "+skinName(skinFrom(a.Skin))+"…", false, s.showSkinSheet)
			if fs := a.Fullscreen; fs != nil && fs.Offered() {
				on := fs.On()
				label := "Full screen"
				if on {
					label = "Exit full screen"
				}
				row("fullscreen", label, on, fs.Toggle)
			}
			row("expand", "Refresh", false, a.C.Devices.Refresh)
		})
	})
}
