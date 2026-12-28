package app

import (
	"slices"
	"strings"

	"github.com/egoist/mygo/ui"
)

// The merged dock (owner 12-15, L193: 「HITL box 和 Prompt Inputbox 的合并」). The HITL bar and
// the prompt share one slot at the stage's foot and never stand stacked:
//
//   - folded, it is one capsule: the artifacts and the agents that want you as two icons, each
//     with its count. No back key: the dock at the left is the way to the workspaces, each
//     list's "All" the way to its stop. No face either (owner 12-15: 删掉 avatar&+号);
//   - an icon opens its pending list over the capsule; a row goes into its agent or artifact;
//   - ⏎ (or Reply, or an agent coming into full) opens the prompt, which takes the whole slot;
//     Esc folds it back.
//
// The old bar (‹ · stops · groups with their stacked faces · face) stays for the renderer's
// parity suite, which runs with the switch off (crew_slips_main_test.go).
var dockMergedOn = true

const (
	dockIconD    = 34
	dockPendingW = 340
	dockRowH     = 48
	// The free space beside an icon in its capsule, pill or folded: the capsule's inset on the
	// icon's outer side, and the gap to the seam on its inner side.
	dockIconOut = 6
	dockIconIn  = 3
)

// dockPendingData is what wants the owner, in the inbox's one order (p6_bar.go · p6Bar).
type dockPendingData struct {
	// asks are the cards an agent handed to the person (handoff_asks.go): they lead the artifacts.
	asks    []handoff
	faces   []p6Face
	items   []m17Artifact
	ritems  []m17RemoteItem
	waiting int
}

func (s *Store) dockPending() dockPendingData {
	s.m17.ensure()
	d := dockPendingData{
		asks:   s.handoffs,
		faces:  s.m17HeldFaces(s.p6AgentFaces()),
		items:  dockWithoutAsked(s.m17HeldItems(s.m17ArtifactInbox()), s.handedOver),
		ritems: s.p7HeldRemoteItems(s.m17RemoteItems()),
	}
	for _, f := range d.faces {
		if dockFaceWaiting(f) {
			d.waiting++
		}
	}
	return d
}

func dockFaceWaiting(f p6Face) bool {
	if f.remote != nil {
		return f.remote.Why == "waiting"
	}
	return f.a.Phase == "waiting"
}

// dockPendingOver is the capsule's open list over the one bar, wherever the bar stands: the
// stage's dock, or a phone's pushed full view, which draws the bar itself (full.go · prompt).
// The full view had no list (owner 12-17, L268: 在具体agent fullview视图下，点击胶囊的两个按钮
// 是不显示任何东西的): a press lit the icon and nothing came.
func (s *Store) dockPendingOver(c *ui.Context, k Ink, stageH float32) {
	if s.p6.pending != "" && c.Shortcut(0, ui.KeyEscape) {
		s.p6.pending = ""
	}
	if s.p6.pending == "" {
		steadyGap(c)
		steadyGap(c)
		return
	}
	ui.Box(c.Key("dock-pending-veil")).Absolute().Left(0).Top(0).Right(0).Bottom(0).ZIndex(39).
		OnClick(func() { s.p6.pending = "" })
	s.dockPendingList(c, k, s.dockPending(), stageH)
}

// dockMerged draws the folded capsule and, when one is open, its pending list.
func (s *Store) dockMerged(c *ui.Context, k Ink, stageW, stageH float32) {
	d := s.dockPending()
	if s.p6.pending != "" && c.Shortcut(0, ui.KeyEscape) {
		s.p6.pending = ""
	}
	if s.p6.pending != "" {
		// A press anywhere else closes the list; the capsule, drawn after it, stays pressable.
		ui.Box(c.Key("dock-pending-veil")).Absolute().Left(0).Top(0).Right(0).Bottom(0).ZIndex(39).
			OnClick(func() { s.p6.pending = "" })
		s.dockPendingList(c, k, d, stageH)
	} else {
		steadyGap(c)
		steadyGap(c)
	}
	s.dockCapsule(c, k, d)
}

