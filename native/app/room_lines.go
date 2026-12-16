package app

import (
	"slices"
	"strings"
)

// The sandbox room's ask is "name: words" a line (shared/room.ts · roomPromptLine), split back into
// its messages, one bubble each (p7_room_timeline.go · p7RoomBubbles). The TypeScript twin is
// shared/room-log.ts · chatLinesOf.

// chatLine is one message of such a prompt.
type chatLine struct{ name, text string }

// chatLinesMin splits a prompt of "Name: words" lines back into its messages. Names are matched
// longest first; a line that names no one continues the message above it. nil when the first line
// names no one, or it holds fewer than min messages.
func chatLinesMin(text string, names []string, min int) []chatLine {
	sorted := slices.Clone(names)
	slices.SortFunc(sorted, func(a, b string) int { return len(b) - len(a) })
	var out []chatLine
	for _, line := range strings.Split(text, "\n") {
		who := ""
		for _, n := range sorted {
			if n != "" && strings.HasPrefix(line, n+": ") {
				who = n
				break
			}
		}
		switch {
		case who != "":
			out = append(out, chatLine{who, strings.TrimPrefix(line, who+": ")})
		case len(out) == 0:
			return nil
		default:
			out[len(out)-1].text += "\n" + line
		}
	}
	if len(out) < min {
		return nil
	}
	return out
}
