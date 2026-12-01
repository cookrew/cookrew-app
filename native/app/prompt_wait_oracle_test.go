package app

import (
	"encoding/json"
	"math/rand/v2"
	"testing"
	"time"
)

// The menu over the box (WaitChoices.tsx, wait-answer.ts, wait-choice.ts) against the TS.
func TestWaitChoicesMatchRenderer(t *testing.T) {
	r := &promptRand{rand.New(rand.NewPCG(4, 2))}
	labels := []string{"Yes", "No", "Yes, and don't ask again for: cookrew note *", "Yes, and don’t ask again", "No, and tell Claude what to do differently",
		"Type something.", "type something", "Submit", "Chat about this", "继续", "İptal", "🚀 Ship it", "Option with · a hint"}
	roles := []string{"", "", "", "toggle", "type", "submit", "chat"}
	subs := []any{nil, "Bash · rm -rf x", "$ touch c.txt", "Edit · a.ts · +1 −1", "编辑 · 文件", ""}
	choiceOf := func() map[string]any {
		yn := r.IntN(5) == 0
		n := 1 + r.IntN(5)
		opts := []any{}
		numbered := 0
		for i := 0; i < n; i++ {
			o := map[string]any{"label": labels[r.IntN(len(labels))], "detail": []any{nil, "a detail", "细节"}[r.IntN(3)]}
			if yn {
				o["key"] = []string{"y", "n"}[i%2]
			} else {
				role := roles[r.IntN(len(roles))]
				if role != "" {
					o["role"] = role
				}
				if role == "submit" && r.IntN(2) == 0 {
					o["key"] = ""
				} else {
					numbered++
					o["key"] = []string{"1", "2", "3", "4", "5", "6", "7", "8", "9", "10", "11"}[min(numbered-1, 10)]
				}
				if role == "toggle" {
					o["checked"] = r.IntN(2) == 0
				}
			}
			opts = append(opts, o)
		}
		c := map[string]any{"kind": map[bool]string{true: "yn", false: "menu"}[yn], "question": []string{"Do you want to proceed?", "要继续吗？", "İzin?"}[r.IntN(3)],
			"sub": subs[r.IntN(len(subs))], "options": opts, "cursor": nil, "escIndex": nil}
		if r.IntN(4) > 0 {
			c["cursor"] = r.IntN(n)
		}
		if r.IntN(3) == 0 {
			c["escIndex"] = r.IntN(n)
		}
		if r.IntN(3) == 0 {
			about := map[string]any{"title": []any{nil, "Run a command", "改文件"}[r.IntN(3)], "notes": []string{}, "body": r.words(3), "partial": false}
			if r.IntN(4) == 0 {
				about["sum"] = "x.y"
			}
			c["about"] = about
		}
		return c
	}
	now := 1_000_000.0
	var cases []promptCase
	for i := 0; i < 2000; i++ {
		c := choiceOf()
		if i%2 == 0 {
			cases = append(cases, promptCase{"choice", []any{c}})
			continue
		}
		var live, answer any
		if r.IntN(4) > 0 {
			live = c
		}
		if r.IntN(3) > 0 {
			sig := "other"
			if r.IntN(2) == 0 {
				var wc WaitChoice
				b, _ := json.Marshal(c)
				json.Unmarshal(b, &wc)
				sig = choiceSig(&wc)
			}
			answer = map[string]any{"sig": sig, "index": r.IntN(4) - 1, "choice": choiceOf(), "at": now - float64([]int{0, 300, 599, 600, 3000, 4999, 5000, 9000}[r.IntN(8)])}
		}
		cases = append(cases, promptCase{"answerView", []any{live, answer, now}})
	}
	runPromptOracle(t, cases, func(pc promptCase) any {
		switch pc.Fn {
		case "choice":
			var c WaitChoice
			argsAs(t, pc, &c)
			out := map[string]any{}
			keys, stays, labelsOut := []any{}, []bool{}, []string{}
			for i, o := range c.Options {
				if k, ok := choiceKeys(&c, i); ok {
					keys = append(keys, k)
				} else {
					keys = append(keys, nil)
				}
				stays = append(stays, staysOpen(&o))
				labelsOut = append(labelsOut, rowLabel(&c, i))
			}
			kc := []int{}
			for _, k := range []string{"1", "2", "9", "y", "n", "Y", "x", ""} {
				if i, ok := keyChoice(&c, k); ok {
					kc = append(kc, i)
				} else {
					kc = append(kc, -1)
				}
			}
			acts := []any{}
			for _, k := range []string{"Escape", "1", "2", "3", "y", "n", "q"} {
				if i, keys, ok := keyAction(&waitView{&c, noneSent}, k); ok {
					acts = append(acts, map[string]any{"index": i, "keys": keys})
				} else {
					acts = append(acts, nil)
				}
			}
			out["keys"], out["keyChoice"], out["stays"], out["words"] = keys, kc, stays, hasWordsRow(&c)
			out["id"], out["sig"], out["brief"], out["labels"] = choiceID(&c), choiceSig(&c), briefID(c.About), labelsOut
			out["keysWord"], out["sub"], out["actions"] = keysWord(&c), subWords(&c), acts
			return out
		case "answerView":
			var live *WaitChoice
			var ans *struct {
				Sig    string     `json:"sig"`
				Index  int        `json:"index"`
				Choice WaitChoice `json:"choice"`
				At     float64    `json:"at"`
			}
			var nowMs float64
			argsAs(t, pc, &live, &ans, &nowMs)
			base := time.UnixMilli(0)
			var a *waitAnswer
			if ans != nil {
				a = &waitAnswer{ans.Sig, ans.Index, &ans.Choice, base.Add(time.Duration(ans.At) * time.Millisecond)}
			}
			v := answerView(live, a, base.Add(time.Duration(nowMs)*time.Millisecond))
			if v == nil {
				return nil
			}
			how, what := footWords(v)
			return []any{v.choice.Question, v.sent, []string{how, what}}
		}
		return nil
	})
}
