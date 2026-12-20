package app

import (
	"math"
	"regexp"
	"strings"
	"unicode/utf16"
)

// A new agent's name from its task (shared/agent-name.ts · nameFromPrompt),
// and where its card goes on the canvas (zoom/make-card.ts · nextSpot).

const nameMax = 20

var (
	nameStop = setOf("a an the to and or of for in on at by with from into about please pls can could would will you your i me my we us our it its this that these those is are was be do does why what how when where which who some all any just now then so up out let lets help")
	nameVerb = setOf("fix add make write build update check look find run create implement refactor investigate debug review test deploy design research explain improve clean remove delete change move rename set get show read draft plan")
	leadAt   = regexp.MustCompile(`^\s*@\S+\s*`)
	firstL   = regexp.MustCompile(`\p{L}`)
	hanRe    = regexp.MustCompile(`\p{Han}`)
	hanRun   = regexp.MustCompile(`\p{Han}+`)
	wordRe   = regexp.MustCompile(`[\p{L}\p{N}]+`)
)

func setOf(words string) map[string]bool {
	m := map[string]bool{}
	for _, w := range strings.Fields(words) {
		m[w] = true
	}
	return m
}

func u16len(s string) int { return len(utf16.Encode([]rune(s))) }

func titleWord(w string) string {
	r := []rune(w)
	if len(r) == 0 {
		return ""
	}
	return strings.ToUpper(string(r[0])) + strings.ToLower(string(r[1:]))
}

// NameFromPrompt is agent-name.ts · nameFromPrompt.
func NameFromPrompt(prompt string) string {
	text := strings.TrimSpace(leadAt.ReplaceAllString(prompt, ""))
	first := firstL.FindString(text)
	if first == "" {
		return "Agent"
	}
	if hanRe.MatchString(first) {
		if name := hanName(text); name != "" {
			return name
		}
		// No Chinese subject left: its other words may name one ("只回复 PONG-B4" → Pong B4).
		if name := wordName(hanRun.ReplaceAllString(text, " ")); name != "" {
			return name
		}
		return hanFallback
	}
	if name := wordName(text); name != "" {
		return name
	}
	return "Agent"
}

// wordName is agent-name.ts · wordName: the subject's first two words, its leading verb and filler dropped.
func wordName(text string) string {
	var name string
	var words []string
	for _, w := range wordRe.FindAllString(text, -1) {
		if w = strings.ToLower(w); !nameStop[w] {
			words = append(words, w)
		}
	}
	subject := words
	if len(words) > 1 && nameVerb[words[0]] {
		subject = words[1:]
	}
	for _, w := range subject[:min(2, len(subject))] {
		next := titleWord(w)
		if name != "" {
			next = name + " " + next
		}
		if u16len(next) > nameMax {
			break
		}
		name = next
	}
	if name == "" && len(subject) > 0 {
		t := utf16.Encode([]rune(titleWord(subject[0])))
		name = string(utf16.Decode(t[:min(len(t), nameMax)]))
	}
	return name
}

// nextSpot is make-card.ts · nextSpot: right of everything, on the 40 grid.
func nextSpot(cards []Card) (float64, float64) {
	if len(cards) == 0 {
		return 0, 0
	}
	right, top := math.Inf(-1), math.Inf(1)
	for _, n := range cards {
		right = math.Max(right, float64(n.Position.X+n.Size.Width))
		top = math.Min(top, float64(n.Position.Y))
	}
	return math.Ceil((right+40)/40) * 40, math.Max(0, math.Ceil(top/40)*40)
}
