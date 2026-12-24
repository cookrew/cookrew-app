package app

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
)

type hitlCaseRow struct {
	Type      string  `json:"type"`
	EntityID  string  `json:"entityId"`
	Actor     string  `json:"actor"`
	Timestamp float64 `json:"timestamp"`
	Details   string  `json:"details"`
}

type hitlCaseFace struct {
	What string   `json:"what"`
	ID   string   `json:"id"`
	At   *float64 `json:"at"`
	Held bool     `json:"held"`
}

// hitlCaseTable is tests/fixtures/hitl-book-cases.json: what the owner cleared or put off, as
// the daemon reads it (tests/hitl-book-cases.test.ts holds it to the same table).
type hitlCaseTable struct {
	Limits struct {
		SnoozeMs int `json:"snoozeMs"`
		MarksMax int `json:"marksMax"`
	} `json:"limits"`
	Marks []struct {
		Name string         `json:"name"`
		Raw  map[string]any `json:"raw"`
		Row  *hitlCaseRow   `json:"row"`
	} `json:"marks"`
	Cases []struct {
		Name          string          `json:"name"`
		Rows          []hitlCaseRow   `json:"rows"`
		Now           float64         `json:"now"`
		Cutoff        float64         `json:"cutoff"`
		Compact       json.RawMessage `json:"compact"`
		Asked         []hitlCaseFace  `json:"asked"`
		NextSnoozeEnd *float64        `json:"nextSnoozeEnd"`
	} `json:"cases"`
}

func hitlCases(t *testing.T) hitlCaseTable {
	t.Helper()
	raw, err := os.ReadFile(filepath.Join("..", "..", "tests", "fixtures", "hitl-book-cases.json"))
	if err != nil {
		t.Fatal(err)
	}
	var table hitlCaseTable
	if err := json.Unmarshal(raw, &table); err != nil {
		t.Fatal(err)
	}
	if len(table.Cases) < 10 || len(table.Marks) < 10 {
		t.Fatalf("%d cases, %d marks", len(table.Cases), len(table.Marks))
	}
	return table
}

func hitlHeldFace(book hitlBook, f hitlCaseFace, now float64) bool {
	if f.What != "item" {
		return hitlAgentHeld(book, f.ID, f.What, f.At, now)
	}
	return f.At != nil && (hitlItemSeenAt(book, f.ID) >= *f.At || hitlItemSnoozed(book, f.ID, *f.At, now))
}

// The marks this side sends are ones the daemon takes, and stand here at once as the rows it
// will write.
func TestHitlMarksAreTheDaemons(t *testing.T) {
	table := hitlCases(t)
	if table.Limits.SnoozeMs != hitlSnoozeMs || table.Limits.MarksMax != hitlMarksMax {
		t.Errorf("limits %+v, here %d and %d", table.Limits, hitlSnoozeMs, hitlMarksMax)
	}
	for _, m := range table.Marks {
		t.Run(m.Name, func(t *testing.T) {
			mark, ok := hitlAsMark(m.Raw)
			if ok != (m.Row != nil) {
				t.Fatalf("taken %v, the daemon %v", ok, m.Row != nil)
			}
			if !ok {
				return
			}
			sent, _ := json.Marshal(mark.wire())
			want, _ := json.Marshal(m.Raw)
			if string(sent) != string(want) {
				t.Errorf("sends %s, the daemon takes %s", sent, want)
			}
			row := hitlRowsOfMarks([]hitlMark{mark})[0]
			if row.Type != m.Row.Type || row.EntityID != m.Row.EntityID || row.Details != m.Row.Details {
				t.Errorf("row %+v, the daemon's %+v", row, *m.Row)
			}
		})
	}
}

// The same rows hold back the same faces, read as they stand in the log and read out of the
// daemon's compacted answer.
func TestHitlBookIsTheDaemons(t *testing.T) {
	for _, c := range hitlCases(t).Cases {
		t.Run(c.Name, func(t *testing.T) {
			rows := make([]hitlRow, 0, len(c.Rows))
			for _, r := range c.Rows {
				rows = append(rows, hitlRow{Type: r.Type, EntityID: r.EntityID, Actor: r.Actor, Timestamp: r.Timestamp, Details: r.Details})
			}
			answer, err := json.Marshal(map[string]any{"cutoff": c.Cutoff, "rows": c.Compact})
			if err != nil {
				t.Fatal(err)
			}
			cutoff, compact, ok := hitlBookAnswer(answer)
			if !ok || cutoff == nil || *cutoff != c.Cutoff {
				t.Fatalf("the daemon's answer read as cutoff %v, %v", cutoff, ok)
			}
			for from, rows := range map[string][]hitlRow{"the log": rows, "the answer": compact} {
				book, _ := hitlFold(hitlBook{}, rows)
				for _, f := range c.Asked {
					if got := hitlHeldFace(book, f, c.Now); got != f.Held {
						at := "never known"
						if f.At != nil {
							at = jsNum(*f.At)
						}
						t.Errorf("from %s: %s %s at %s held %v, the daemon %v", from, f.What, f.ID, at, got, f.Held)
					}
				}
				end, some := hitlNextSnoozeEnd(book, c.Now)
				if some != (c.NextSnoozeEnd != nil) || some && end != *c.NextSnoozeEnd {
					t.Errorf("from %s: the next snooze ends %v %v, the daemon %v", from, end, some, c.NextSnoozeEnd)
				}
			}
		})
	}
}
