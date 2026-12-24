package app

import (
	_ "embed"
	"encoding/json"
	"fmt"
	"strings"
	"sync"
)

// THE GATE WALK (shared/gate-walk.ts) and its words (gate-sheet-copy.ts,
// shared/marketplace-copy.ts). The sheet draws gateWalk(scene) and nothing
// else; every sentence is read from mkt-copy.json, cut once from the TypeScript
// tables. Nothing writes it again: change a sentence in it, and in
// shared/marketplace-copy.ts where the daemon says it too.

//go:embed mkt-copy.json
var mktCopyData []byte

var (
	mktOnce  sync.Once
	mktTable map[string]string
)

// mkt is one cell of the marketplace tables (MKT_AUTH, MKT_PAY, MKT_GATE,
// MKT_DENIED, MKT_DENIED_REASONS, ORDER_STATE_WORDS, SANDBOX_ORDER_WORDS).
func mkt(key string) string {
	mktOnce.Do(func() {
		var tables map[string]map[string]string
		json.Unmarshal(mktCopyData, &tables)
		mktTable = map[string]string{}
		for name, table := range tables {
			for k, s := range table {
				mktTable[name+"."+k] = s
				if _, dup := mktTable[k]; !dup {
					mktTable[k] = s
				}
			}
		}
	})
	s, ok := mktTable[key]
	if !ok {
		panic("mkt: no cell " + key)
	}
	return s
}

func mktHas(key string) bool {
	mkt("mkt.gate.agents")
	_, ok := mktTable[key]
	return ok
}

const (
	creditDenial = "balance_empty"
	seatDenial   = "no_seat"
)

type walkStep struct {
	ID    string  `json:"id"`
	State string  `json:"state"`
	Band  *string `json:"band"`
}

type walkTerms struct {
	Price  string  `json:"price"`
	Asset  string  `json:"asset"`
	Chain  string  `json:"chain"`
	Author string  `json:"author"`
	Expiry float64 `json:"expiry"`
}

type walkPricing struct {
	Model string    `json:"model"`
	Terms walkTerms `json:"terms"`
}

type gatePhase struct {
	Kind      string `json:"kind"`
	Reason    string `json:"reason,omitempty"`
	Retryable bool   `json:"retryable,omitempty"`
	Status    int    `json:"status,omitempty"`
}

type gateScene struct {
	Door    string       `json:"door"`
	Phase   gatePhase    `json:"phase"`
	Pricing *walkPricing `json:"pricing"`
	Buying  bool         `json:"buying"`
}

// gateWalkModel is shared/gate-walk.ts · GateWalk (pin is carried as null).
type gateWalkModel struct {
	Kind      string     `json:"kind"`
	Door      string     `json:"door,omitempty"`
	Steps     []walkStep `json:"steps,omitempty"`
	Reason    string     `json:"reason,omitempty"`
	Retryable bool       `json:"retryable,omitempty"`
	Band      string     `json:"band,omitempty"`
	Status    int        `json:"status,omitempty"`
}

func stepOrder(door string) []string {
	if door == "install" {
		return []string{"identify", "seat", "pay", "open"}
	}
	return []string{"identify", "pay", "open"}
}

func bandFor(id, state string) *string {
	if state != "now" && state != "done" {
		return nil
	}
	b := map[string]string{"identify": "401", "seat": "403-seat", "pay": "402", "open": "open"}[id]
	return &b
}

func walkSteps(door, live string, pricing *walkPricing, buying bool) []walkStep {
	order := stepOrder(door)
	liveIndex := -1
	for i, id := range order {
		if id == live {
			liveIndex = i
		}
	}
	steps := make([]walkStep, 0, len(order))
	for index, id := range order {
		if id == "seat" && buying && live == "pay" {
			steps = append(steps, walkStep{id, "todo", nil})
			continue
		}
		if (id == "pay" || id == "seat") && pricing == nil && index != liveIndex {
			steps = append(steps, walkStep{id, "skip", nil})
			continue
		}
		state := "todo"
		if index < liveIndex {
			state = "done"
		} else if index == liveIndex {
			state = "now"
		}
		steps = append(steps, walkStep{id, state, bandFor(id, state)})
	}
	return steps
}

// gateWalk is shared/gate-walk.ts · gateWalk.
func gateWalk(scene gateScene) gateWalkModel {
	door, phase, pricing := scene.Door, scene.Phase, scene.Pricing
	switch phase.Kind {
	case "identify", "open":
		return gateWalkModel{Kind: "walk", Door: door, Steps: walkSteps(door, phase.Kind, pricing, false)}
	case "pay":
		return gateWalkModel{Kind: "walk", Door: door, Steps: walkSteps(door, "pay", pricing, scene.Buying)}
	case "denied":
		if phase.Reason == seatDenial && door == "install" {
			return gateWalkModel{Kind: "walk", Door: door, Steps: walkSteps(door, "seat", pricing, false)}
		}
		band := "403"
		if phase.Reason == creditDenial {
			band = "403-credit"
		}
		return gateWalkModel{Kind: "denied", Reason: phase.Reason, Retryable: phase.Retryable, Band: band}
	case "gone":
		return gateWalkModel{Kind: "gone"}
	}
	return gateWalkModel{Kind: "error", Status: phase.Status}
}

// ── the words (gate-sheet-copy.ts) ──