// dockCapsule is the folded dock: the two icons.
func (s *Store) dockCapsule(c *ui.Context, k Ink, d dockPendingData) {
	barBG, barInk := k.Card, k.Hair2
	if k.darkStrip() {
		barBG, barInk = k.stripBG(), k.Gold
	}
	h := float32(dockH)
	if s.p6.narrow {
		h = dockNarrowH
	}
	row := ui.Row(c.Key("stage-dock")).Absolute().Bottom(dockBottom).Left(float32(s.roleRailShown)).Right(0).
		Justify(ui.Center).ZIndex(40).Transition(dockMotion(c, -6))
	row.Children(func() {
		bar := ui.Row(c).Height(h).Padding(0, 6).Gap(4).AlignItems(ui.Center).Background(barBG).Radius(k.R(999)).
			InsetShadow(0, 0, 0, 1, barInk)
		if k.darkStrip() {
			bar = k.Panel(bar, "dock")
		} else {
			bar = bar.Shadow(0, 8, 24, 0, k.shadow(k.Shadow))
		}
		bar.Children(func() {
			s.dockIcons(c, k, d, false)
			// No face here (owner 12-15: 删掉 avatar&+号): ⏎ opens the box, Reply or an agent aims it.
		})
	})
	// A press on the capsule keeps the bar's card: its own taps decide (BarCards.tsx · KEEPS).
	s.m17.barKeeps = append(s.m17.barKeeps, row)
}

// dockIcons are the capsule's two icons, agents then artifacts with a seam between (owner 12-18:
// agents left, artifacts right): in the folded capsule, or as the pill at the box's left
// (gulp_pill.go), which is a card in every look.
//
// Beside the Bench the artifacts stand alone (agentsHalfOn). Words swallowed for an agent then wear
// its face in that one place, so the box does not move while they land.
func (s *Store) dockIcons(c *ui.Context, k Ink, d dockPendingData, pill bool) {
	if s.agentsHalfOn(d) {
		s.dockAgentsIcon(c, k, d, pill)
		ui.Box(c).Size(1, 22).Background(k.Hair2).IgnoreInput(true)
	} else if s.gulpAgent() != nil {
		s.dockAgentsIcon(c, k, d, pill)
		return
	}
	n := len(d.asks) + len(d.items) + len(d.ritems)
	arts := s.dockIcon(c, k, "artifacts", "notes", n, len(d.asks) > 0, dockArtifactsLabel(d), pill)
	arts.Draw(func(_ *ui.Painter, r ui.Rect) {
		// Where another machine's card stands.
		s.p6.itemsIcon = rect{float64(r.X), float64(r.Y - s.headH()), float64(r.W), float64(r.H)}
	})
	// A file dropped on the artifacts is kept as one (file_face.go).
	if files := arts.DroppedFiles(); files != nil {
		s.keepDropped(files)
	}
}

// benchBeside is whether the Bench stands at the left of what is on show: a desk's Agents page,
// with no view over the whole stage.
func (s *Store) benchBeside() bool { return s.deskPage() && s.chatPageOn() }

// agentsHalfOn is whether the capsule has its agents half. Beside the Bench it would list the same
// agents twice, so there it stands only for what the Bench does not say: an agent of another
// workspace or machine that wants the person, or whom the box's words go to.
func (s *Store) agentsHalfOn(d dockPendingData) bool {
	if !s.benchBeside() || s.p6.pending == "agents" || s.newPickHarness() != "" || s.barAgent() != nil {
		return true
	}
	ws := s.openWorkspace()
	return slices.ContainsFunc(d.faces, func(f p6Face) bool {
		return f.remote != nil || !slices.ContainsFunc(ws.Agents, func(a FleetAgent) bool { return a.ID == f.a.ID })
	})
}

