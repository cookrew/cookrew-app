package app

import (
	"context"
	"errors"
	"slices"
	"strings"

	"github.com/cookrew/cookrew-app/native/core/source"

	"github.com/egoist/mygo/ui"
)

// The card edit menu (CardMenu.tsx, card-affordances.ts; styles.css ·
// .cr-cardmenu): right-click or a long press on an agent, or ⋯ in its full
// view. RENAME, SAVE ROLE ▸, FORK ▸ (from a checkpoint), WORKDIR ▸ (respawns
// it there), LANE ▸ (a worktree of its own). Modeless: an outside press or
// Escape dismisses it.

const (
	menuW = 252.0
	menuH = 340.0
)

type cardMenu struct {
	id    string
	x, y  float32
	mode  string // root rename role fork workdir lane
	draft string
	busy  bool
	error string
	// The checkpoint picker: newest first; one armed.
	turns   []source.TurnRecord
	loaded  bool
	loadErr string
	picked  *source.TurnRecord
	role    string
	// LanePane (p7_lane_pane.go): the lanes, asked once a visit, and the last answer.
	p7Lanes      []source.LaneInfo
	p7LanesAsked bool
	p7Answer     *source.LandResult
}

// cardCan is card-affordances.ts · CardAffordances.
type cardCan struct{ rename, role, fork, workdir, lane bool }

func cardAffordances(n *Card, listTurns, roleFromCheckpoint bool) cardCan {
	if n == nil {
		return cardCan{}
	}
	terminal := n.Kind == "terminal"
	remote := n.served()
	fork := terminal && !remote && listTurns
	return cardCan{
		rename:  true,
		fork:    fork,
		role:    fork && roleFromCheckpoint && strings.TrimSpace(n.Command) != "",
		workdir: terminal && !remote,
		lane:    terminal && !remote,
	}
}

// cardMenuPress opens id's menu where e was right-clicked or long-pressed
// (App.tsx · onStageContextMenu and the touch long press).
func (s *Store) cardMenuPress(e ui.Element, id string) {
	px, py, _ := e.PointerPosition()
	if e.RightClicked() || e.LongPressed() {
		x, y := e.LocalToWindow(px, py)
		s.openCardMenu(id, x, y)
	}
}

// fullMoreRows is what the agent in full adds to ⋯ (TerminalOverlay.tsx):
// its name, Rename (the head's own field) and Role, fork, lane… (this menu).
func (s *Store) fullMoreRows(c *ui.Context, k Ink, w float32) {
	a, _ := s.fullAgent()
	if a == nil {
		return
	}
	id, name := a.ID, a.Name
	ui.Text(c, name).Font(Mono).FontSize(9).LetterSpacing(0.9).TextColor(k.Muted).Padding(6, 8, 2, 8).SingleLine()
	row := func(icon, label string, do func()) {
		ui.Row(c).FillWidth().Height(32).Padding(0, 8).Gap(9).AlignItems(ui.Center).Label(label).OnClick(do).Children(func() {
			CrGlyph(c, icon, k.Ink, 13)
			ui.Text(c, label).Font(Serif).FontSize(13).TextColor(k.Ink)
		})
	}
	row("note", "Rename", func() {
		s.moreOpen = false
		s.startRename(id, name)
	})
	row("fork", "Role, fork, lane…", func() {
		s.moreOpen = false
		s.openCardMenu(id, w-16-250, 44)
	})
	s.fullTranslateRows(c, k)
	ui.Box(c).FillWidth().Height(1).Background(k.Hair2).Margin(2, 0)
}

// openCardMenu opens the menu for id at the pointer.
func (s *Store) openCardMenu(id string, x, y float32) {
	s.cards.menu = &cardMenu{id: id, x: x, y: y, mode: "root"}
}

func (m *cardMenu) goTo(mode string, n *Card) {
	*m = cardMenu{id: m.id, x: m.x, y: m.y, mode: mode}
	if mode == "rename" {
		m.draft = n.Name
	}
}

func shortDir(dir string) string {
	var parts []string
	for _, p := range strings.Split(dir, "/") {
		if p != "" {
			parts = append(parts, p)
		}
	}
	if len(parts) <= 2 {
		return dir
	}
	return "…/" + strings.Join(parts[len(parts)-2:], "/")
}

func laneSub(n *Card) string {
	if l := n.LaneLast; l != nil && !l.OK && l.Reason != "nothing" {
		return l.Reason
	}
	if n.LaneAutoLand {
		return "auto-land on"
	}
	if strings.Contains(n.Cwd, "/.claude/worktrees/") {
		return "in a lane"
	}
	return "shared tree"
}

