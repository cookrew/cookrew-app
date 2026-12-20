package app

import (
	"regexp"
)

// THE turn block and its pager (nodes/TurnView.tsx, TurnPager.tsx;
// styles.css · .vi-*): what an agent was asked, the tools it is using
// (newest last), where it is now, and what is typed unsent; under a card,
// ◀ CHECKPOINT i ▶, LIVE and FORK. History is fetched on the first page back
// and dropped on LIVE, so the next ◀ reads it again.

var toolGlyphs = []struct {
	re   *regexp.Regexp
	icon string
}{
	{regexp.MustCompile(`(?i)^Bash`), "bash"},
	{regexp.MustCompile(`(?i)^(Read|Write|Edit|Update|Create|NotebookEdit)`), "note"},
	{regexp.MustCompile(`(?i)^(Grep|Glob|Search|Find)`), "search"},
	{regexp.MustCompile(`(?i)^Web`), "browser"},
	{regexp.MustCompile(`(?i)^(Task|Agent)`), "agent"},
}

func toolGlyph(call string) string {
	for _, g := range toolGlyphs {
		if g.re.MatchString(call) {
			return g.icon
		}
	}
	return "dot"
}