// dockAgentsIcon is the agents half: the agent glyph, or the face of the agent in full, or of the
// one the pill is swallowing words for, popping as they land (gulp_pill.go).
func (s *Store) dockAgentsIcon(c *ui.Context, k Ink, d dockPendingData, pill bool) {
	agentsLabel := dockCountLabel("Agents", len(d.faces), "want you")
	if d.waiting > 0 {
		agentsLabel += ", " + itoa(d.waiting) + " waiting"
	}
	icon := func(fg ui.Color) { k.Glyph(c, "agent", fg, 17).IgnoreInput(true) }
	if a := s.gulpAgent(); a != nil {
		icon = func(ui.Color) { s.barAgentFace(c, k, a, dockIconD-6) }
	} else if h := s.newPickHarness(); h != "" {
		// A new agent picked ("@", + NEW; owner 12-18 L302): the half wears its harness in a dashed
		// ring until the words are sent; Backspace in the empty box takes the pick back.
		agentsLabel += " · new " + h + " agent picked"
		icon = func(ui.Color) { newHarnessRing(c, k, h, dockIconD-6) }
	} else if a := s.barAgent(); a != nil {
		// Plan B (owner 12-18, L279): the agent in full is the capsule's agents icon — the chip and
		// the icon were one thing in two places.
		agentsLabel += " · " + a.Name + " in view"
		icon = func(ui.Color) { s.barAgentFace(c, k, a, dockIconD-6) }
	}
	el := s.dockIconWith(c, k, "agents", icon, len(d.faces), d.waiting > 0, agentsLabel, pill).
		Draw(func(_ *ui.Painter, r ui.Rect) {
			s.p6.agentsIcon = rect{float64(r.X), float64(r.Y - s.headH()), float64(r.W), float64(r.H)}
		})
	if pop := s.gulpIconPop(c); pop != 1 {
		el.TransformOrigin(0.5, 0.5).Scale(pop, pop)
	}
}

func dockCountLabel(word string, n int, what string) string {
	if n == 0 {
		return word + ", nothing " + what
	}
	return word + ", " + itoa(n) + " " + what
}

// barAgent is the agent in full while the one bar is on: the capsule's agents icon wears its face.
func (s *Store) barAgent() *FleetAgent {
	if s.full == "" || !s.oneBarOn() {
		return nil
	}
	a, _ := s.fullAgent()
	return a
}

// barAgentFace is the agent in full's live face, d across.
func (s *Store) barAgentFace(c *ui.Context, k Ink, a *FleetAgent, d float32) {
	if isShell(*a) {
		shellMark(c, k, d*0.82)
		return
	}
	st := s.faceStatus(a.ID, InkStatus(a.Phase))
	s.avatarLive(c, FaceOf(a.ID, a.Harness, st, a.Orch, "regular"), d, st, s.p6FaceNow()).IgnoreInput(true)
}

// dockIcon is one of the capsule's two icons: a round button, lit while its list is open,
// its count in a coin at its top right (the wait's red when someone waits on the owner).
func (s *Store) dockIcon(c *ui.Context, k Ink, which, glyph string, n int, hot bool, label string, pill bool) ui.Element {
	return s.dockIconWith(c, k, which, func(fg ui.Color) { k.Glyph(c, glyph, fg, 17).IgnoreInput(true) }, n, hot, label, pill)
}

// dockIconColors is one of the capsule's icons, lit or not: its round and what is drawn on it.
// The folded capsule of a theme whose strip is dark stands on that band and is drawn in the
// strip's light ink; the pill at the box's left is a card in every look, and its icons are
// the card's ink (the strip's light ink on it could not be seen by day).
func (k Ink) dockIconColors(lit, pill bool) (bg, fg ui.Color) {
	bg, fg = k.stopColors(lit)
	if !lit && pill && k.darkStrip() {
		fg = k.InkSoft
	}
	return bg, fg
}