// workspaceDirs is the dirs of the workspace in front.
func (s *Store) workspaceDirs() []string {
	for _, w := range s.List.Workspaces {
		if w.ID == s.List.ActiveID {
			return w.Dirs
		}
	}
	return nil
}

// cardMenuView draws the open menu, over everything.
func (s *Store) cardMenuView(c *ui.Context, k Ink, ww, wh float32) {
	m := s.cards.menu
	if m == nil {
		return
	}
	n := s.cardNode(m.id)
	if n == nil {
		s.cards.menu = nil // its card left the canvas
		return
	}
	_, turns := s.src.(source.Turns)
	_, roles := s.src.(source.Roles)
	can := cardAffordances(n, turns, roles)
	left := max(8, min(m.x, ww-menuW-8))
	top := max(8, min(m.y, wh-menuH-8))
	close := func() { s.cards.menu = nil }
	title := map[string]string{"root": n.Name, "rename": "RENAME", "role": "SAVE ROLE", "fork": "FORK FROM CHECKPOINT", "workdir": "WORKDIR", "lane": "LANE"}[m.mode]
	// .cr-cardmenu (the ink leaves it alone): square, on a 2px rule, the rule's 3px offset shadow.
	menu := ui.Column(c).Absolute().Left(left).Top(top).Width(menuW).ZIndex(130).Background(k.Card).Border(2, k.Rule).
		Shadow(3, 3, 0, 0, k.Rule).Key("card-menu").Label("Edit " + n.Name)
	menu.Children(func() {
		ui.Row(c).FillWidth().Padding(6, 8).Gap(6).AlignItems(ui.Center).Children(func() {
			if m.mode != "root" {
				ui.Box(c).Padding(2).Key("menu-back").Label("Back").OnClick(func() { m.goTo("root", n) }).Children(func() { CrGlyph(c, "prev", k.InkSoft, 14) })
			}
			ui.Text(c, Caps(title)).Font(Mono).FontSize(9.5).LetterSpacing(0.76).TextColor(k.Ink).SingleLine().Grow(1).Shrink(1).MinWidth(0)
			ui.Box(c).Padding(2).Key("menu-close").Label("Close").OnClick(close).Children(func() { CrGlyph(c, "close", k.InkSoft, 14) })
		})
		ui.Box(c).FillWidth().Height(2).Background(k.Rule) // .cr-cardmenu-head's 2px rule
		switch m.mode {
		case "root":
			item := func(key, word, sub, mode string) {
				r := ui.Row(c).FillWidth().Padding(9, 10).Gap(8).AlignItems(ui.Baseline).Justify(ui.SpaceBetween).Key(key).Label(word + " " + sub).OnClick(func() {
					m.goTo(mode, n)
				})
				if r.Hovered() {
					r.Background(k.GoldSoft)
				}
				r.Children(func() {
					ui.Text(c, word).Font(Mono).FontSize(9.5).LetterSpacing(0.76).TextColor(k.Ink).NoWrap()
					ui.Text(c, sub).Font(Mono).FontSize(8).LetterSpacing(0.32).TextColor(k.InkSoft).SingleLine().MaxWidth(130)
				})
				ui.Box(c).FillWidth().Height(1).Background(k.Hair2)
			}
			item("menu-rename", "RENAME", n.Name, "rename")
			if can.role {
				item("menu-role", "SAVE ROLE", "from a checkpoint", "role")
			}
			if can.fork {
				item("menu-fork", "FORK", "from a checkpoint", "fork")
			}
			if can.workdir {
				item("menu-workdir", "WORKDIR", shortDir(n.Cwd), "workdir")
			}
			if can.lane {
				item("menu-lane", "LANE", laneSub(n), "lane")
			}
		case "rename":
			s.renamePane(c, k, m, n)
		case "role":
			s.checkpointPick(c, k, m, n, "SAVE", "No checkpoints recorded yet — roles save from a finished turn.")
		case "fork":
			s.checkpointPick(c, k, m, n, "FORK", "No checkpoints recorded yet — forking starts from a finished turn.")
		case "workdir":
			s.workdirPane(c, k, m, n)
		case "lane":
			s.p7LanePane(c, k, m, n)
		}
		if m.error != "" {
			ui.Text(c, m.error).Font(Mono).FontSize(10).TextColor(k.Wait).Wrap().Padding(0, 10, 8, 10).Label("alert: " + m.error)
		}
	})
	if menu.PressedOutside() || c.Shortcut(0, ui.KeyEscape) {
		close()
	}
}

