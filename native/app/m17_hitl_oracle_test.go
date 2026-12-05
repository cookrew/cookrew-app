package app

import (
	"math"
	"math/rand/v2"
	"strconv"
	"strings"
	"testing"
)

// The HITL book against shared/hitl-book.ts (parity/oracle/m17.mjs): marks
// checked, rows read, the book folded (Map order and the trim included), and
// the questions a bar asks of it; and the one read of another machine's log
// is the allow-list's route, exactly.

// hitlBookJSON is a book as the oracle takes it: [key, value] pairs in Map order.
func hitlBookJSON(b hitlBook) map[string]any {
	pairs := func(o hitlOrdered[float64]) []any {
		out := []any{}
		for _, k := range o.keys() {
			out = append(out, []any{k, o.vals[k]})
		}
		return out
	}
	snoozes := []any{}
	for _, k := range b.snoozes.keys() {
		v := b.snoozes.vals[k]
		snoozes = append(snoozes, []any{k, map[string]any{"at": v.At, "until": v.Until}})
	}
	return map[string]any{"items": pairs(b.items), "waits": pairs(b.waits), "snoozes": snoozes}
}

func hitlRowJSON(r hitlRow) map[string]any {
	return map[string]any{"type": r.Type, "entityId": r.EntityID, "actor": r.Actor, "timestamp": r.Timestamp, "details": r.Details}
}

func hitlMarkJSON(m hitlMark, ok bool) any {
	if !ok {
		return nil
	}
	return m.wire()
}

func randomHitlBook(r *rand.Rand, size int) hitlBook {
	var b hitlBook
	ids := []string{"a1", "a2", "n1", "n2"}
	for i := 0; i < size; i++ {
		id := ids[r.IntN(len(ids))]
		at := float64([]int{0, 5, 10, 50}[r.IntN(4)])
		switch r.IntN(3) {
		case 0:
			b.items, _ = hitlForward(b.items, id, at)
		case 1:
			b.waits, _ = hitlForward(b.waits, id, at)
		default:
			snoozes := b.snoozes.clone()
			snoozes.moved(hitlSnoozeKey([]string{"agent", "item"}[r.IntN(2)], id), hitlSnooze{At: at, Until: at + float64([]int{1, 20, 100}[r.IntN(3)])})
			b.snoozes = snoozes
		}
	}
	return b
}

var hitlDetails = []string{
	`{"what":"item","at":5}`, `{"what":"wait","at":10}`, `{"what":"agent","at":5,"until":50}`, `{"what":"item","at":10,"until":60}`,
	`{"what":"agent","at":50,"until":50}`, `{"what":"item"}`, `{"what":"wait","at":-1}`, `{"what":"wait","at":"5"}`,
	`not json`, ``, `[1,2]`, `"str"`, `7`, `null`, `{"what":"item","at":1e400}`, `{"what":"wait","at":5,"id":"x","kind":"snooze"}`,
	`{"what":"agent","at":0,"until":1e400}`, `{"what":"other","at":5}`, `{"what":"item","at":5} trailing`,
}

func randomHitlRow(r *rand.Rand) hitlRow {
	return hitlRow{
		Type:      []string{hitlRead, hitlSnoozed, "note.updated", "browser.navigated", "note.deleted", "agent.spawned"}[r.IntN(6)],
		EntityID:  []string{"a1", "a2", "n1", "n2", "bad id!", "", strings.Repeat("x", 201)}[r.IntN(7)],
		Actor:     []string{"user", "agent", "orch"}[r.IntN(3)],
		Timestamp: float64([]int{1, 5, 10, 40, 70}[r.IntN(5)]),
		Details:   hitlDetails[r.IntN(len(hitlDetails))],
	}
}