// dockIconWith is dockIcon round any picture: the agent in full's face is not filled when lit,
// only ringed, so it stays a face.
func (s *Store) dockIconWith(c *ui.Context, k Ink, which string, pic func(fg ui.Color), n int, hot bool, label string, pill bool) ui.Element {
	press := func() {
		if s.p6.pending == which {
			s.p6.pending = ""
		} else {
			s.p6.pending = which
		}
	}
	lit := s.p6.pending == which
	bg, fg := k.dockIconColors(lit, pill)
	// Under a finger the icon's half of the capsule takes its press (hit_slop.go): out to the
	// capsule's end, in to the seam, and as far over and under the round as a finger needs.
	var m slop
	if d := (pressFloor(c) - dockIconD) / 2; d > 0 {
		m = slop{top: d, right: dockIconIn, bottom: d, left: dockIconOut}
		if which != "agents" {
			m.left, m.right = dockIconIn, dockIconOut
		}
	}
	var el ui.Element
	tapFeelIn(slopBox(c.Key("dock-"+which), dockIconD, dockIconD, m).Label(label).Tooltip(label).OnClick(press), k.Ink, k.R(dockIconD/2), m).Children(func() {
		el = slopFace(ui.Box(c).Size(dockIconD, dockIconD).Radius(k.R(dockIconD / 2)).Background(bg).AlignItems(ui.Center).Justify(ui.Center))
		if which == "agents" && (s.barAgent() != nil || s.gulpAgent() != nil || s.newPickHarness() != "") {
			el.Background(ui.Transparent)
			if lit {
				el.InsetShadow(0, 0, 0, 2, k.Ink)
			}
		}
		el.Children(func() {
			pic(fg)
			if n > 0 {
				coinBG, coinFG := k.Gold, k.OnGold
				if hot {
					coinBG, coinFG = k.Wait, k.Card
				}
				ring := k.Card
				if k.darkStrip() && !pill {
					ring = k.stripBG()
				}
				words := itoa(n)
				if n > 99 {
					words = "99+"
				}
				ui.Box(c).Absolute().Right(-4).Top(-3).Height(16).MinWidth(16).Padding(0, 4).Radius(k.R(8)).Background(coinBG).
					Shadow(0, 0, 0, 1.5, k.shadow(ring)).AlignItems(ui.Center).Justify(ui.Center).IgnoreInput(true).Children(func() {
					ui.Text(c, words).Font(k.metaFace()).FontSize(9.5).FontWeight(700).LineHeight(1).TextColor(coinFG).NoWrap()
				})
			} else {
				steadyGap(c)
			}
		})
	})
	return el
}

// dockPendingList is the open icon's list, over the capsule: its head (what it is, how many,
// and the way to its stop), then a row for each thing that wants the owner, newest first.
func (s *Store) dockPendingList(c *ui.Context, k Ink, d dockPendingData, stageH float32) {
	which := s.p6.pending
	h := float32(dockH)
	left, right := float32(s.roleRailShown), float32(0)
	if s.p6.narrow {
		h, left, right = dockNarrowH, left+8, 8
	}
	maxH := max(160, min(420, stageH-h-dockBottom-120))
	at := ui.Row(c.Key("dock-pending-at")).Absolute().Bottom(dockBottom + h + 8).Left(left).Right(right).Justify(ui.Center).ZIndex(41).PassThrough()
	if !s.p6.narrow && s.oneBarOn() && s.gulp.pillX > 0 {
		at.Left(s.gulp.pillX).Justify(ui.Start) // on a desk the list rises from the pill
	}
	at.Children(func() {
		list := ui.Column(c.Key("dock-pending-"+which)).MaxHeight(maxH).Radius(k.R(16)).Background(k.Card).
			InsetShadow(0, 0, 0, 1, k.Hair2).Shadow(0, 14, 36, 0, k.shadow(ui.RGB(40, 30, 15).Alpha(0.18))).Clip().
			Transition(dockMotion(c, 8))
		if s.p6.narrow {
			list.Grow(1)
			if k.sorbet != nil {
				list.Radius(k.R(22)).Shadow(0, 10, 20, 0, k.shadow(k.sorbet.shadow))
			}
		} else {
			list.Width(dockPendingW)
		}
		list.Label(map[bool]string{true: "Artifacts waiting", false: "Agents waiting"}[which == "artifacts"]).Children(func() {
			if which == "artifacts" {
				s.dockPendingHead(c, k, "artifacts", StopArtifacts, dockArtifactWords(len(d.asks), len(d.items)+len(d.ritems)))
				if s.p6.pendingNew == "artifacts" {
					s.dockPendingMakers(c, k, "artifacts")
					return
				}
				s.dockPendingRows(c, k, len(d.asks)+len(d.items)+len(d.ritems), "Nothing new since you looked", func() {
					for _, h := range d.asks {
						s.dockAskRow(c, k, h)
					}
					for _, a := range d.items {
						s.dockItemRow(c, k, a)
					}
					for _, e := range d.ritems {
						s.dockRemoteItemRow(c, k, e)
					}
				})
				return
			}
			words := itoa(d.waiting) + " need you"
			if r := len(d.faces) - d.waiting; r > 0 {
				words += " · " + itoa(r) + " replied"
			}
			s.dockPendingHead(c, k, "agents", StopAgents, words)
			if s.p6.pendingNew == "agents" {
				s.dockPendingMakers(c, k, "agents")
				return
			}
			// Only who wants the person (owner 12-25: 胶囊里的只显示需要人关注的信息，不显示全量); every
			// agent is on the Bench (ALL ›).
			s.dockPendingRows(c, k, len(d.faces), "No agent wants you", func() {
				for _, f := range d.faces {
					s.dockAgentRow(c, k, f)
				}
			})
		})
	})
	s.m17.barKeeps = append(s.m17.barKeeps, at)
}

