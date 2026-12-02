package app

import (
	"encoding/json"
	"math/rand/v2"
	"testing"
	"time"
)

// The card controls' pure parts against the renderer's own: names and the
// rename reducer, the role creatures, the secret slots and the vault's new
// row, the menu's affordances and the seal's clock (parity/oracle/cards.mjs).
func TestCardLogicMatchesRenderer(t *testing.T) {
	r := rand.New(rand.NewPCG(7, 11))
	pick := func(xs ...any) any { return xs[r.IntN(len(xs))] }
	names := []any{"", "  ", "Reviewer", " Planner ", "release\tnotes", "a\x00b\x1fc", "Zoë", "名字很长的代理人", "x\u00a0y\u3000z", "\u2028line\u2029", "DeepSeek key",
		"An agent name that is considerably longer than forty characters", "🔒 vault", "---Hi--", "Reviewer (2)", "UPPER lower", "\ufeffbom"}
	bodies := []any{"", "words", "🔒 api-key", "intro\n🔒 api-key\n🔒 db-pass  \n🔒 api-key\nend", "🔒 Bad-Name\n🔒 ok-1", "\n\n🔒 a\n\n", "🔒 x\ttext", "words\n\n🔒 k1\n"}
	var cases []map[string]any
	for i := 0; i < 1500; i++ {
		var actions []any
		for j := r.IntN(7); j > 0; j-- {
			actions = append(actions, pick(
				map[string]any{"type": "start", "name": pick(names...)},
				map[string]any{"type": "type", "draft": pick(names...)},
				map[string]any{"type": "cancel"}, map[string]any{"type": "reset"}, map[string]any{"type": "saving"},
				map[string]any{"type": "saved", "name": pick(names...)},
				map[string]any{"type": "refused", "error": "no", "keepOpen": r.IntN(2) == 0},
				map[string]any{"type": "settled"}))
		}
		if actions == nil {
			actions = []any{}
		}
		node := map[string]any{"kind": pick("terminal", "terminal", "note", "browser"), "id": "n", "name": "N", "command": pick("", " ", "claude"), "cwd": "/x"}
		if r.IntN(3) == 0 {
			node["servedSession"] = map[string]any{"door": "d"}
		}
		at := float64(time.Date(2026, 12, 1, 9, 0, 0, 0, time.Local).UnixMilli()) + float64(r.IntN(4))*86400000*float64(pick(-1, 1).(int))
		cases = append(cases, map[string]any{
			"draft": pick(names...), "current": pick("Reviewer", "Planner", "", "Zoë"), "actions": actions,
			"raw": pick(names...), "value": pick("", "s3cr3t"), "sealed": []any{pick("api-key", "deepseek-key", "x")}, "held": []any{pick("api-key", "reviewer", "y")},
			"body": pick(bodies...), "slot": pick("api-key", "new-one"),
			"node": pick(node, nil), "caps": map[string]any{"listTurns": r.IntN(4) > 0, "roleFromCheckpoint": r.IntN(2) == 0},
			"at": at + float64(r.IntN(3600000)), "now": float64(time.Date(2026, 12, 1, 12, 0, 0, 0, time.Local).UnixMilli()),
		})
	}
	lines := oracleRun(t, "cards.mjs", cases)
	bad := 0
	for i, c := range cases {
		raw, _ := json.Marshal(c)
		var in struct {
			Draft, Current, Raw, Value, Body, Slot string
			Actions                                []nameAction
			Sealed, Held                           []string
			Node                                   *Card
			Caps                                   struct{ ListTurns, RoleFromCheckpoint bool }
			At, Now                                float64
		}
		if err := json.Unmarshal(raw, &in); err != nil {
			t.Fatal(err)
		}
		plan := planCommit(in.Draft, in.Current)
		var states []any
		st := nameEditState{}
		for _, a := range in.Actions {
			st = nameEditReducer(st, a)
			states = append(states, []any{st.Editing, st.Draft, st.Saving, ns(st.Error), ns(st.Shown)})
		}
		var grid [][]bool
		g := roleGrid(in.Draft)
		for _, row := range g {
			grid = append(grid, row[:])
		}
		add := vaultAdd(in.Raw, in.Value, in.Sealed, in.Held)
		can := cardAffordances(in.Node, in.Caps.ListTurns, in.Caps.RoleFromCheckpoint)
		if in.Node == nil {
			can.rename = false
		}
		got := map[string]any{
			"clean":     cleanAgentName(in.Draft),
			"plan":      []any{plan.kind, plan.text},
			"states":    orEmpty(states),
			"grid":      grid,
			"slug":      secretNameFrom(in.Raw),
			"slots":     secretSlotsOf(in.Body),
			"words":     withoutSlotLines(in.Body),
			"withWords": withWords(in.Body, in.Draft),
			"withSlot":  withSlotLine(in.Body, in.Slot),
			"add":       []any{add.Name, add.OK, add.Hint},
			"can":       []any{can.rename, can.role, can.fork, can.workdir, can.lane},
			"when":      sealedWhen(in.At, time.UnixMilli(int64(in.Now))),
		}
		if ok, g := sameTuningJSON(got, lines[i]); !ok {
			if bad++; bad <= 5 {
				t.Errorf("case %d %s\n go   %s\n node %s", i, raw, g, lines[i])
			}
		}
	}
	if bad > 0 {
		t.Fatalf("%d of %d differ", bad, len(cases))
	}
}
