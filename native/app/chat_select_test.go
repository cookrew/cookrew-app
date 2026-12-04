package app

import (
	"strings"
	"testing"
	"time"

	"github.com/egoist/mygo/ui"
)

// The transcript's words can be selected with the pointer and copied, as the
// page's text is in TranscriptView.tsx (a browser selects any text that is not
// user-select: none). Owner, 12-04: in CHAT, LOG and LIVE the body could not
// be selected or copied: nothing in the native transcript was Selectable.
func TestTranscriptWordsSelectAndCopy(t *testing.T) {
	for _, look := range []string{LookChat, LookLog} {
		t.Run(look, func(t *testing.T) {
			s, _, pump, cancel := deepStore(t)
			defer cancel()
			tt := ui.NewTester(s.View, 1180, 760)
			s.look = look
			s.openFull("rr-reviewer")
			pump("the transcript", func() bool { tt.Frame(); return s.chat != nil && s.chat.loaded })
			for i := 0; i < 6; i++ {
				tt.Frame()
			}
			reply := "Selectable answer words for the clipboard."
			turn := TraceBlock{ID: "t121", Ordinal: deepTurns + 1, Prompt: "Copy this", Reply: reply}
			s.chat.takeTail(streamTail{Block: &turn, Final: true, Total: deepTurns + 1})
			for i := 0; i < 6; i++ {
				tt.Advance(16 * time.Millisecond)
				tt.Frame()
			}
			r, ok := tt.Find(reply)
			if !ok {
				t.Fatalf("no reply on screen: %q", tt.Texts())
			}

			// A drag across the reply, then Cmd+C.
			y := r.Y + r.H/2
			tt.Press(r.X+1, y)
			tt.Move(r.X+r.W/2, y)
			tt.Move(r.X+r.W-1, y)
			tt.Release(r.X+r.W-1, y)
			tt.Frame()
			tt.Key(ui.Cmd, ui.KeyC)
			tt.Frame()
			if got := tt.Clipboard(); !strings.Contains(got, "answer words for the clipboard") {
				t.Fatalf("%s: a drag over the reply and Cmd+C copied %q", look, got)
			}

			// A drag from the prompt down into the reply holds both: one selection over the record.
			tt.SetClipboard("")
			p, ok := tt.Find("Copy this")
			if !ok {
				p, ok = tt.Find("You   Copy this") // the log's line names who spoke
			}
			if !ok {
				t.Fatalf("no prompt on screen: %q", tt.Texts())
			}
			tt.Press(p.X+1, p.Y+p.H/2)
			tt.Move(r.X+r.W/2, y)
			tt.Move(r.X+r.W-1, y)
			tt.Release(r.X+r.W-1, y)
			tt.Frame()
			tt.Key(ui.Cmd, ui.KeyC)
			tt.Frame()
			if got := tt.Clipboard(); !strings.Contains(got, "Copy this") || !strings.Contains(got, "for the clipboard") {
				t.Fatalf("%s: a drag from the prompt into the reply copied %q", look, got)
			}
		})
	}
}
