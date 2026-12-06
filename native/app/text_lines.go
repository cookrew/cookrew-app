package app

import (
	"math"
	"strings"

	"github.com/egoist/mygo/ui"
)

// textLines is how many lines text takes across width, set in face at size and
// weight, broken at its spaces as a wrapped text is (a word wider than the width
// takes as many lines as it fills). Measure in the face the text is drawn in
// (k.face()): a box sized for the serif's fewer lines cuts Glass's wider mono, or
// lets the next row cover it (Test Line #1, 0.7.15). "" takes no lines.
func textLines(c *ui.Context, face, text string, size float32, weight int, width float32) float32 {
	words := strings.Fields(text)
	if len(words) == 0 || width <= 0 {
		return 0
	}
	measure := func(s string) float32 {
		w, _ := c.MeasureText(0, ui.Span{Text: s, Font: face, Size: size, Weight: weight})
		return w
	}
	space := measure("M M") - measure("MM")
	lines, used := float32(1), float32(0)
	for _, word := range words {
		w := measure(word)
		if used > 0 && used+space+w > width {
			lines, used = lines+1, 0
		}
		if used > 0 {
			used += space
		}
		if w > width {
			extra := float32(math.Ceil(float64(w/width))) - 1
			lines += extra
			w -= extra * width
		}
		used += w
	}
	return lines
}
