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
	fullKeysIn = 12 // the pill's right edge in from the sheet's
)

// linkedFull is whether the box and the full view are one choice (the merged dock's Agents page).
func (s *Store) linkedFull() bool { return dockMergedOn && s.agentsChatEnabled() }

// fullInActive is whether the agent in full stands in the Agents page's Active column.
func (s *Store) fullInActive() bool {
	return s.linkedFull() && !s.fullMax && s.full != "" && s.item == "" && s.stop == StopAgents &&
		s.openWorkspace() != nil && s.stageW > p6NarrowW
}

// itemInActive is whether the artifact in full stands in the Active column, as an agent does
// (owner 12-16: 「把cookrew artifacts做成统一的活动视图」): a press on the Shelf, a pin or a pip opens
// it beside the bench and the Shelf, and its ⤢ gives it the whole stage.
func (s *Store) itemInActive() bool {
	return s.linkedFull() && !s.fullMax && s.item != "" && s.full == "" &&
		s.openWorkspace() != nil && s.stageW > p6NarrowW
}

// inActive is whether whatever is in full, an agent or an artifact, stands in the Active column.
func (s *Store) inActive() bool { return s.fullInActive() || s.itemInActive() }

// chatPageOn is whether the Agents chat page is drawn: on its own, or round an agent or an artifact in full.
func (s *Store) chatPageOn() bool { return s.agentsChatOn() || s.inActive() }

// oneBarOn is whether the dock is the one bar (owner 12-17: 统一一下输入框，active和fullview的表现
// 不一致): the box always there, the capsule's icons at its head, on the chat page and in an agent's
// full view alike (a phone's pushed page, the Active column, the whole stage). Only the chip after
// the icons differs: the agent the words go to, if any. An artifact in full has no box (owner 12-17,
// L267: 输入框在artifact视图下还存在，该退役): in the Active column the dock is the capsule. Nor has a
// shell on a desk: its terminal takes the keyboard (shell_card.go).
func (s *Store) oneBarOn() bool {
	if !s.linkedFull() || s.stop != StopAgents || s.openWorkspace() == nil {
		return false
	}
	return s.item == "" && !s.shellAlone()
}

// chatFullColumn draws the agent or the artifact in full in the Active column, w by h.
func (s *Store) chatFullColumn(c *ui.Context, k Ink, w, h float32) {
	ui.Box(c.Key("chat-full")).Width(w).Grow(1).FillHeight().MinHeight(0).Clip().Children(func() {
		s.fullCol = true
		defer func() { s.fullCol = false }()
		if s.item != "" {
			s.stageItem(c, k, float64(w), float64(h))
			return
		}
		s.stageFull(c, k, float64(w), float64(h))
	})
}

// The Side (owner 12-24: 「聊天在左、artifact 在右」): an Active column wide enough for both keeps
// the chat at the left and stands the artifact at its right, so one is read while the other is
// used. A narrower column is the artifact's alone, as before.
const (
	sideFeedMinW = 380 // the chat's least width beside an artifact
	sideItemMinW = 520 // the artifact's least width beside the chat
	sideFeedPart = 0.4 // the chat's share of the column
)

// itemSideSplit is the chat's width when the artifact in full stands beside it in a column
// activeW across; false when the column is the artifact's alone.
func (s *Store) itemSideSplit(activeW float32) (float32, bool) {
	if s.item == "" || s.full != "" || !s.itemInActive() || activeW < sideFeedMinW+sideItemMinW {
		return 0, false
	}
	feed := max(sideFeedMinW, float32(int(activeW*sideFeedPart)))
	return min(feed, activeW-sideItemMinW), true
}

// fullColFoot is the room under the sheet in the Active column: the pager only (the box is the dock's).
const fullColFoot = 40.0

// fullBoxSync opens the dock's box for each agent that comes into full in the Active column:
// the box and the view are one choice. Esc folds it to the capsule, its face that agent's.
// An artifact folds it (L267): the chat page's box does not follow it in; the capsule's face
// still opens one when asked.
func (s *Store) fullBoxSync() {
	if !s.inActive() {
		if s.full == "" && s.item == "" {
			s.pr.fullOpened = ""
		}
		return
	}
	id := s.full
	if id == "" {
		id = s.item
	}
	if s.pr.fullOpened == id {
		return
	}
	s.pr.fullOpened = id
	s.pr.open = s.full != "" && !s.shellAlone()
}

// maxKey is the head's ⤢, where the view can stand in the Active column; nil elsewhere. It says
// "Expand" on both cards (owner 12-20: one meaning for ⤢): the card takes the whole stage, its
// head kept. "Full screen" is the artifact's true full screen, edge to edge (art_full.go).
func (s *Store) maxKey() *cardKey {
	if !s.linkedFull() || s.stageW <= p6NarrowW {
		return nil
	}
	label, glyph := "Expand", "expand"
	if s.fullMax {
		label, glyph = "Back into the Active column", "collapse"
	}
	return &cardKey{id: "full-max", label: label, glyph: keyGlyph(glyph), do: func() { s.fullMax = !s.fullMax }}
}

// closeFull leaves the full view for the Agents page, whatever the trail says.
func (s *Store) closeFull() {
	s.trail = nil
	s.shutFull()
	s.full, s.card, s.fullMax = "", "", false
	s.stop = StopAgents
}

// fullHeadBar is the agent head's toolbar (head_bar.go): the look and ⋯, then back, full screen
// (where the view can stand in the Active column) and close. It returns the bar's left.
// Retiring the agent is the ⋯ menu's (⌘W), never the ×.
func (s *Store) fullHeadBar(c *ui.Context, k Ink, a *FleetAgent, sw float64, g fullGeo) float64 {
	var tools []barTool
	if !s.recordless(a) {
		tools = append(tools, s.lookTool(c, k, a)) // a plain shell keeps no record, and has no look
	}
	tools = append(tools, s.moreTool(c, k, "full-more", a.Name))
	keys := []cardKey{backKey("full-back", s.fullBackWord(), func() { s.openFull("") })}
	if m := s.maxKey(); m != nil {
		keys = append(keys, *m)
	}
	keys = append(keys, closeKey("full-close", a.Name, s.closeFull))
	return headBar(c, k, tools, keys, sw, float64(g.toolY)+float64(g.toolH)/2)
}

// fullKeysShown is whether the head carries the three keys (a desk's sheet, the merged dock).
func (s *Store) fullKeysShown() bool { return dockMergedOn && !s.geo().phone }
