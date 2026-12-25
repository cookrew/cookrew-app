package app

import "github.com/egoist/mygo/ui"

// An agent in full on the Agents page (owner 12-15, L194): 「首页不展示 inputbox，点击 reply 或者任何
// agent 直接进入到 agent fullview 视图中回复，fullview 视图只在 active agents 的范围内打开（desktop
// UX），并加上全屏按钮，返回 / 全屏 / 关闭，这三个按键放一块」, and 「输入框选中的 agent 和 agent
// fullview 视图的切换是联动的」.
//
//   - the home page's box only makes new agents: replying is done in the agent's full view;
//   - Reply, a face, a bench row or a pick in the box opens that agent in full; on a desk the
//     sheet stands in the Active column, the bench at its left and an artifact's card at its
//     right (artifact_pane.go), and its ⤢ gives it the whole stage;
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
	return s.deskPage() && !s.fullMax && s.full != "" && s.stop == StopAgents
}

// itemInActive is whether the artifact the person opened stands on the Agents page, as an agent
// does (owner 12-16: artifacts in the one Active view): beside the conversation where there
// is room for both, in the conversation's column where there is not (artifact_pane.go).
func (s *Store) itemInActive() bool { return s.deskPage() && s.item != "" }

// inActive is whether whatever is in full, an agent or an artifact, stands on the Agents page.
func (s *Store) inActive() bool { return s.fullInActive() || s.itemInActive() }

// chatPageOn is whether the Agents chat page is drawn: on its own, or round an agent or an artifact in full.
func (s *Store) chatPageOn() bool { return s.agentsChatOn() || s.inActive() }

// oneBarOn is whether the dock is the one bar (owner 12-17: 统一一下输入框，active和fullview的表现
// 不一致): the box always there, the capsule's icons at its head, on the chat page and in an agent's
// full view alike (a phone's pushed page, the Active column, the whole stage). Only the chip after
// the icons differs: the agent the words go to, if any. An artifact standing over the conversation
// has no box (owner 12-17, L267: the box under an artifact's view retires): the dock is the capsule.
// Beside the conversation the card takes nothing from it: the box stays, and speaks to the
// conversation (owner 12-25). Nor has a shell on a desk a box: its terminal takes the keyboard
// (shell_card.go).
func (s *Store) oneBarOn() bool {
	if !s.linkedFull() || s.stop != StopAgents || s.openWorkspace() == nil {
		return false
	}
	return !s.itemAlone() && !s.shellAlone()
}

// chatFullColumn draws the agent in full in the conversation's column, w by h.
func (s *Store) chatFullColumn(c *ui.Context, k Ink, w, h float32) {
	ui.Box(c.Key("chat-full")).Width(w).Grow(1).FillHeight().MinHeight(0).Clip().Children(func() {
		s.fullCol = true
		defer func() { s.fullCol = false }()
		s.stageFull(c, k, float64(w), float64(h))
	})
}

// artifactColumn draws artifact id's card in a column of the Agents page, w by h: the pane
// beside the conversation, or the conversation's own column where there is no room for both.
// docked: it is the pane's own pinned card. An artifact the workspace no longer has closes.
func (s *Store) artifactColumn(c *ui.Context, k Ink, id string, w, h float32, docked bool) {
	ui.Box(c.Key("chat-item")).Width(w).FillHeight().MinHeight(0).Clip().Children(func() {
		s.fullCol = true
		defer func() { s.fullCol = false }()
		if !s.artifactCardIn(c, k, id, float64(w), float64(h), docked) && id == s.item {
			s.openItem("") // gone: the conversation again
		}
	})
}

// fullColFoot is the room under the sheet in the Active column: the pager only (the box is the dock's).
const fullColFoot = 40.0

// fullBoxSync opens the dock's box for each agent that comes into full in the Active column:
// the box and the view are one choice. Esc folds it to the capsule, its face that agent's.
// An artifact standing over the conversation folds it (L267): the box does not follow it in,
// and comes back with the agent it covered; one beside the conversation changes nothing.
func (s *Store) fullBoxSync() {
	switch {
	case s.itemAlone() && s.itemInActive():
		if key := "#" + s.item; s.pr.fullOpened != key {
			s.pr.fullOpened, s.pr.open = key, false
		}
	case s.fullInActive():
		if s.pr.fullOpened != s.full {
			s.pr.fullOpened = s.full
			s.pr.open = !s.shellAlone()
		}
	case s.full == "" && s.item == "":
		s.pr.fullOpened = ""
	}
}

// maxKey is the head's ⤢, where the view can stand in the Active column; nil elsewhere. It says
// "Expand" on both cards (owner 12-20: one meaning for ⤢): the card takes the whole stage, its
// head kept. "Full screen" is the artifact's true full screen, edge to edge (art_full.go).
func (s *Store) maxKey() *cardKey {
	if !s.deskPage() {
		return nil
	}
	label, glyph := "Expand", "expand"
	if s.fullMax {
		label, glyph = "Back into the Active column", "collapse"
	}
	return &cardKey{id: "full-max", label: label, glyph: keyGlyph(glyph), do: func() {
		if s.fullMax = !s.fullMax; s.fullMax {
			s.closeItem() // the whole stage is the agent's: the card the person opened gives way
		}
	}}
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
		tools = append(tools, s.lookTool(c, k, a, sw < fullHeadNarrowW)) // a plain shell keeps no record, and has no look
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
