package app

import (
	"fmt"
	"strings"

	"github.com/cookrew/cookrew-app/native/app/sorbetavatar"
	"github.com/egoist/mygo/ui"
)

// Use the same face cache and movement layers as the other skins. Neither
// the cache key nor the drawing contains the user's name, prompt or dials.
func sorbetFaceOf(id, status string, lead bool) *Face {
	p := sorbetavatar.For(id)
	key := fmt.Sprintf("sorbet/%v/%s/%t", p, status, lead)
	faceMu.Lock()
	defer faceMu.Unlock()
	if f := faceCache[key]; f != nil {
		return f
	}
	src := p.SVG(status, lead)
	f := &Face{SVG: ui.MustParseSVG([]byte(src)), Markup: src}
	faceCache[key] = f
	return f
}

var sorbetHarnessNames = map[string]string{
	"claude": "Claude Code", "codex": "Codex", "opencode": "OpenCode", "pi": "Pi",
	"agy": "Antigravity CLI", "devin": "Devin", "dsh": "DeepSeek Harness", "alma": "Alma", "shell": "Shell",
}
var sorbetEffortNames = map[string]string{
	"low": "Low", "medium": "Medium", "high": "High", "xhigh": "XHigh", "max": "Max",
	"minimal": "Minimal", "default": "Default", "auto": "Auto", "none": "None",
}

// tagOf reads the existing fleet snapshot and subsequent tuning events. Never
// look a different machine's terminal up in that cache, even if its ID matches.
func (s *Store) agentMeta(k Ink, id, harness string) string {
	if k.sorbet == nil {
		return ""
	}
	h := strings.TrimSpace(harness)
	if name := sorbetHarnessNames[strings.ToLower(h)]; name != "" {
		h = name
	}
	if h == "" {
		h = "—"
	}
	effort := "—"
	if id != "" {
		if t := s.tagOf(id); t != nil && t.Effort != nil {
			if value := strings.TrimSpace(*t.Effort); value != "" {
				effort = value
				if name := sorbetEffortNames[strings.ToLower(value)]; name != "" {
					effort = name
				}
			}
		}
	}
	return h + " · " + effort
}

func agentMetaLine(c *ui.Context, k Ink, meta string) ui.Element {
	return ui.Text(c, meta).Font(k.Face).FontSize(sorbetAgentMeta).LineHeight(1.2).FontWeight(600).TextColor(k.Muted).SingleLine().Shrink(1).MinWidth(0).Label(meta)
}

func sorbetAgentName(c *ui.Context, k Ink, name, meta string) {
	ui.Column(c).Grow(1).Shrink(1).MinWidth(0).Children(func() {
		ui.Text(c, name).Font(sorbetHeavy).FontSize(15).LineHeight(1.2).TextColor(k.Ink).SingleLine()
		agentMetaLine(c, k, meta)
	})
}
