package app

import "github.com/egoist/mygo/ui"

// WHERE AN ARTIFACT'S CARD STANDS (owner 12-25: not so many artifact views; the card and full
// screen are enough to show the real page, and each further renderer to switch between is a
// cost of its own). An artifact shows its real page in two forms and no others:
//
//   - its CARD (artifact_card.go), on the window an agent's card stands on (card_window.go);
//   - FULL SCREEN (art_full.go), the page alone over the whole window.
//
// There is no pinned panel with tabs, splits and floating windows, no panel under a transcript
// and no operating pictures any more: each was another renderer of the same page, and another
// stream to keep. Where the card stands follows the stage's width, never the kind of machine
// the store reads (this Mac's own agents, another machine's, a sandbox's):
//
//   - a desk with room for both keeps the conversation at the left (the chat, or the agent in
//     full) and stands the card at its right: one is read while the other is used, and the box
//     under the conversation still speaks to it. The line between them drags the card's width.
//   - a narrower desk gives the card the conversation's column, and a phone the whole stage as
//     a sheet from its foot; closing the card shows the conversation again, where it was.
//
// The card the person opened is s.item. With none opened, a desk with room shows the pinned
// one (the room's coboard first), so the board is watched beside the crew: its first key hides
// it, and a tab at the conversation's edge brings it back. Hidden or not, and its width, are
// kept per workspace (shell_state.go · cookrew.agents-rail).

const (
	// The two least widths fit the app's first window (1180 wide) with the dock at the stage's
	// left and Bench & Shelf at its own first width: 846 for the conversation and the card.
	paneConvMinW = 400 // the conversation's least width beside an artifact card: an agent's head keeps its name
	paneMinW     = 420 // the card's least width beside the conversation
	paneConvPart = 0.4 // the conversation's share of the room, until the line is dragged
	paneLineW    = 10  // the line's grip, over the gap between the two cards
)

// panePref is one workspace's artifact pane as the person left it: hidden, its dragged width,
// and the order the pinned cards were moved into (the Shelf's, and which is shown first).
type panePref struct {
	Folded bool     `json:"folded,omitempty"`
	Width  float64  `json:"width,omitempty"`
	Order  []string `json:"order,omitempty"`
}

func (p panePref) empty() bool { return !p.Folded && p.Width == 0 && len(p.Order) == 0 }

// paneState is the pane's hands: the prefs by workspace, the card that stands this frame, and,
// for a machine entered in another's window, the name its prefs are kept under there.
type paneState struct {
	prefs map[string]panePref
	// shown is the artifact whose card stands this frame (paneShownID): the Shelf rings its row.
	shown string
	// scope is the machine a nested store reads (a machine entered, a room's sandbox): its
	// workspaces' prefs are kept in the window's store, under it.
	scope string
	// kept is where a store with no prefs file keeps its prefs, under keptKey (pane_kept.go).
	kept    keptKV
	keptKey string
}

// paneWorkspace is the open workspace's id, "" with none open.
func (s *Store) paneWorkspace() string {
	if ws := s.openWorkspace(); ws != nil {
		return ws.ID
	}
	return ""
}

// paneKey is the name ws's prefs are kept under: its id, after the machine's in a nested store.
func (s *Store) paneKey(ws string) string {
	if ws == "" || s.dockHost == nil {
		return ws
	}
	return s.pane.scope + "/" + ws
}

// panePrefOf is ws's pane as the person left it. A machine entered in this window keeps its
// own in the window's store: it has no prefs file, and the person is the same one.
func (s *Store) panePrefOf(ws string) panePref { return s.dockOwner().pane.prefs[s.paneKey(ws)] }

// setPanePref keeps ws's pane as p, in a new map (the old one may be read
// elsewhere this frame), and writes the prefs file.
func (s *Store) setPanePref(ws string, p panePref) {
	s.holdPanePref(ws, p)
	s.dockOwner().saveShellPrefs()
}

