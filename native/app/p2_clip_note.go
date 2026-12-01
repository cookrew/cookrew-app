package app

import (
	"strings"
	"time"

	"github.com/egoist/mygo/ui"
)

// A beat of feedback under the head when the tray's PASTE key reads the
// clipboard (TerminalOverlay.tsx · clipNote): "Pasted", "Nothing to paste",
// or "Clipboard blocked here", for 1.6s. The renderer's paste needs the live
// terminal (requestPaste returns without its xterm), so the note is the live
// look's. styles.css · .popout-clip-note: 4 12 in on the paper, 11px body
// capitals at .06em in the soft ink, a rule under it.

const p2ClipFor = 1600 * time.Millisecond

// p2ClipH is the note's height: 4 + the 11px line (14) + 4 and its 1px rule.
const p2ClipH = 23

type p2Clip struct {
	agent, text string
	at          time.Time
}

// p2NoteClip shows text under agent's head for 1.6s.
func (s *Store) p2NoteClip(agent, text string) {
	s.deep.clip = p2Clip{agent: agent, text: text, at: time.Now()}
	s.wakeAfter(p2ClipFor + 20*time.Millisecond)
}

// p2ClipOf is the note shown for agent now, if any.
func (s *Store) p2ClipOf(agent string) string {
	n := s.deep.clip
	if n.agent != agent || n.text == "" || time.Since(n.at) >= p2ClipFor {
		return ""
	}
	return n.text
}

func (s *Store) p2ClipLine(c *ui.Context, k Ink, text string, w float32) ui.Element {
	return ui.Row(c).Size(w, p2ClipH).Padding(4, 12, 4, 12).AlignItems(ui.Center).Background(k.Paper).
		BorderWidth(0, 0, 1, 0).BorderColor(k.Rule).PassThrough().Label(text).Children(func() {
		ui.Text(c, strings.ToUpper(text)).Font(Sans).FontSize(11).LetterSpacing(0.66).TextColor(k.InkSoft).NoWrap()
	})
}