func menuHint(c *ui.Context, k Ink, text string) {
	ui.Text(c, text).Font(Mono).FontSize(9.5).LineHeight(1.4).TextColor(k.InkSoft).Wrap().Padding(8, 10)
}

func menuInput(c *ui.Context, k Ink, key string, value *string, placeholder, label string) ui.Element {
	return ui.TextInputBase(c.Key(key), value).Placeholder(placeholder).Font(Mono).FontSize(12).TextColor(k.Ink).PlaceholderColor(k.Muted).
		CaretColor(k.Ink).Grow(1).Shrink(1).MinWidth(0).Padding(4, 6).Radius(4).InsetShadow(0, 0, 0, 1, k.Hair2).Label(label).AutoFocus()
}

func menuButton(c *ui.Context, k Ink, key, word string, disabled bool, do func()) {
	b := ui.Box(c).Padding(4, 8).Radius(4).Background(k.Ink).Key(key).Label(word).Children(func() {
		ui.Text(c, word).Font(Mono).FontSize(9.5).LetterSpacing(0.76).TextColor(k.Paper).NoWrap()
	})
	if disabled {
		b.Opacity(0.45)
	} else {
		b.OnClick(do)
	}
}

// renamePane is RenamePane: Enter or SAVE commits through the one rename path.
func (s *Store) renamePane(c *ui.Context, k Ink, m *cardMenu, n *Card) {
	submit := func() {
		name := strings.TrimSpace(m.draft)
		if name == "" || m.busy || name == n.Name {
			if name == n.Name {
				s.cards.menu = nil
			}
			return
		}
		src, ok := s.src.(source.Renamer)
		if !ok {
			m.error = "Restart Cookrew to rename here: this build cannot yet."
			return
		}
		m.busy = true
		id := n.ID
		cardCall(s, func(ctx context.Context) (source.RenameOutcome, error) { return src.RenameNode(ctx, id, name) }, func(out source.RenameOutcome, err error) {
			if err != nil {
				out.Error = err.Error()
			}
			if out.OK {
				s.cards.menu = nil
				return
			}
			m.busy, m.error = false, out.Error
		})
	}
	ui.Row(c).FillWidth().Padding(8, 10).Gap(6).AlignItems(ui.Center).Children(func() {
		in := menuInput(c, k, "menu-rename-in", &m.draft, "", "Card name")
		if in.Submitted() {
			submit()
		}
		word := "SAVE"
		if m.busy {
			word = "…"
		}
		menuButton(c, k, "menu-rename-save", word, m.busy || strings.TrimSpace(m.draft) == "", submit)
	})
}