// The head carries + NEW left of ALL (owner 12-17: 「在胶囊里增加new agent和new artifact的选项，
// 分别在agents/artifacts列表all的左边」): it turns the list into the makers — a harness for an
// agent, a kind for an artifact — and back. On a phone's chat page ALL opens the bench or the
// shelf as a page of its own, the chat page keeping the screen to itself (「这一屏只显示chat页面」).
func (s *Store) dockPendingHead(c *ui.Context, k Ink, which string, stop Stop, words string) {
	making := s.p6.pendingNew == which
	headH, buttonH := float32(40), float32(26)
	if k.sorbet != nil {
		headH, buttonH = 58, sorbetActionH
	}
	ui.Row(c).Height(headH).Padding(0, 8, 0, 14).Gap(6).AlignItems(ui.Center).Children(func() {
		caption := Caps(which) + " · " + Caps(words)
		if making {
			caption = map[string]string{"agents": "NEW AGENT · CHOOSE WHAT IT RUNS", "artifacts": "NEW ARTIFACT"}[which]
		}
		if k.sorbet != nil && !making {
			ui.Column(c).Grow(1).Shrink(1).MinWidth(0).Children(func() {
				ui.Text(c, map[string]string{"agents": "Agents", "artifacts": "Artifacts"}[which]).Font(sorbetHeavy).FontSize(sorbetTitle).TextColor(k.Ink).SingleLine()
				ui.Text(c, words).Font(k.Face).FontSize(12).TextColor(k.Muted).SingleLine()
			})
		} else {
			ui.Text(c, caption).Font(k.metaFace()).FontSize(10).LetterSpacing(0.8).TextColor(k.Muted).NoWrap().Grow(1).Shrink(1).SingleLine()
		}
		bg, fg := k.Paper2, k.Ink
		if making {
			bg, fg = k.Ink, k.Card
		}
		newLabel := map[string]string{"agents": "New agent", "artifacts": "New artifact"}[which]
		tapFeel(ui.Row(c.Key("dock-new-"+which)).Height(buttonH).Padding(0, 10).Radius(k.R(13)).AlignItems(ui.Center).Background(bg).Children(func() {
			ui.Text(c, "+ NEW").Font(k.metaFace()).FontSize(10).FontWeight(600).LetterSpacing(0.8).TextColor(fg).NoWrap()
		}).Label(newLabel).Tooltip(newLabel).OnClick(func() {
			if making {
				s.p6.pendingNew = ""
			} else {
				s.p6.pendingNew = which
			}
		}), k.Ink, k.R(13))
		tapFeel(ui.Row(c.Key("dock-all-"+which)).Height(buttonH).Padding(0, 10).Radius(k.R(13)).AlignItems(ui.Center).Background(k.Paper2).Children(func() {
			ui.Text(c, "ALL ›").Font(k.metaFace()).FontSize(10).FontWeight(600).LetterSpacing(0.8).TextColor(k.Ink).NoWrap()
		}).Label("All "+which).Tooltip("Go to "+which).OnClick(func() {
			s.p6.pending, s.p6.pendingNew = "", ""
			if s.p6.narrow && s.oneBarOn() {
				if s.full != "" {
					s.closeFull() // from an agent's full view: its page goes, the list's opens over the chat
				}
				s.chatSheet = map[string]string{"agents": "bench", "artifacts": "shelf"}[which]
				return
			}
			s.goStop(stop)
		}), k.Ink, k.R(13))
	})
	ui.Box(c).Height(1).Background(k.Hair2)
}

