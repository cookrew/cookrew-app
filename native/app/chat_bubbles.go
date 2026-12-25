package app

import (
	"fmt"

	"github.com/egoist/mygo/ui"
)

// A bubble folds on its own (owner 12-11: 每个会话气泡一个 more/less, 点击会话气泡就触发): an
// answer over four lines and a prompt over six keep those lines with their own More under
// them, and a press on the bubble opens or folds it. Only text that really runs past its fold
// offers the control: the text is shaped at the bubble's own width, up to a frame, and the
// count of its whole lines says. A folded bubble is clipped by MaxLines, so no line stands
// half in it.
const (
	chatAnswerLines    = 4
	chatPromptLines    = 6
	chatBubbleFontSize = 13.5
	chatAnswerLineH    = 1.35 // an answer's leading
	chatPromptLineH    = 0    // a prompt's own
	chatBubbleMost     = 4096 // shaped texts kept across frames
)

type chatBubbleKind uint8

const (
	chatAnswerBubble chatBubbleKind = iota + 1
	chatPromptBubble
)

// chatBubbleKey names one bubble: its kind and the turn that wrote it. A prompt and an answer
// of the same turn differ by kind, two answers of one turn by when they ended and their words.
type chatBubbleKey struct {
	kind chatBubbleKind
	turn int
	at   float64
	text string
}

// chatBubbleKeyed adds a bubble's identity to a key, as a chat button's c.Key.
func chatBubbleKeyed(key any, id chatBubbleKey) any { return fmt.Sprintf("%v#%v", key, id) }

// chatBubbleState is one bubble: whether it is open, whether its text runs past the lines it
// keeps folded, and the press that opens or folds it.
type chatBubbleState struct {
	open     bool
	overflow bool
	toggle   func()
}

// chatBubble reports a bubble's state and its More/Less. An opened bubble asks the next frame to
// bring its Less into sight: on a phone the long text runs past the feed's foot, and a control
// under it cannot be pressed (owner 12-11: less 在原生移动端 app 没有触发缩回).
func (s *Store) chatBubble(c *ui.Context, agentID string, id chatBubbleKey) chatBubbleState {
	if s.chatBubbleOpen == nil {
		s.chatBubbleOpen = map[string]map[chatBubbleKey]bool{}
	}
	open := s.chatBubbleOpen[agentID][id]
	return chatBubbleState{open: open, toggle: func() {
		s.chatLetFoot = true
		if open {
			delete(s.chatBubbleOpen[agentID], id)
			c.Invalidate()
			return
		}
		if s.chatBubbleOpen[agentID] == nil {
			s.chatBubbleOpen[agentID] = map[chatBubbleKey]bool{}
		}
		s.chatBubbleOpen[agentID][id] = true
		s.chatReveal = id
		c.Invalidate()
	}}
}

// chatTakeReveal reports whether this bubble was the one just opened, once: the frame that draws
// it brings its Less into sight, and the next taps are the person's own.
func (s *Store) chatTakeReveal(id chatBubbleKey) bool {
	if s.chatReveal != id {
		return false
	}
	s.chatReveal = chatBubbleKey{}
	return true
}

// chatBubbleMore is how many lines of text stand past its kind's fold, shaped at the bubble's
// content width: what "Show all · +N lines" counts. The shaping is kept: a feed re-shapes only a
// text it has not seen.
func (s *Store) chatBubbleMore(c *ui.Context, kind chatBubbleKind, text string, width float32) int {
	lines := chatAnswerLines
	if kind == chatPromptBubble {
		lines = chatPromptLines
	}
	font := chatBubbleFont(c, kind)
	key := chatBubbleShape{text: text, width: width, font: font}
	n, ok := s.chatBubbleFit[key]
	if !ok {
		if s.chatBubbleFit == nil || len(s.chatBubbleFit) >= chatBubbleMost {
			s.chatBubbleFit = map[chatBubbleShape]int{}
		}
		n = len(ui.ShapeText(text, font, width).Lines())
		s.chatBubbleFit[key] = n
	}
	return max(0, n-lines)
}

// chatBubbleFont is the font a feed bubble's words are set in.
func chatBubbleFont(c *ui.Context, kind chatBubbleKind) ui.Font {
	font := ui.Font{Family: c.Theme().Font, Size: chatBubbleFontSize, LineHeight: chatAnswerLineH}
	if kind == chatPromptBubble {
		font.LineHeight = chatPromptLineH
	}
	if font.Family == sorbetFace {
		font.Size = sorbetBody
		font.LineHeight = chatAnswerLineH
	}
	return font
}

// chatSaidKey names a feed bubble among its agent's held and forwarded messages.
func chatSaidKey(id chatBubbleKey) string { return fmt.Sprintf("say#%v", id) }

// chatSaidPiece is a feed bubble's words, drawn as el, for a finger to hold (say_hold.go).
func chatSaidPiece(c *ui.Context, kind chatBubbleKind, el ui.Element, text string, width float32) saidPiece {
	return saidPiece{el: el, shape: func() (*ui.TextLayout, string) {
		return ui.ShapeText(text, chatBubbleFont(c, kind), width), text
	}}
}

// chatBubbleShape is one shaping: a text, the width it wraps at and the font it is set in.
type chatBubbleShape struct {
	text  string
	width float32
	font  ui.Font
}
