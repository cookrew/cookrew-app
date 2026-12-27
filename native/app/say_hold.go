package app

import (
	"time"
	"unicode/utf16"

	"github.com/egoist/mygo/ui"
)

// A SENTENCE HELD (owner 12-23: 手机上点按体验优化，复制，长按回复某句). A finger held on what was
// said, in the feed or in an agent's full view, marks the sentence under it and offers, over it:
//   - Reply: the box takes the agent with the sentence as a quote over it, sent with the words;
//   - Forward: a batch opens with it, for another workspace (say_forward.go);
//   - Copy: the sentence (a code block whole);
//   - Copy all: the whole message.
// On a desk a right click on a feed bubble offers the same; the full view's words select there.

// sayCopiedFor is how long the menu says Copied before it goes.
const sayCopiedFor = 900 * time.Millisecond

const (
	sayMenuH    = 56 // a thumb's height, the glyph over its word
	sayMenuGap  = 8
	sayMenuEdge = 8
	sayMenuW    = 276 // about its three acts, until a frame has laid it out
)

// sayHold is the held sentence: whose message, which piece of it, the words, and where.
type sayHold struct {
	agent, key string
	who        string // who said it
	piece      int
	from, to   int // in the piece, UTF-16
	said, all  string
	// rest is set while all is only the message's start; partial, when the sentence may run past
	// it, held at unit at. What needs words that are not here waits for them.
	rest      *saidRest
	partial   bool
	at        int
	x         float32 // the finger's
	top, foot float32 // the sentence's, in the window
	copied    time.Time
}

// saidPiece is one run of a message's words as drawn: its element, its words' inset in it, and its
// shaping (made only when a finger asks). whole: held anywhere, all of it is taken (a code block).
type saidPiece struct {
	el        ui.Element
	left, top float32
	whole     bool
	shape     func() (*ui.TextLayout, string)
}

// saidWords is one message to hold: whose it is, who said it, what names it, and its words. rest is
// set when the words are only its start.
type saidWords struct {
	agent, who, key, all string
	rest                 *saidRest
}

// saidRest reads a cut message whole (prompt_cut.go).
type saidRest struct {
	read         func(then func(words string))
	busy, failed func() bool
}

// holdSaid lets the message all of agent id, drawn in host as pieces, be held; key names it.
// It is called once host's children are built.
func (s *Store) holdSaid(c *ui.Context, k Ink, host ui.Element, id, who, key, all string, rightClick bool, pieces ...saidPiece) {
	s.holdSaidOf(c, k, host, saidWords{agent: id, who: who, key: key, all: all}, rightClick, pieces...)
}

func (s *Store) holdSaidOf(c *ui.Context, k Ink, host ui.Element, m saidWords, rightClick bool, pieces ...saidPiece) {
	s.forwardMark(k, host, forwardItem{key: m.agent + "/" + m.key, from: m.who, text: m.all}, m.rest)
	if (shelfTouch(c) && host.LongPressed()) || (rightClick && host.RightClicked()) {
		px, py, _ := host.PointerPosition()
		x, y := host.LocalToWindow(px, py)
		s.sayHeld(m, x, y, pieces)
	}
	h := s.sayHold
	if h == nil || h.agent != m.agent || h.key != m.key || h.piece >= len(pieces) {
		return
	}
	p := pieces[h.piece]
	layout, words := p.shape()
	if h.to > len(utf16.Encode([]rune(words))) {
		return // the message changed under the menu
	}
	rects := layout.SelectionRects(ui.TextInputRange{Start: h.from, End: h.to})
	mark := sayMark(k)
	p.el.Draw(func(pt *ui.Painter, r ui.Rect) {
		for _, m := range rects {
			pt.Fill(ui.Rect{X: r.X + p.left + m.X - 1, Y: r.Y + p.top + m.Y, W: m.W + 2, H: m.H}, mark, k.RF(3))
		}
	})
}