// dockPendingMakers is the list's body while + NEW is on: the makers, then nothing else.
func (s *Store) dockPendingMakers(c *ui.Context, k Ink, which string) {
	done := func() { s.p6.pending, s.p6.pendingNew = "", "" }
	ui.Scroll(c.Key("dock-pending-makers")).FillWidth().Shrink(1).MinHeight(0).Padding(6, 10).Children(func() {
		ui.Column(c).FillWidth().Gap(2).Children(func() {
			w := float32(dockPendingW - 20)
			if s.p6.narrow {
				w = max(1, float32(s.stageW)-36)
			}
			if which == "agents" {
				s.makerAgentRows(c, k, w, done)
				return
			}
			s.makerArtifactRows(c, k, w, done)
		})
	})
}

func (s *Store) dockPendingRows(c *ui.Context, k Ink, n int, empty string, rows func()) {
	if n == 0 {
		ui.Text(c, empty).Font(k.metaFace()).FontSize(11).TextColor(k.Muted).Padding(18, 14).TextAlign(ui.Center)
		return
	}
	ui.Scroll(c.Key("dock-pending-rows")).FillWidth().Shrink(1).MinHeight(0).Padding(4, 0).Children(rows)
}

// dockRow is one row of a list: its picture, its name over a line of what it is, a press goes in.
func (s *Store) dockRow(c *ui.Context, k Ink, key, label, name, sub, meta string, hot bool, pic func(), open func()) ui.Element {
	tall := float32(dockRowH)
	if k.sorbet != nil {
		tall = 60
		if meta != "" {
			tall = 72
		}
	}
	row := ui.Row(c.Key(key)).Padding(0, 14).Gap(10).AlignItems(ui.Center)
	if hot {
		row.MinHeight(tall).Padding(7, 14) // what it asks of the person takes the lines it needs
	} else {
		row.Height(tall)
	}
	if row.Hovered() {
		row.Background(k.Paper2)
	}
	return tapFeel(row.Children(func() {
		slot := ui.Box(c).Size(36, 30)
		if meta != "" {
			slot.Size(sorbetAgentFace, sorbetAgentFace)
		}
		slot.AlignItems(ui.Center).Justify(ui.Center).IgnoreInput(true).Children(pic)
		ui.Column(c).Grow(1).Shrink(1).MinWidth(0).Gap(2).IgnoreInput(true).Children(func() {
			title := ui.Text(c, name).Font(k.face()).FontSize(13).FontWeight(700).TextColor(k.Ink).SingleLine()
			if k.sorbet != nil {
				title.Font(sorbetHeavy).FontSize(sorbetTitle).FontWeight(800)
			}
			if meta != "" {
				agentMetaLine(c, k, meta)
			}
			subInk := k.Muted
			if hot {
				subInk = k.Wait
			}
			detail := ui.Text(c, sub).Font(k.metaFace()).FontSize(10).LetterSpacing(0.3).TextColor(subInk)
			if k.sorbet != nil {
				detail.FontSize(12).LetterSpacing(0)
			}
			if hot {
				detail.MaxLines(3)
			} else {
				detail.SingleLine()
			}
		})
		ui.Text(c, "›").Font(k.face()).FontSize(16).TextColor(k.Muted).IgnoreInput(true)
	}).Label(label).Tooltip(strings.ReplaceAll(label, ", ", " · ")).OnClick(func() {
		s.p6.pending = ""
		open()
	}), k.Ink, 0)
}

