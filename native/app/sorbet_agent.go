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
// It reads "harness · model · effort"; the model only once the harness has said it
// (owner 12-19 L357: the line beside a teammate shows its model too).
func (s *Store) agentMeta(k Ink, id, harness string) string {
	if k.sorbet == nil {
		return ""
	}
	var t *AgentTuning
	if id != "" {
		t = s.tagOf(id)
	}
	return agentMetaWords(harness, t)
}

// agentTuneWords is agentMeta's words in every look, for the lines that change the tune.
func (s *Store) agentTuneWords(id, harness string) string {
	return agentMetaWords(harness, s.tagOf(id))
}

// agentMetaWords is agentMeta's line for a harness and what it last said of its tune.
func agentMetaWords(harness string, t *AgentTuning) string {
	h := strings.TrimSpace(harness)
	if name := sorbetHarnessNames[strings.ToLower(h)]; name != "" {
		h = name
	}
	if h == "" {
		h = "—"
	}
	parts := []string{h}
	model, effort := tuningWords(t)
	if model != nil && cleanModelName(model) != nil {
		parts = append(parts, strings.TrimPrefix(*model, "group/"))
	}
	e := "—"
	if effort != nil {
		if value := strings.TrimSpace(*effort); value != "" {
			e = value
			if name := sorbetEffortNames[strings.ToLower(value)]; name != "" {
				e = name
			}
		}
	}
	return strings.Join(append(parts, e), " · ")
}

// agentTuneLine is agentMeta's line for an agent whose model and effort can be changed: a press
// aims the box at it and opens its tune (card_tune.go) over the box, as the tray's chip does.
func (s *Store) agentTuneLine(c *ui.Context, k Ink, id, meta string, pick func()) ui.Element {
	return s.agentTuneLineAs(c, k, id, meta, meta, pick)
}

// agentTuneLineAs is agentTuneLine showing shown, meta in fewer words; it is still named and told whole.
func (s *Store) agentTuneLineAs(c *ui.Context, k Ink, id, meta, shown string, pick func()) ui.Element {
	// Known to have no tune here (cards.go · cardTuning.none): the words alone, no ▾ and no press.
	if t := s.cards.tuning[id]; t != nil && t.none {
		return agentMetaLine(c, k, shown).Key("agent-tune-" + id)
	}
	// One line of small words: it takes its press a little over and under them (hit_slop.go).
	// The words only draw (slopFace): a finger on them is on the line, not on the band round it
	// that drags the deck.
	m := hitSlop(c, fingerFloor, agentTuneLineH, 0, 6)
	return tapFeelIn(m.grow(ui.Row(c.Key("agent-tune-"+id)).Gap(3).AlignItems(ui.Center).Shrink(1).MinWidth(0).
		Label("Model and effort: "+meta).Tooltip(meta+"\nChange the model and effort").OnClick(func() {
		pick()
		s.cards.tune = tuneMenu{id: id}
	})), k.Ink, k.R(6), m).Children(func() {
		slopFace(agentMetaLine(c, k, shown))
		slopFace(ui.Text(c, "▾").Font(Mono).FontSize(8).TextColor(k.Muted).Shrink(0))
	})
}

// agentTuneLineH is the height of agentMetaLine's words.
const agentTuneLineH = 16

func agentMetaLine(c *ui.Context, k Ink, meta string) ui.Element {
	if k.sorbet == nil {
		return ui.Text(c, meta).Font(Mono).FontSize(10).LineHeight(1.3).TextColor(k.Muted).SingleLine().Shrink(1).MinWidth(0).Label(meta)
	}
	return ui.Text(c, meta).Font(k.Face).FontSize(sorbetAgentMeta).LineHeight(1.2).FontWeight(600).TextColor(k.Muted).SingleLine().Shrink(1).MinWidth(0).Label(meta)
}

func sorbetAgentName(c *ui.Context, k Ink, name, meta string) {
	ui.Column(c).Grow(1).Shrink(1).MinWidth(0).Children(func() {
		ui.Text(c, name).Font(sorbetHeavy).FontSize(15).LineHeight(1.2).TextColor(k.Ink).SingleLine()
		agentMetaLine(c, k, meta)
	})
}