// sayMark is what a held sentence is marked in: a highlighter's, under the words. Sorbet's Gold is
// its ink, which greyed them.
func sayMark(k Ink) ui.Color {
	switch {
	case k.sorbet == nil:
		return k.Gold.Alpha(0.28)
	case k.Dark:
		return k.sorbet.butterA.Alpha(0.4)
	}
	return k.sorbet.butterA
}

// sayHeld opens the menu on the sentence at x, y in the window: in the piece there, else the nearest.
func (s *Store) sayHeld(m saidWords, x, y float32, pieces []saidPiece) {
	best, near := -1, float32(0)
	for i, p := range pieces {
		b := p.el.Bounds()
		if b.H <= 0 {
			continue
		}
		off := max(b.Y-y, y-b.Y-b.H, 0) + max(b.X-x, x-b.X-b.W, 0)
		if best < 0 || off < near {
			best, near = i, off
		}
	}
	if best < 0 {
		return
	}
	p := pieces[best]
	b := p.el.Bounds()
	layout, words := p.shape()
	units := utf16.Encode([]rune(words))
	from, to, at := 0, len(units), 0
	if !p.whole {
		at = layout.IndexAt(ui.Point{X: x - b.X - p.left, Y: y - b.Y - p.top})
		from, to = sentenceAt(words, at)
	}
	if from >= to {
		return
	}
	h := &sayHold{agent: m.agent, who: m.who, key: m.key, piece: best, from: from, to: to, said: string(utf16.Decode(units[from:to])), all: m.all, x: x, top: y, foot: y,
		rest: m.rest, partial: m.rest != nil && to >= len(units), at: at}
	for i, m := range layout.SelectionRects(ui.TextInputRange{Start: from, End: to}) {
		top, foot := b.Y+p.top+m.Y, b.Y+p.top+m.Y+m.H
		if i == 0 {
			h.top, h.foot = top, foot
			continue
		}
		h.top, h.foot = min(h.top, top), max(h.foot, foot)
	}
	s.sayHold = h
	s.sayRest(h)
}

// sayRest reads the held message whole, when only its start is here.
func (s *Store) sayRest(h *sayHold) {
	if h.rest == nil {
		return
	}
	h.rest.read(func(words string) {
		if h.partial {
			h.from, h.to = sentenceAt(words, h.at)
			h.said = string(utf16.Decode(utf16.Encode([]rune(words))[h.from:h.to]))
		}
		h.all, h.rest, h.partial = words, nil, false
	})
}

// sayReply is Reply: the agent's box, the sentence quoted over it.
func (s *Store) sayReply(id, said string) {
	s.sayHold = nil
	s.setQuote(id, sayQuoteOf(said))
	if s.full == id {
		s.openPrompt()
		return
	}
	if a := s.slipAgent(id); a != nil {
		s.chatPick(*a, true)
	}
}

