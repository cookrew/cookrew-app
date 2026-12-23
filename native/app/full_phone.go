package app

import "github.com/egoist/mygo/ui"

// AN AGENT IN FULL ON A PHONE (full-views.css and transcript-paper.css @media
// (max-width: 700px), deck.css): the sheet 8 from the stage's sides and top and
// 100 over its foot; its head 50 tall, a 34 face, the name at 13 over its state
// at 10, the tools 32×30 at its right short of the ×; the transcript the sheet's
// width, 8 in, the agent's bubble out to the edge and yours up to 88% of it.
// Owner 12-10 (S24): the desk's numbers left the name "•••" and the chat a
// column under half the sheet; then (01:26) the bubbles run to the sheet's own
// edges, yours at the right, the agent's at the left with no face of its own.
// The desktop keeps its own.

// fullGeo is how the sheet of an agent in full stands in the stage and lays out its head.
type fullGeo struct {
	inset, foot  float64
	face         float32 // the face's size, at faceX, faceY
	faceX, faceY float32
	whoX, whoY   float32 // the name over the state word
	title, state float32 // their sizes
	toolY        float32
	toolW, toolH float32 // a head tool's box (makeTool, stageDeskTool, the look's toggle's height)
	toolsRight   float32 // a phone's tools end this far in from the sheet's right; 0 is the desk's place
	delRight     float32 // the ×, its left this far in from the sheet's right
	delY         float32
	rule         float32 // the head's hairline; the body starts under it
	bodyFoot     float32 // the sheet under the body
	chatPad      float32 // the transcript's side padding (.ctx-transcript)
	agentPct     float32 // the agent's bubble row, of the turn's width (.ctx-chat-agent max-width)
	promptPct    float32 // your bubble, of the turn's width (.ctx-block-prompt max-width)
	promptSize   float32 // your words' size
	plus         float32 // a maker's + mark (.zv-fv-arts-btn b): its size and top
	plusTop      float32
	whoGap       float32 // between the name and the state
	turnInset    float32 // a turn's bubbles in from the transcript's sides (.look-chat .ctx-block: 4)
	replyFace    bool    // the agent's face beside its words (a phone's head already shows it)
	foldLift     float32 // the fold's line lifted to Chrome's (MyGo's mono sits low)
	secretRight  float32 // the secret's field under the tools
	secretTop    float32
	phone        bool
}

var (
	deskFullGeo = fullGeo{inset: deckInset, foot: deckFoot, face: 32, faceX: 15, faceY: 18, whoX: 59, whoY: 10, title: 21, state: 10.5,
		toolY: 20, toolW: 30, toolH: 28, delRight: 31, delY: 9, rule: 65, bodyFoot: 3, chatPad: 16, turnInset: 4, replyFace: true, promptSize: 13.5, plus: 9, plusTop: -1, secretRight: 74, secretTop: 54}
	phoneFullGeo = fullGeo{inset: 8, foot: 100, face: 26, faceX: 11, faceY: 13, whoX: 46, whoY: 9, whoGap: 1, plus: 10, plusTop: -3, title: 13, state: 10,
		toolY: 11, toolW: 32, toolH: 30, toolsRight: 35, delRight: 29, delY: 7, rule: 50, bodyFoot: 3, chatPad: 0, foldLift: -1.5,
		agentPct: 1, promptPct: 0.88, promptSize: 13, secretRight: 27, secretTop: 44, phone: true}
)

// fullGeoFor is the geometry for a stage w wide.
func fullGeoFor(w float64) fullGeo {
	if w <= p6NarrowW {
		return phoneFullGeo
	}
	return deskFullGeo
}

// geo is this frame's full-view geometry (set by stageFull before the sheet is drawn).
func (s *Store) geo() fullGeo {
	if s.deep.phone {
		return phoneFullGeo
	}
	return deskFullGeo
}

// headToolsWidth is the head's tools in a row: the look's toggle, the three makers,
// the remote desktop when this window can share one, and a room's own tools.
func (s *Store) headToolsWidth(a *FleetAgent, g fullGeo, room float32) float32 {
	// The makers left the head for the Shelf (owner 12-15): the look and the room remain.
	n, w := 0, float32(0)
	if !s.recordless(a) {
		n, w = n+1, w+48
	}
	if room > 0 {
		n, w = n+1, w+room
	}
	if n == 0 {
		return 0
	}
	return w + float32(n-1)*6
}

// chatBubbleMax is the widest the agent's bubble may be in a turn w wide
// (TranscriptRow.tsx · .ctx-chat-agent: its face, 8, the bubble).
func (g fullGeo) chatBubbleMax(w float32) float32 {
	if g.agentPct > 0 {
		face := float32(0)
		if g.replyFace {
			face = 30 + 8
		}
		return (w-2*g.turnInset)*g.agentPct - face
	}
	return w - 4 - 30 - 8 - 92
}

// chatPromptMax is the widest your bubble may be in a turn w wide.
func (g fullGeo) chatPromptMax(w float32) float32 {
	if g.promptPct > 0 {
		return (w - 2*g.turnInset) * g.promptPct
	}
	return w * 0.62
}

// headWhoWidth is the room for the name and state: from their x to the tools, 9 short.
func (g fullGeo) headWhoWidth(sw, toolsX float32) float32 {
	if g.phone {
		return max(0, toolsX-9-g.whoX)
	}
	return sw - 73 - 260
}

// faceBox is the head's face box at the geometry's size, so a drop on it lands where it shows.
func (g fullGeo) faceBox(c *ui.Context, k Ink, key string) ui.Element {
	return ui.Box(c.Key(key)).Size(g.face, g.face).Radius(k.R(g.face / 2))
}

// lookText is the look toggle's word: mono 10 at .14em, a phone's control 11 at .06em (phone-type.css).
func lookText(c *ui.Context, g fullGeo, word string) ui.Element {
	if g.phone {
		return ui.Text(c, word).Font(Mono).FontSize(11).LetterSpacing(0.66)
	}
	return ui.Text(c, word).Font(Mono).FontSize(10).LetterSpacing(1.4)
}

// chatMarkdown is an agent's words in the chat, at a phone's sizes on a phone.
func (s *Store) chatMarkdown(c *ui.Context, k Ink, src string, w float32, seen func(saidPiece)) {
	if g := s.geo(); g.phone {
		// Lifted as the fold's line is: MyGo sets these faces a pixel lower than Chrome.
		ui.Column(c).MaxWidth(w).Translate(0, g.foldLift).Children(func() { phoneMarkdownSeen(c, k, src, w, seen) })
		return
	}
	Markdown(c, k, src, w)
}
