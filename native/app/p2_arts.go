package app

import (
	"strings"
)

// p2FirstNoteLine is zoom-model.ts · firstNoteLine: the first line worth
// reading, its heading marks gone.
func p2FirstNoteLine(text string) string {
	for _, line := range strings.Split(text, "\n") {
		// /^#+\s*/ then .trim(): the marks off the front, then the space either side.
		if l := jsTrim(strings.TrimLeft(line, "#")); l != "" {
			return l
		}
	}
	return ""
}