func (s *Store) dockAgentRow(c *ui.Context, k Ink, f p6Face) {
	if e := f.remote; e != nil {
		key := m17RemoteFaceKey(e.MachineID, e.AgentID)
		status, sub := "done", "replied"
		if e.Why == "waiting" {
			status, sub = "waiting", "needs you"
		}
		sub += " · " + e.WorkspaceName + " · " + e.MachineName
		face := f
		s.dockRow(c, k, "dock-rface-"+key, m17RemoteAgentLabel(*e), e.Name, sub, s.agentMeta(k, "", e.Harness), e.Why == "waiting", func() {
			s.dockFacePlate(c, k, func(d float32) {
				s.avatarLive(c, FaceOf(e.AgentID, e.Harness, status, e.Orch, "regular"), d, status, s.p6FaceNow())
			}, e.Why == "waiting")
		}, func() {
			// Another machine's agent: its card, over the agents icon (it goes in from there).
			s.m17.face[key], s.m17.faceSeen[key] = s.p6.agentsIcon, true
			s.m17TapRemoteAgent(face)
		})
		return
	}
	waiting := f.a.Phase == "waiting"
	sub := map[bool]string{true: "needs you", false: "replied"}[waiting]
	label := f.a.Name + ", " + sub
	if f.where != "" {
		sub += " · " + f.where
		label += ", in " + f.where
	}
	if line := s.m17AwayLine(f.a); line != "" {
		sub += " · " + strings.Join(strings.Fields(line), " ")
	}
	face := f
	row := s.dockRow(c, k, "dock-face-"+f.a.ID, label, f.a.Name, sub, s.agentMeta(k, f.a.ID, f.a.Harness), waiting, func() {
		given := InkStatus(f.a.Phase)
		st := s.faceStatus(f.a.ID, given)
		s.dockFacePlate(c, k, func(d float32) {
			s.avatarLive(c, FaceOf(f.a.ID, f.a.Harness, st, f.a.Orch, "regular"), d, st, s.p6FaceNow())
		}, waiting)
	}, func() { s.dockEnterAgent(face) })
	s.agentHold(row, f.a.ID, f.a.Name)
}

// dockFacePlate is a row's face: a 30 coin, the wait's dot at its top right.
func (s *Store) dockFacePlate(c *ui.Context, k Ink, face func(float32), waiting bool) {
	d := float32(30)
	if k.sorbet != nil {
		d = sorbetAgentFace
	}
	ui.Box(c).Size(d, d).Children(func() {
		if k.sorbet == nil {
			k.facePlate(c, d, 1, k.Hair2).Absolute().Left(0).Top(0)
		}
		ui.Box(c).Absolute().Left(1).Top(1).Size(d-2, d-2).Children(func() { face(d - 2) })
		// The flat portrait already carries its own waiting marker.
		if waiting && k.sorbet == nil {
			p6Dot(c, k)
		} else {
			steadyGap(c)
		}
	})
}

// dockEnterAgent goes into the agent: its full view here, or its workspace's first.
func (s *Store) dockEnterAgent(f p6Face) {
	s.m17BarGoTo("agent", f.a.ID, f.isAway)
	// As a face's tap reads a reply (m17TapAgent); in chat, mark read is the feed's own action.
	if !s.agentsChatEnabled() && f.a.Phase == "replied" {
		s.m17TurnSeen(f.a.ID)
	}
}

func (s *Store) dockItemRow(c *ui.Context, k Ink, a m17Artifact) {
	kind := map[bool]string{true: "Browser", false: "Note"}[a.Kind == "browser"]
	label := kind + ": " + a.Title + ", " + a.WorkspaceName + ", changed"
	s.dockRow(c, k, "dock-item-"+a.ID, label, a.Title, kind+" · "+a.WorkspaceName, "", false, func() {
		ui.Box(c).Size(36, 24).Radius(k.R(4)).Clip().Children(func() { p6ItemPage(c, k, a.ID, a.Kind) })
	}, func() {
		front := s.frontWorkspace()
		s.m17BarGoTo("item", a.ID, front == nil || a.WorkspaceID != front.ID)
		s.m17Seen(a.ID, a.At)
	})
}

func (s *Store) dockRemoteItemRow(c *ui.Context, k Ink, e m17RemoteItem) {
	key := m17RemoteFaceKey(e.MachineID, e.ID)
	kind := map[bool]string{true: "Browser", false: "Note"}[e.Kind == "browser"]
	s.dockRow(c, k, "dock-ritem-"+key, m17RemoteItemLabel(e), e.Title, kind+" · "+e.WorkspaceName+" · "+e.MachineName, "", false, func() {
		ui.Box(c).Size(36, 24).Radius(k.R(4)).Clip().Children(func() { p6ItemPage(c, k, e.ID, e.Kind) })
	}, func() {
		s.m17BarOpenRemote("item", key, e.MachineID, e.ID, s.p6.itemsIcon, true, e.At)
	})
}