// holdPanePref is setPanePref without the write: a drag writes once, as it ends.
func (s *Store) holdPanePref(ws string, p panePref) {
	if ws == "" {
		return
	}
	owner, key := s.dockOwner(), s.paneKey(ws)
	next := make(map[string]panePref, len(owner.pane.prefs)+1)
	for id, v := range owner.pane.prefs {
		next[id] = v
	}
	if p.empty() {
		delete(next, key)
	} else {
		next[key] = p
	}
	owner.pane.prefs = next
}

// foldPane hides (or shows) the open workspace's pinned card beside the conversation.
func (s *Store) foldPane(folded bool) {
	ws := s.paneWorkspace()
	p := s.panePrefOf(ws)
	if p.Folded == folded {
		return
	}
	p.Folded = folded
	s.setPanePref(ws, p)
}

// deskPage is whether the Agents page stands as a desk's: Bench & Shelf at the left, and the
// conversation beside them, with cards in it and next to it (full_active.go).
func (s *Store) deskPage() bool {
	return s.linkedFull() && (s.stop == StopAgents || s.stop == StopArtifacts) && !p6Narrow(s.stageW) && s.openWorkspace() != nil
}

// activeWidth is the room right of Bench & Shelf on a desk's Agents page: the conversation's,
// and an artifact card's beside it.
func (s *Store) activeWidth() float32 {
	width := f32(max(1, s.stageW-s.agentsStageLeft(s.stageW)))
	return max(1, width-s.benchWidth(width))
}

// benchWidth is Bench & Shelf's width on a page width across: the person's, the conversation kept its least.
func (s *Store) benchWidth(width float32) float32 {
	return min(s.chatSideWidth(width), max(chatSideMinW, width-chatActiveMinW))
}

// twoPanes is whether the desk has room for the conversation and an artifact card side by side.
func (s *Store) twoPanes() bool {
	return s.deskPage() && s.activeWidth() >= paneConvMinW+paneMinW
}

// itemAlone is whether it stands over the conversation instead: a phone's sheet, a narrow desk's
// column. Then there is no box (owner 12-17, L267), and closing it shows the conversation again.
func (s *Store) itemAlone() bool { return s.item != "" && !s.twoPanes() }

// promptItem is the artifact the box's words are about: the one standing alone. Beside the
// conversation the box is the conversation's, and the card changes nothing about who hears it.
func (s *Store) promptItem() string {
	if s.itemAlone() {
		return s.item
	}
	return ""
}

// paneDefault is the artifact the pane shows when the person opened none: the room's coboard,
// pinned or not (owner 12-10), else the first pinned card in the person's order. "" with neither.
func (s *Store) paneDefault() string {
	if b := s.roomCoboard(); b != nil {
		return b.ID
	}
	if cards := pinnedOrdered(s.pinnedCards(), s.panePrefOf(s.paneWorkspace()).Order); len(cards) > 0 {
		return cards[0].ID
	}
	return ""
}

// paneShownID is the artifact whose card stands: the one the person opened, else the pane's
// default on a desk with room for it, unless it is hidden or an agent has the whole stage.
func (s *Store) paneShownID() string {
	if s.item != "" {
		return s.item
	}
	if !s.twoPanes() || s.fullMax && s.full != "" || s.panePrefOf(s.paneWorkspace()).Folded {
		return ""
	}
	return s.paneDefault()
}

// paneWidth is the card's width beside the conversation in a room activeW wide: the person's,
// else what the conversation's share leaves; each keeps its least.
func (s *Store) paneWidth(activeW float32) float32 {
	w := float32(s.panePrefOf(s.paneWorkspace()).Width)
	if w == 0 {
		w = activeW - max(paneConvMinW, float32(int(activeW*paneConvPart)))
	}
	return max(paneMinW, min(w, activeW-paneConvMinW))
}

