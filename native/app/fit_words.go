package app

import (
	"math"
	"strings"

	"github.com/egoist/mygo/ui"
)

// WORDS THAT FIT THEIR PLACE (owner 12-27: 「走读页面中各类显示不全并修复」). A name or a sentence that
// is wider than its room is set smaller, said shorter or given another line before it is cut.

// wordsWidth is how wide text is on one line in font at size and weight.
func wordsWidth(c *ui.Context, text string, font string, size float32, weight int) float32 {
	w, _ := c.MeasureText(0, ui.Span{Text: text, Font: font, Size: size, Weight: weight})
	return w
}

// sizeToFit is the size text is set at to stand whole on one line of width: size, or smaller down
// to least, under which it is cut.
func sizeToFit(c *ui.Context, text string, font string, size, least float32, weight int, width float32) float32 {
	w := wordsWidth(c, text, font, size, weight)
	if w <= width || w <= 0 || width <= 0 {
		return size
	}
	return max(least, float32(math.Floor(float64(size*width/w*2))/2))
}

// firstThatFits is the first of options that stands on one line of width, else the last of them
// cut with an ellipsis. A width not known yet (0) takes the first.
func firstThatFits(options []string, width float32, measure func(string) float32) string {
	if width <= 0 || len(options) == 0 {
		return firstOr(options)
	}
	for _, o := range options {
		if measure(o) <= width {
			return o
		}
	}
	r := []rune(options[len(options)-1])
	for n := len(r) - 1; n > 0; n-- {
		if cut := string(r[:n]) + "…"; measure(cut) <= width {
			return cut
		}
	}
	return "…"
}

func firstOr(options []string) string {
	if len(options) == 0 {
		return ""
	}
	return options[0]
}

// placeholderShorter is what an empty box says where its words do not fit, longest first. The words
// wrapped, and the box, one line high, showed the tops of the second line's letters.
func placeholderShorter(ph string) []string {
	options := []string{ph}
	for _, short := range []struct{ has, says string }{
		{" is asleep · wakes on send", "Asleep · wakes on send"},
		{"Reply to ", "Reply…"},
		{"Answer ", "Answer…"},
		{"Command for ", "Command…"},
		{"Share an idea", "Share an idea…"},
		{"Say something", "Say something…"},
		{"Task for a new agent, ", "Task for a new agent…"},
		{"Task for ", "New task…"},
		{"Describe a task for ", "Describe a task…"},
		{"New agent ", "New agent…"},
		{"Message the room…", "Message the room…"},
	} {
		if strings.Contains(ph, short.has) && len(short.says) < len(ph) {
			options = append(options, short.says)
		}
	}
	return options
}

// fitPlaceholder is ph as it stands on the box's one line, by the width the words had last frame.
func (s *Store) fitPlaceholder(c *ui.Context, k Ink, ph string, size float32) string {
	font := Mono
	if k.sorbet != nil {
		font = k.Face
	}
	b := s.pr.inRef.Bounds(c)
	if b.W <= 0 {
		if ph != "" {
			c.Invalidate() // not laid out yet: the next frame knows its room
		}
		return ph
	}
	return firstThatFits(placeholderShorter(ph), b.W-12, func(t string) float32 { return wordsWidth(c, t, font, size, 0) })
}

// The head's search: its width, and on a wide window the width its whole hint stands in.
const (
	headSearchW        = 210
	headSearchWide     = 300
	headSearchWideFrom = 1100
)

// searchHints is what the head's search says, by the room it has.
var searchHints = []string{"Search agents, browsers, notes", "Search agents, notes", "Search"}

// headNameLeast is the smallest a card's head sets its agent's name before cutting it.
const headNameLeast = 13.5

// metaShorter is "Claude Code · cookrew/DeepSeek-V4.1-Flash-HS · High" in fewer words, longest
// first: the provider's name goes, then the harness (its face says it), then the effort. The model
// is what the line is for: it read "Claude Code · cook…".
func metaShorter(meta string) []string {
	parts := strings.Split(meta, " · ")
	if len(parts) != 3 {
		return []string{meta, parts[0]} // no model said yet: the harness, whole
	}
	model := parts[1][strings.LastIndex(parts[1], "/")+1:]
	return []string{meta, parts[0] + " · " + model + " · " + parts[2], model + " · " + parts[2], model}
}

// metaThatFits is the first of metaShorter that stands on one line of width.
func metaThatFits(c *ui.Context, k Ink, meta string, width float32) string {
	return firstThatFits(metaShorter(meta), width, func(t string) float32 {
		return wordsWidth(c, t, k.Face, sorbetAgentMeta, 600)
	})
}