// checkpointPick is CheckpointPick: the turns newest first; a tap arms one, the confirm row acts.
func (s *Store) checkpointPick(c *ui.Context, k Ink, m *cardMenu, n *Card, action, empty string) {
	src, ok := s.src.(source.Turns)
	if !m.loaded && ok {
		m.loaded = true
		id := n.ID
		cardCall(s, func(ctx context.Context) ([]source.TurnRecord, error) { return src.ListTurns(ctx, id) }, func(list []source.TurnRecord, err error) {
			if err != nil {
				m.loadErr = err.Error()
				return
			}
			slices.Reverse(list)
			if list == nil {
				list = []source.TurnRecord{}
			}
			m.turns = list
		})
	}
	switch {
	case m.loadErr != "":
		menuHint(c, k, m.loadErr)
		return
	case m.turns == nil:
		menuHint(c, k, "Loading checkpoints…")
		return
	case len(m.turns) == 0:
		menuHint(c, k, empty)
		return
	}
	needsName := action == "SAVE"
	confirm := func() {
		if m.picked == nil || m.busy || needsName && strings.TrimSpace(m.role) == "" {
			return
		}
		m.busy = true
		rec, name, id := *m.picked, strings.TrimSpace(m.role), n.ID
		cardCall(s, func(ctx context.Context) (struct{}, error) {
			if needsName {
				roles, ok := s.src.(source.Roles)
				if !ok {
					return struct{}{}, errNoRoles
				}
				return struct{}{}, roles.SaveRole(ctx, source.RoleSave{NodeID: id, Name: name, RolePrompt: rec.Prompt, SourceTurnUUID: rec.UUID, SourceTurnPrompt: rec.Prompt})
			}
			index := rec.Index
			return struct{}{}, src.ForkTerminal(ctx, id, &index)
		}, func(_ struct{}, err error) {
			if err != nil {
				m.busy, m.error = false, err.Error()
				return
			}
			s.cards.menu = nil
		})
	}
	ui.Column(c).FillWidth().Padding(8, 10).Gap(6).Children(func() {
		ui.Scroll(c).FillWidth().MaxHeight(180).Children(func() {
			ui.Column(c).FillWidth().Children(func() {
				for _, t := range m.turns {
					armed := m.picked != nil && m.picked.Index == t.Index
					row := ui.Row(c).FillWidth().Padding(5, 4).Gap(8).AlignItems(ui.Baseline).Radius(3).Key("ckpt-" + itoa(t.Index))
					if armed {
						row.Background(k.GoldSoft)
					}
					prompt := t.Prompt
					if prompt == "" {
						prompt = "(no prompt)"
					}
					row.Label("T" + itoa(t.Index) + " " + prompt).OnClick(func() {
						if armed {
							m.picked = nil
						} else {
							tt := t
							m.picked = &tt
						}
					}).Children(func() {
						ui.Text(c, "T"+itoa(t.Index)).Font(Mono).FontSize(9.5).FontWeight(700).TextColor(k.SealText).NoWrap()
						ui.Text(c, prompt).Font(Mono).FontSize(10).TextColor(k.Ink).SingleLine().Shrink(1)
					})
				}
			})
		})
		if m.picked != nil {
			ui.Row(c).FillWidth().Gap(6).AlignItems(ui.Center).Children(func() {
				if needsName {
					if menuInput(c, k, "menu-role-name", &m.role, "role name", "Role name").Submitted() {
						confirm()
					}
				}
				word := action
				if m.busy {
					word = "…"
				}
				menuButton(c, k, "menu-confirm", word, m.busy || needsName && strings.TrimSpace(m.role) == "", confirm)
			})
		}
	})
}

// workdirPane is WorkdirPane: the workspace's dirs and Browse…; the agent respawns there.
func (s *Store) workdirPane(c *ui.Context, k Ink, m *cardMenu, n *Card) {
	src, ok := s.src.(source.Workdirs)
	move := func(dir string) {
		if m.busy || !ok {
			return
		}
		if dir == n.Cwd {
			s.cards.menu = nil
			return
		}
		m.busy, m.error = true, ""
		id := n.ID
		cardCall(s, func(ctx context.Context) (struct{}, error) { return struct{}{}, src.SetTerminalCwd(ctx, id, dir) }, func(_ struct{}, err error) {
			if err != nil {
				m.busy, m.error = false, err.Error()
				return
			}
			s.cards.menu = nil
		})
	}
	dirs := s.workspaceDirs()
	ui.Column(c).FillWidth().Padding(8, 10).Gap(6).Children(func() {
		menuHint(c, k, "Moving respawns the agent in the new directory, with its session and checkpoints intact.")
		row := func(key, mark, text string, disabled bool, do func()) {
			r := ui.Row(c).FillWidth().Padding(5, 4).Gap(8).AlignItems(ui.Baseline).Key(key).Label(text).Children(func() {
				ui.Text(c, mark).Font(Mono).FontSize(9.5).FontWeight(700).TextColor(k.SealText).Width(10).NoWrap()
				ui.Text(c, text).Font(Mono).FontSize(10).TextColor(k.Ink).SingleLine().Shrink(1)
			})
			if disabled {
				r.Opacity(0.5)
			} else {
				r.OnClick(do)
			}
		}
		for i, dir := range dirs {
			mark := " "
			if dir == n.Cwd {
				mark = "●"
			} else if i == 0 {
				mark = "◆"
			}
			row("workdir-"+itoa(i), mark, dir, m.busy || dir == n.Cwd, func() { move(dir) })
		}
		// Browse… is the desktop's own picker; the phone has none.
		if s.PickWorkspaceFolder != nil {
			row("workdir-browse", "+", "Browse…", m.busy, func() {
				pick := s.PickWorkspaceFolder
				m.busy = true
				go func() {
					dir, err := pick()
					s.update(func() {
						m.busy = false
						if err != nil {
							m.error = err.Error()
						} else if dir != "" {
							move(dir)
						}
					})
				}()
			})
		}
		if m.busy {
			menuHint(c, k, "Respawning…")
		}
	})
}

var errNoRoles = errors.New("Role saving is unavailable in this mode")
