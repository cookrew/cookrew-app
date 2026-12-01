package app

import (
	"math/rand/v2"
	"strings"
	"testing"

	"github.com/cookrew/cookrew-app/native/core/source"
)

// The send plan, the placeholder, the tools, the toast, the tip and the new agent's tune against the TS.
func TestPromptWordsMatchRenderer(t *testing.T) {
	r := &promptRand{rand.New(rand.NewPCG(3, 5))}
	statuses := []string{"idle", "working", "waiting", "offline"}
	offers := []any{nil,
		map[string]any{"harness": "claude", "model": modelAliases, "effort": effortLevels},
		map[string]any{"harness": "codex", "model": []string{"gpt-5.5", "gpt-5.5-codex", "o4:mini"}, "effort": []string{"low", "medium", "high"}, "effortFor": map[string]any{"gpt-5.5-codex": []string{"high"}}},
		map[string]any{"harness": "pi", "model": []string{"anthropic/opus", "sonnet"}, "effort": []string{"off", "low", "high"}},
		map[string]any{"harness": "devin", "model": []string{"swe-1"}, "effort": []string{}},
	}
	gates := []any{nil,
		map[string]any{"ids": []string{"direct", "group/auto", "claude/opus-5", "openai/gpt-5.5", "mini"}, "models": []any{
			map[string]any{"id": "claude/opus-5", "levels": []string{"low", "high", "max"}}, map[string]any{"id": "openai/gpt-5.5", "levels": []string{}}}, "defaultModel": "claude/opus-5"},
		map[string]any{"ids": []string{"direct"}, "models": []any{}, "defaultModel": ""},
	}
	models := []string{"", "opus", "fable", "direct:opus", "direct:nope", "claude/opus-5", "openai/gpt-5.5", "group/auto", "gpt-5.5-codex", "anthropic/opus", "bad model", "sonnet"}
	efforts := []string{"", "low", "high", "max", "xhigh", "off", "nope"}
	var cases []promptCase
	for i := 0; i < 2500; i++ {
		switch i % 6 {
		case 0:
			var mention any
			if r.IntN(2) == 0 {
				mention = map[string]any{"id": []string{"a1", "a2"}[r.IntN(2)], "text": []string{"", "hi", " 你好 "}[r.IntN(3)]}
			}
			text := []string{"", "  ", "do it", "@a1 hi", "继续 🚀", "\u3000"}[r.IntN(6)]
			cases = append(cases, promptCase{"sendPlan", []any{text, []string{"", "a1", "a2"}[r.IntN(3)], []string{"", "a1"}[r.IntN(2)], mention}})
		case 1:
			var agent any
			if r.IntN(3) > 0 {
				a := map[string]any{"name": r.word(), "status": statuses[r.IntN(4)]}
				if r.IntN(4) == 0 {
					a["failure"] = map[string]any{"blocked": r.IntN(2) == 0, "why": "claude is not installed"}
				}
				agent = a
			}
			cases = append(cases, promptCase{"placeholder", []any{agent, []string{"devices", "workspaces", "crew", "artifacts", "item"}[r.IntN(5)], r.word(), r.word(), r.IntN(2) == 0, r.IntN(2) == 0}})
		case 2:
			cases = append(cases, promptCase{"toolsOpen", []any{[]any{nil, true, false}[r.IntN(3)], r.IntN(2) == 0, r.IntN(2) == 0}})
			cases = append(cases, promptCase{"sentLine", []any{strings.Join(r.words(4), []string{" ", "\n", "\t\u00a0", "\u2028"}[r.IntN(4)])}})
		case 3:
			face := map[string]any{"left": float64(r.IntN(1200)), "top": float64(r.IntN(800)), "width": 34.0, "height": 34.0}
			cases = append(cases, promptCase{"tipPlace", []any{face, map[string]any{"width": float64(40 + r.IntN(300)), "height": float64(20 + r.IntN(40))}, map[string]any{"width": 1180.0, "height": 760.0}}})
		default:
			tune := map[string]any{"model": models[r.IntN(len(models))], "effort": efforts[r.IntN(len(efforts))]}
			cmd := []string{"claude", "  claude --x", "claudex", "codex", ""}[r.IntN(5)]
			cases = append(cases, promptCase{"tune", []any{tune, offers[r.IntN(len(offers))], gates[r.IntN(len(gates))], []string{"model", "effort"}[r.IntN(2)], []string{"", "opus", "high"}[r.IntN(3)], cmd}})
		}
	}
	runPromptOracle(t, cases, func(c promptCase) any {
		switch c.Fn {
		case "sendPlan":
			var text, to, full string
			var m *struct{ ID, Text string }
			argsAs(t, c, &text, &to, &full, &m)
			var mention *promptMention
			if m != nil {
				mention = &promptMention{m.ID, m.Text}
			}
			p := planSend(text, to, full, mention)
			switch p.Kind {
			case "none":
				return map[string]any{"kind": "none"}
			case "new":
				return map[string]any{"kind": "new", "words": p.Words}
			}
			return map[string]any{"kind": p.Kind, "id": p.ID, "words": p.Words}
		case "placeholder":
			var agent *placeholderAgent
			var stop, ws, item string
			var asks, answers bool
			argsAs(t, c, &agent, &stop, &ws, &item, &asks, &answers)
			return promptPlaceholder(agent, stop, ws, item, asks, answers)
		case "toolsOpen":
			var pick *bool
			var saved, waiting bool
			argsAs(t, c, &pick, &saved, &waiting)
			return toolsOpen(pick, saved, waiting)
		case "sentLine":
			var w string
			argsAs(t, c, &w)
			return sentLine(w)
		case "tipPlace":
			var f struct{ Left, Top, Width, Height float64 }
			var tip, view struct{ Width, Height float64 }
			argsAs(t, c, &f, &tip, &view)
			l, tp, side := tipPlace(f.Left, f.Top, f.Width, f.Height, tip.Width, tip.Height, view.Width, view.Height)
			return map[string]any{"left": l, "top": tp, "side": side}
		case "tune":
			var tune LaunchTune
			var offer *source.LaunchOffer
			var gate *struct {
				IDs          []string     `json:"ids"`
				Models       []RouteModel `json:"models"`
				DefaultModel string       `json:"defaultModel"`
			}
			var knob, value, cmd string
			argsAs(t, c, &tune, &offer, &gate, &knob, &value, &cmd)
			var g *gatewayCatalog
			if gate != nil {
				g = &gatewayCatalog{gate.IDs, gate.Models, gate.DefaultModel}
			}
			merged := mergesGateway(offer, g)
			picked := offeredPick(tune, offer, g)
			out := map[string]any{"knob": withLaunchKnob(tune, knob, value), "label": launchTuneLabel(tune), "picked": picked,
				"clean": cleanLaunchTune(offer, tune), "merged": merged, "newLabel": "", "levels": []string{}, "rows": [][]string{},
				"offer": launchOfferOf(source.Preset{Command: cmd}) != nil}
			if merged {
				out["newLabel"] = newAgentLabel(picked, g)
				rows := [][]string{}
				for _, row := range newAgentRows(offer, g) {
					rows = append(rows, []string{row.Value, row.Label, row.Section})
				}
				out["rows"] = rows
			}
			if offer != nil {
				out["levels"] = orEmpty(newTuneLevels(offer, g, tune.Model))
			}
			return out
		}
		return nil
	})
}