type bandCopy struct {
	Glyph  string `json:"glyph"`
	Said   string `json:"said"`
	Why    string `json:"why"`
	Action string `json:"action,omitempty"`
}

// headlineAndWhy is marketplace-copy.ts · headlineAndWhy: one cell, cut at its first ". ".
func headlineAndWhy(cell string) (title, body string) {
	cut := strings.Index(cell, ". ")
	if cut == -1 {
		return cell, ""
	}
	return cell[:cut+1], cell[cut+2:]
}

func unknownDenialCopy(remedy string) bandCopy {
	key := "mkt.denied.unknown."
	if remedy == "" {
		key += "noremedy."
	}
	return bandCopy{Said: mkt(key + "title"), Why: mkt(key + "body"), Action: mkt(key + "action")}
}

// fillCopyOK is fillCopy that says whether every brace was filled (where the TS throws).
func fillCopyOK(template string, vars map[string]string) (s string, ok bool) {
	defer func() {
		if recover() != nil {
			s, ok = "", false
		}
	}()
	return fillCopy(template, vars), true
}

// denialCopy is marketplace-copy.ts · denialCopy (it throws on a missing fact; so does this).
func denialCopy(reason, remedy string, vars map[string]string) bandCopy {
	key := "mkt.denied." + reason + "."
	if !mktHas("MKT_DENIED_REASONS." + key + "title") {
		return unknownDenialCopy(remedy)
	}
	return bandCopy{Said: fillCopy(mkt(key+"title"), vars), Why: fillCopy(mkt(key+"body"), vars), Action: fillCopy(mkt(key+"action"), vars)}
}

// denialCopyLenient is marketplace-copy.ts · denialCopyLenient.
func denialCopyLenient(reason, remedy string, vars map[string]string) bandCopy {
	key := "mkt.denied." + reason + "."
	if !mktHas("MKT_DENIED_REASONS." + key + "title") {
		return unknownDenialCopy(remedy)
	}
	plain := unknownDenialCopy("")
	part := func(suffix, fallback string) string {
		if s, ok := fillCopyOK(mkt(key+suffix), vars); ok {
			return s
		}
		return fallback
	}
	return bandCopy{Said: part("title", plain.Said), Why: part("body", plain.Why), Action: part("action", plain.Action)}
}

func identifyBand(door string, done bool) bandCopy {
	if door == "direct" {
		if done {
			return bandCopy{Glyph: "✓", Said: mkt("mkt.gate.identify.direct.done"), Why: mkt("mkt.gate.identify.direct.why")}
		}
		t, b := headlineAndWhy(mkt("mkt.auth.direct"))
		return bandCopy{Glyph: "⇄", Said: t, Why: b}
	}
	if done {
		return bandCopy{Glyph: "✓", Said: mkt("mkt.gate.identify.install.done"), Why: mkt("mkt.gate.identify.install.why")}
	}
	return bandCopy{Glyph: "🔑", Said: mkt("mkt.auth.title"), Why: mkt("mkt.auth.body")}
}

func seatBand(done bool, vars map[string]string) bandCopy {
	if done {
		return bandCopy{Glyph: "✓", Said: mkt("mkt.gate.seat.done"), Why: mkt("mkt.gate.seat.why")}
	}
	d := denialCopy(seatDenial, "", vars)
	return bandCopy{Glyph: "◔", Said: d.Said, Why: d.Why, Action: d.Action}
}

func purchaseModelLine(model string) string {
	if model == "per-call" {
		return mkt("mkt.pay.model.percall")
	}
	return mkt("mkt.pay.model.onetime")
}

func payBand(p walkPricing) bandCopy {
	return bandCopy{Glyph: "◈", Said: purchaseModelLine(p.Model), Why: fillCopy(mkt("mkt.pay.destination"), map[string]string{"author": p.Terms.Author})}
}

func openBand(door string) bandCopy {
	if door == "direct" {
		return bandCopy{Glyph: "▶", Said: mkt("mkt.gate.open.direct.title"), Why: mkt("mkt.gate.open.direct.why")}
	}
	return bandCopy{Glyph: "▶", Said: mkt("mkt.gate.open.install.title"), Why: mkt("mkt.gate.open.install.why")}
}

func deniedBand(reason, remedy string, vars map[string]string) bandCopy {
	d := denialCopyLenient(reason, remedy, vars)
	d.Glyph = "✕"
	if reason == creditDenial {
		d.Glyph = "◔"
	}
	return d
}

// stepBand is GateSheet.tsx · stepBand: a step's band from its state, or none.
func stepBand(step walkStep, door string, pricing *walkPricing, vars map[string]string) *bandCopy {
	if step.Band == nil {
		return nil
	}
	var b bandCopy
	switch step.ID {
	case "identify":
		b = identifyBand(door, step.State == "done")
	case "seat":
		b = seatBand(step.State == "done", vars)
	case "pay":
		if pricing == nil {
			return nil
		}
		b = payBand(*pricing)
	case "open":
		b = openBand(door)
	}
	return &b
}

// mktN fills a cell whose one fact is a count.
func mktN(key string, n int) string {
	return fillCopy(mkt(key), map[string]string{"n": fmt.Sprint(n)})
}

// tsw marks words copied from a component's own file (a path under
// src/renderer/src, gone since).
func tsw(file, text string) string { _ = file; return text }