// sayMenu draws the held sentence's acts over it, or under it where the screen's head is too near.
func (s *Store) sayMenu(c *ui.Context, k Ink, ww, wh float32) {
	h := s.sayHold
	if h == nil {
		return
	}
	if !h.copied.IsZero() && time.Since(h.copied) >= sayCopiedFor {
		s.sayHold = nil
		return
	}
	// The press that puts it away does nothing else.
	ui.Box(c.Key("say-scrim")).Absolute().Left(0).Top(0).Size(ww, wh).ZIndex(129).OnClick(func() { s.sayHold = nil })
	if c.Shortcut(0, ui.KeyEscape) {
		s.sayHold = nil
		return
	}
	menu := ui.Row(c.Key("say-menu")).Absolute().ZIndex(130).Height(sayMenuH).AlignItems(ui.Center).Radius(k.R(12)).
		Background(k.Card).Border(1, k.Hair2).Shadow(0, 8, 24, 0, k.shadow(ui.RGB(40, 30, 15).Alpha(0.24))).Label("What was said")
	w := menu.LayoutBounds().W
	if w <= 0 {
		w = sayMenuW
	}
	top := h.top - sayMenuGap - sayMenuH
	if head, _, _, _ := c.SafeArea(); top < head+sayMenuEdge {
		top = min(h.foot+sayMenuGap, wh-sayMenuH-sayMenuEdge)
	}
	menu.Left(max(sayMenuEdge, min(h.x-w/2, ww-w-sayMenuEdge))).Top(top)
	act := func(glyph, word string, waits bool, do func()) {
		b := ui.Column(c.Key("say-"+word)).Size(68, sayMenuH).Gap(4).AlignItems(ui.Center).Justify(ui.Center).KeepFocus().Label(word).Children(func() {
			chatGlyph(c, glyph, k.Ink, 17)
			ui.Text(c, word).Font(k.face()).FontSize(12).FontWeight(600).TextColor(k.Ink).NoWrap()
		})
		tapButton(b, k.Ink, k.R(12), waits, do)
	}
	copyWords := func(words string) func() {
		return func() {
			c.WriteClipboardThen(words, func(err error) {
				if s.sayHold != h {
					return
				}
				if err != nil {
					s.sayHold = nil
					s.promptError("Not copied: " + err.Error())
					return
				}
				h.copied = time.Now()
				s.wakeAfter(sayCopiedFor + 20*time.Millisecond)
			})
		}
	}
	menu.Children(func() {
		if !h.copied.IsZero() {
			ui.Row(c.Key("say-copied")).Padding(0, 16).Gap(6).AlignItems(ui.Center).Label("Copied").Children(func() {
				chatGlyph(c, "check", k.Moss, 15)
				ui.Text(c, "Copied").Font(k.face()).FontSize(14).FontWeight(600).TextColor(k.Ink).NoWrap()
			})
			return
		}
		act("reply", "Reply", h.partial, func() { s.sayReply(h.agent, h.said) })
		if len(s.forwardPlaces()) > 0 {
			act("forward", "Forward", h.partial, func() {
				s.forwardPut(forwardItem{key: h.agent + "/" + h.key, from: h.who, text: h.said})
			})
		}
		act("copy", "Copy", h.partial, copyWords(h.said))
		switch {
		case h.rest != nil && h.rest.failed():
			act("copyall", "Read again", false, func() { s.sayRest(h) })
		case h.rest != nil:
			act("copyall", "Reading…", true, nil)
		case jsTrim(h.all) != jsTrim(h.said):
			act("copyall", "Copy all", false, copyWords(h.all))
		}
	})
}

// promptQuote is the sentence the box's next words answer, over the box; × lets it go.
func (s *Store) promptQuote(c *ui.Context, k Ink, to string, w, lead float32) {
	quote := s.quotes[to]
	if to == "" || quote == "" {
		steadyGap(c)
		return
	}
	ui.Row(c.Key("prompt-quote")).Width(w+lead).Margin(0, 0, 0, -lead).Padding(4, 2, 4, 12).Gap(8).AlignItems(ui.Center).Radius(k.R(12)).Background(k.Card).
		InsetShadow(0, 0, 0, 1, k.Hair2).KeepFocus().Label("Replying to: " + quote).Children(func() {
		chatGlyph(c, "reply", k.SealText, 14)
		ui.Text(c, quote).Font(k.face()).FontSize(13).LineHeight(1.35).TextColor(k.InkSoft).Wrap().MaxLines(2).Grow(1).Shrink(1).MinWidth(0)
		x := ui.Box(c.Key("prompt-quote-off")).Size(36, 36).Shrink(0).AlignItems(ui.Center).Justify(ui.Center).KeepFocus().Label("Reply without the quote").Children(func() {
			ui.Text(c, "×").Font(Mono).FontSize(16).TextColor(k.Muted)
		})
		tapButton(x, k.Ink, k.R(10), false, func() { delete(s.quotes, to) })
	})
}
