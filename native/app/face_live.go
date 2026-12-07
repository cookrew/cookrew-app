package app

import (
	"math"

	"github.com/cookrew/cookrew-app/native/app/zoom"
	"github.com/egoist/mygo/ui"
)

// EVERY FACE SAYS ITS STATE THE SAME WAY (owner 12-04: "agent状态现在在很多显示的是
// 静态的"). The renderer has two faces and nothing else:
//
//   - InkAvatar.tsx: the ink in its state, moving as the state says (zoom.css:
//     working laps its ring, waiting blinks its red ring and glyph), still
//     under reduced motion. inkFace draws it.
//   - AgentFace.tsx: InkAvatar with what the agent waits on, read from the
//     stores (subagents' beads, the running count's seal, a monitor's watch).
//     agentFace draws it.
//
// Which surface uses which is the renderer's choice, kept here per call site:
// AgentFace on the crew, the card, the full view's head and its deck preview,
// the bar's groups, a workspace tile's faces, the canvas's agent rows and the
// prompt's faces; InkAvatar on the devices stop's screens, another machine's
// card and bar row, the bar's waiting card, the pets' and an item's used-by
// faces, the who picker, the wait menu, the board's search rows and a subagent.

// inkFace is InkAvatar: f in status, moving as status moves unless motion is reduced.
func (s *Store) inkFace(c *ui.Context, f *Face, size float32, status string) ui.Element {
	return s.avatarLive(c, f, size, status, s.p6FaceNow())
}

// agentFace is AgentFace: the face of agent id in its given state, with its beads,
// seal and watch over it (face_watch.go); size DIPs across, inked at weight.
func (s *Store) agentFace(c *ui.Context, k Ink, id, harness, given string, orch bool, size float32, weight string) ui.Element {
	status := s.faceStatus(id, given)
	// The MACHINE bar's faces stand in a small display: a navy field inside a 1px bezel, the
	// state as a square LED (skin_poi.go · screenBox). Small marks on buttons keep their size.
	faceSize, pad := size, float32(0)
	if k.machineBar() && size >= 20 {
		pad = 2
		faceSize = size - 2*pad
	}
	box := ui.Box(c).Size(size, size).Padding(pad).Children(func() {
		s.inkFace(c, FaceOfToned(id, harness, status, orch, weight, k.machineBar()), faceSize, status)
		s.faceMarks(c, k, id, given, faceSize, weight)
	})
	return k.screenBox(box, size, status)
}

// pipTone is StageView.tsx · statusOf: the pager dot's state, an agent at rest
// or done but watching through a monitor in the watch's teal.
func (s *Store) pipTone(id, status string) string {
	if len(s.monsOf(id)) > 0 && (status == "idle" || status == "done") {
		return "monitoring"
	}
	return status
}

// pipMotion is how an agent's pager dot moves now (deck.css · cr-deck-lap,
// cr-deck-blink): the working arc's turn in degrees and the waiting dot's
// opacity. Still under reduced motion, and the one in front never moves.
func pipMotion(tone string, on, reduced bool, now float64) (turn, opacity float64) {
	if on || reduced {
		return 0, 1
	}
	switch tone {
	case "working":
		// cr-deck-lap: 1.8 s, linear.
		return math.Mod(now, 1800) / 1800 * 360, 1
	case "waiting":
		// cr-deck-blink: 1.2 s ease-in-out, 0.35 at its middle.
		return 0, zoom.M15Keyframes(now, 1200, []zoom.M15Frame{{At: 0.5, V: 0.35}}, zoom.M15CSSEaseInOut, 1, false)
	}
	return 0, 1
}
