package app

import "github.com/egoist/mygo/ui"

// An agent in full on the Agents page (owner 12-15, L194): 「首页不展示 inputbox，点击 reply 或者任何
// agent 直接进入到 agent fullview 视图中回复，fullview 视图只在 active agents 的范围内打开（desktop
// UX），并加上全屏按钮，返回 / 全屏 / 关闭，这三个按键放一块」, and 「输入框选中的 agent 和 agent
// fullview 视图的切换是联动的」.
//
//   - the home page's box only makes new agents: replying is done in the agent's full view;
//   - Reply, a face, a bench row or a pick in the box opens that agent in full; on a desk the
//     sheet stands in the Active column, the bench and the pinned artifacts beside it, and its
//     ⤢ gives it the whole stage;
//   - the box and the full view are one choice: picking an agent in the box turns the full view
//     to it, the box speaks to whoever is in full, and letting go of it closes the view;
//   - the sheet's head carries back, full screen and close side by side;
//   - the box stays in the dock at the stage's foot, never inside the column (owner 12-15:
//     「输入框还是不要嵌入进去了，保持在底栏，当选中 agent 时同步联动即可」): it opens for the
//     agent in full and speaks to it; Esc folds it to the capsule, the face that agent's.

const (
	fullKeyD   = 26
	fullKeysW  = 3*fullKeyD + 2*2 + 4 // three keys, 2 between, 2 inside the pill each side
	fullKeysIn = 12                   // the pill's right edge in from the sheet's
)

// linkedFull is whether the box and the full view are one choice (the merged dock's Agents page).
func (s *Store) linkedFull() bool { return dockMergedOn && s.agentsChatEnabled() }

// fullInActive is whether the agent in full stands in the Agents page's Active column.
func (s *Store) fullInActive() bool {
	return s.linkedFull() && !s.fullMax && s.full != "" && s.item == "" && s.stop == StopAgents &&
		s.openWorkspace() != nil && s.stageW > p6NarrowW
}

// chatPageOn is whether the Agents chat page is drawn: on its own, or round an agent in full.
func (s *Store) chatPageOn() bool { return s.agentsChatOn() || s.fullInActive() }

// chatFullColumn draws the agent in full in the Active column, w by h.
func (s *Store) chatFullColumn(c *ui.Context, k Ink, w, h float32) {
	ui.Box(c.Key("chat-full")).Width(w).Grow(1).FillHeight().MinHeight(0).Clip().Children(func() {
		s.fullCol = true
		defer func() { s.fullCol = false }()
		s.stageFull(c, k, float64(w), float64(h))
	})
}

// fullColFoot is the room under the sheet in the Active column: the pager only (the box is the dock's).
const fullColFoot = 40.0

// fullBoxSync opens the dock's box for each agent that comes into full in the Active column:
// the box and the view are one choice. Esc folds it to the capsule, its face that agent's.
func (s *Store) fullBoxSync() {
	if !s.fullInActive() {
		if s.full == "" {
			s.pr.fullOpened = ""
		}
		return
	}
	if s.pr.fullOpened != s.full {
		s.pr.fullOpened, s.pr.open = s.full, true
	}
}

// closeFull leaves the full view for the Agents page, whatever the trail says.
func (s *Store) closeFull() {
	s.trail = nil
	s.shutFull()
	s.full, s.card, s.fullMax = "", "", false
	s.stop = StopAgents
}

// fullHeadKeys is the sheet head's back, full screen and close in one pill at its right.
// Full screen is there only where the view can stand in the Active column.
func (s *Store) fullHeadKeys(c *ui.Context, k Ink, a *FleetAgent, sw float64, g fullGeo) {
	can := s.linkedFull() && s.stageW > p6NarrowW
	n := float32(3)
	if !can {
		n = 2
	}
	w := n*fullKeyD + (n-1)*2 + 4
	key := func(id, label string, glyph func(col ui.Color), do func()) {
		el := ui.Box(c).Size(fullKeyD, fullKeyD).Radius(k.R(fullKeyD / 2)).AlignItems(ui.Center).Justify(ui.Center)
		if el.Hovered() {
			el.Background(k.Paper2)
		}
		el.Children(func() { glyph(k.InkSoft) }).Key(id).Label(label).Tooltip(label).OnClick(do)
	}
	word := func(t string, size float32) func(col ui.Color) {
		return func(col ui.Color) {
			ui.Text(c, t).Font(k.face()).FontSize(size).FontWeight(600).LineHeight(1).TextColor(col).Translate(0, -1)
		}
	}
	At(ui.Row(c.Key("full-keys")).Height(fullKeyD+4).Padding(2).Gap(2).AlignItems(ui.Center).Radius(k.R(999)).
		Background(k.Card).InsetShadow(0, 0, 0, 1, k.Hair2).Children(func() {
		key("full-back", "Back to "+s.fullBackWord(), word("‹", 19), func() { s.openFull("") })
		if can {
			label, glyph := "Full screen", "expand"
			if s.fullMax {
				label, glyph = "Back into the Active column", "collapse"
			}
			key("full-max", label, func(col ui.Color) { k.CrGlyph(c, glyph, col, 14) }, func() { s.fullMax = !s.fullMax })
		}
		key("full-close", "Close "+a.Name, word("×", 17), s.closeFull)
	}), sw-float64(w)-fullKeysIn, float64(g.toolY)+float64(g.toolH)/2-float64(fullKeyD+4)/2)
}

// fullKeysShown is whether the head carries the three keys (a desk's sheet, the merged dock).
func (s *Store) fullKeysShown() bool { return dockMergedOn && !s.geo().phone }