func TestHitlBookOracle(t *testing.T) {
	r := rand.New(rand.NewPCG(12, 5))
	var qs []m17Q
	qs = append(qs, m17Q{"hitlConsts", map[string]any{}, func() any {
		return map[string]any{"types": hitlBookTypes, "snoozeMs": hitlSnoozeMs, "marksMax": hitlMarksMax, "route": m17RemoteEventsRoute}
	}})
	// Every call this side makes on another machine is one its allow-list takes, exactly.
	for _, call := range [][2]string{{"GET", m17RemoteEventsRoute}, {"GET", m17RemoteCutoffRoute}, {"GET", m17RemoteBookRoute}, {"POST", m17RemoteMarksRoute}, {"POST", "api/terminal/nb-triage/seen"}} {
		qs = append(qs, m17Q{"remoteCallAllowed", map[string]any{"method": call[0], "route": call[1]}, func() any { return true }})
	}
	// Rows read one by one.
	for i := 0; i < 300; i++ {
		row := randomHitlRow(r)
		qs = append(qs, m17Q{"markOfRow", map[string]any{"row": hitlRowJSON(row)}, func() any { return hitlMarkJSON(hitlMarkOfRow(row)) }})
	}
	// Marks as a client sends them.
	for i := 0; i < 300; i++ {
		raw := map[string]any{}
		if r.IntN(6) != 0 {
			raw["kind"] = []any{"read", "snooze", "other", 1}[r.IntN(4)]
		}
		if r.IntN(6) != 0 {
			raw["what"] = []any{"item", "wait", "agent", "x"}[r.IntN(4)]
		}
		if r.IntN(6) != 0 {
			raw["id"] = []any{"a1", "id:with.dots-_", "has space", "", strings.Repeat("y", 200), strings.Repeat("y", 201), 3}[r.IntN(7)]
		}
		if r.IntN(6) != 0 {
			raw["at"] = []any{0.0, 5.0, -1.0, "5", 1.5}[r.IntN(5)]
		}
		if r.IntN(3) != 0 {
			raw["until"] = []any{5.0, 6.0, 100.0, -3.0, "9"}[r.IntN(5)]
		}
		qs = append(qs, m17Q{"asHitlMark", map[string]any{"raw": raw}, func() any { return hitlMarkJSON(hitlAsMark(raw)) }})
	}
	// Books folded.
	for i := 0; i < 300; i++ {
		book := randomHitlBook(r, r.IntN(8))
		var rows []hitlRow
		rowsJ := []any{}
		for j := r.IntN(10); j > 0; j-- {
			row := randomHitlRow(r)
			rows = append(rows, row)
			rowsJ = append(rowsJ, hitlRowJSON(row))
		}
		qs = append(qs, m17Q{"foldHitlBook", map[string]any{"book": hitlBookJSON(book), "rows": rowsJ}, func() any {
			out, _ := hitlFold(book, rows)
			return hitlBookJSON(out)
		}})
	}
	// Past hitlKept entries, the oldest set goes first.
	var big hitlBook
	for i := 0; i < hitlKept; i++ {
		big.items, _ = hitlForward(big.items, "i"+strconv.Itoa(i), float64(i))
	}
	big.items, _ = hitlForward(big.items, "i0", 1e6) // moved last: i1 is now the oldest
	trimRows := []hitlRow{{Type: hitlRead, EntityID: "fresh", Actor: "user", Timestamp: 1, Details: `{"what":"item","at":3}`}}
	qs = append(qs, m17Q{"foldHitlBook", map[string]any{"book": hitlBookJSON(big), "rows": []any{hitlRowJSON(trimRows[0])}}, func() any {
		out, _ := hitlFold(big, trimRows)
		return hitlBookJSON(out)
	}})
	// The questions the bar asks.
	for i := 0; i < 300; i++ {
		book := randomHitlBook(r, r.IntN(10))
		id := []string{"a1", "a2", "n1", "zz"}[r.IntN(4)]
		at := float64([]int{0, 5, 10, 50, 60}[r.IntN(5)])
		now := float64([]int{0, 4, 9, 30, 70, 200}[r.IntN(6)])
		bj := hitlBookJSON(book)
		qs = append(qs, m17Q{"itemSeenAt", map[string]any{"book": bj, "id": id}, func() any {
			if v := hitlItemSeenAt(book, id); !math.IsInf(v, -1) {
				return v
			}
			return nil
		}})
		qs = append(qs, m17Q{"itemSnoozed", map[string]any{"book": bj, "id": id, "at": at, "now": now}, func() any { return hitlItemSnoozed(book, id, at, now) }})
		why := []string{"waiting", "reply"}[r.IntN(2)]
		var since *float64
		agent := map[string]any{"id": id, "why": why, "since": nil}
		if r.IntN(4) != 0 {
			since = &at
			agent["since"] = at
		}
		qs = append(qs, m17Q{"agentHeld", map[string]any{"book": bj, "agent": agent, "now": now}, func() any { return hitlAgentHeld(book, id, why, since, now) }})
		qs = append(qs, m17Q{"nextSnoozeEnd", map[string]any{"book": bj, "now": now}, func() any {
			if v, ok := hitlNextSnoozeEnd(book, now); ok {
				return v
			}
			return nil
		}})
	}
	// The marks this side writes: valid there, and the rows they make are the machine's own.
	for _, mark := range []hitlMark{hitlMarkRead("item", "n1", 1796031256498), hitlMarkRead("wait", "a-1", 0.5), hitlMarkSnooze("agent", "a:2", 7, 1796031256498), hitlMarkSnooze("item", "n.3", 0, 1)} {
		qs = append(qs, m17Q{"asHitlMark", map[string]any{"raw": mark.wire()}, func() any { return mark.wire() }})
		qs = append(qs, m17Q{"rowOfMark", map[string]any{"mark": mark.wire()}, func() any {
			row := hitlRowsOfMarks([]hitlMark{mark})[0]
			return map[string]any{"type": row.Type, "details": row.Details}
		}})
	}
	runM17Oracle(t, qs)
}