// paneLayout is the artifact pane this frame, in the room right of Bench & Shelf.
type paneLayout struct {
	id     string  // the artifact whose card stands, "" for none
	w      float32 // its width beside the conversation; 0 when it stands over it
	docked bool    // it is the pane's default, not one the person opened: its first key hides it
	tab    bool    // nothing stands, and the hidden default has its tab at the conversation's edge
}

// paneLayoutIn is the pane in a room activeW wide.
func (s *Store) paneLayoutIn(activeW float32) paneLayout {
	two := s.twoPanes()
	if s.item != "" {
		if !two {
			return paneLayout{id: s.item}
		}
		return paneLayout{id: s.item, w: s.paneWidth(activeW)}
	}
	if !two {
		return paneLayout{}
	}
	def := s.paneDefault()
	if def == "" {
		return paneLayout{}
	}
	if s.panePrefOf(s.paneWorkspace()).Folded {
		return paneLayout{tab: true}
	}
	return paneLayout{id: def, w: s.paneWidth(activeW), docked: true}
}

// paneLine is the line between the conversation and the card, at the card's left edge and h
// tall: dragged, it moves the card's width.
func (s *Store) paneLine(c *ui.Context, k Ink, activeW, paneW, h float32) {
	line := ui.Box(c.Key("pane-line")).Absolute().Left(-paneLineW/2).Top(0).Size(paneLineW, h).Cursor(ui.CursorResizeEW).
		Label("Resize the artifact card").AlignItems(ui.Center).Justify(ui.Center).Children(func() {
		ui.Box(c).Size(3, 36).Radius(k.R(2)).Background(k.Hair2).IgnoreInput(true)
	})
	if dx, _, ok := line.Dragged(); ok && dx != 0 {
		ws := s.paneWorkspace()
		p := s.panePrefOf(ws)
		p.Width = float64(max(paneMinW, min(paneW-dx, activeW-paneConvMinW)))
		s.holdPanePref(ws, p)
	}
	if _, _, ended := line.DragEnded(); ended {
		s.dockOwner().saveShellPrefs() // kept for the next start, once the drag ends
	}
}

// paneTabW is the gutter the hidden pane keeps at the conversation's right, for its tab.
const paneTabW = 30

// paneTab is the hidden pane's way back: a slim gutter at the conversation's right with one
// key at its top, which shows the pinned card again. It stands beside the conversation, never
// over its words.
func (s *Store) paneTab(c *ui.Context, k Ink) {
	words := "Show " + s.titleOfItem(s.paneDefault())
	ui.Column(c.Key("pane-gutter")).Width(paneTabW).FillHeight().Padding(14, 0, 0, 0).AlignItems(ui.Center).Children(func() {
		tab := ui.Column(c.Key("pane-show")).Size(24, 46).Gap(5).AlignItems(ui.Center).Justify(ui.Center).Radius(k.R(8)).
			Background(k.Card).InsetShadow(0, 0, 0, 1, k.Hair2).Label(words).Tooltip(words).Children(func() {
			ui.Text(c, "«").Font(Mono).FontSize(12).LineHeight(1).TextColor(k.InkSoft)
			pinGlyph(c, k, k.Seal, 13, true)
		})
		tapButton(tab, k.Ink, k.R(8), false, func() { s.foldPane(false) })
		s.markKeys(tab.Bounds()) // a note at the window's top right stands under it (notice_place.go)
	})
}

// castSweep ends the page's stream once no card asked for it: a card hidden, a stage grown too
// narrow for two, another stop. A page is streamed only while it is on the screen; two frames
// of grace keep a walk between views from dialling it twice.
func (s *Store) castSweep() {
	if s.cast == nil || s.castAsked {
		s.castAsked, s.castIdle = false, 0
		return
	}
	if s.castIdle++; s.castIdle >= castIdleFrames {
		s.castIdle = 0
		s.closeCast()
	}
}

// castIdleFrames is how many frames a stream may go unasked before it ends.
const castIdleFrames = 2
