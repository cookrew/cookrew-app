package app

import (
	"bytes"
	"encoding/json"
	"math"
	"regexp"
	"sort"
	"strconv"
)

// shared/hitl-book.ts: THE HITL BOOK, what the owner cleared or put off, on
// the machine. A face stays until its reason is handled; what the owner did
// about one is a row in the machine's activity log (hitl.read, hitl.snoozed),
// and the owner's own change of a note or a browser is a look too. Every
// surface folds the same rows. `at` is the reason's own time on that machine's
// clock: an artifact's change, an agent's phaseSince. Pure: the clock is given.

const (
	hitlRead    = "hitl.read"
	hitlSnoozed = "hitl.snoozed"
	// hitlSnoozeMs is how long a snooze holds a face back when nothing new happens to it.
	hitlSnoozeMs = 30 * 60_000
	// hitlMarksMax is the most marks one write carries.
	hitlMarksMax = 200
	// hitlKept: past this many entries of a kind, the oldest are forgotten.
	hitlKept = 2000
	// hitlOwner is the actor of the owner's own rows.
	hitlOwner = "user"
)

// hitlBookTypes is HITL_BOOK_TYPES: the rows the book is folded from.
var hitlBookTypes = []string{hitlRead, hitlSnoozed}

// hitlOwnChanges are the owner's changes of a card that count as a look.
var hitlOwnChanges = map[string]bool{"note.created": true, "note.updated": true, "browser.created": true, "browser.navigated": true}

var hitlID = regexp.MustCompile(`^[A-Za-z0-9_:.-]{1,200}$`)

// hitlMark is HitlMark: read (what item|wait) or snooze (what agent|item, until).
type hitlMark struct {
	Kind  string
	What  string
	ID    string
	At    float64
	Until float64
}

// wire is the mark as a write's body carries it (shared/hitl-book.ts · asHitlMark's input).
func (m hitlMark) wire() map[string]any {
	out := map[string]any{"kind": m.Kind, "what": m.What, "id": m.ID, "at": m.At}
	if m.Kind == "snooze" {
		out["until"] = m.Until
	}
	return out
}

func hitlIsTime(v any) (float64, bool) {
	f, ok := v.(float64)
	return f, ok && !math.IsInf(f, 0) && !math.IsNaN(f) && f >= 0
}

// hitlAsMark is asHitlMark: a mark checked field by field.
func hitlAsMark(r map[string]any) (hitlMark, bool) {
	if r == nil {
		return hitlMark{}, false
	}
	id, ok := r["id"].(string)
	at, timed := hitlIsTime(r["at"])
	if !ok || !hitlID.MatchString(id) || !timed {
		return hitlMark{}, false
	}
	kind, _ := r["kind"].(string)
	what, _ := r["what"].(string)
	if kind == "read" && (what == "item" || what == "wait") {
		return hitlMark{Kind: "read", What: what, ID: id, At: at}, true
	}
	if until, ok := hitlIsTime(r["until"]); kind == "snooze" && (what == "agent" || what == "item") && ok && until > at {
		return hitlMark{Kind: "snooze", What: what, ID: id, At: at, Until: until}, true
	}
	return hitlMark{}, false
}

// hitlRow is BookRow: the log row's parts the book reads.
type hitlRow struct {
	Type      string
	EntityID  string
	Actor     string
	Timestamp float64
	Details   string
}

// hitlRowOf is a log event as the book reads it.
func hitlRowOf(e m17LogEvent) hitlRow {
	return hitlRow{Type: e.Type, EntityID: e.EntityID, Actor: e.Actor, Timestamp: e.Timestamp, Details: e.Details}
}

// hitlBookAnswer reads a machine's book answer ({cutoff, rows}, main/hitl-marks.ts ·
// readHitlBook): its starting point when it gave one, and its rows as the book reads them.
func hitlBookAnswer(raw []byte) (cutoff *float64, rows []hitlRow, ok bool) {
	var body struct {
		Cutoff *float64          `json:"cutoff"`
		Rows   []json.RawMessage `json:"rows"`
	}
	if json.Unmarshal(raw, &body) != nil || body.Rows == nil && body.Cutoff == nil {
		return nil, nil, false
	}
	for _, r := range body.Rows {
		var row struct {
			Type      string  `json:"type"`
			EntityID  string  `json:"entityId"`
			Actor     string  `json:"actor"`
			Timestamp float64 `json:"timestamp"`
			Details   string  `json:"details"`
		}
		if json.Unmarshal(r, &row) == nil {
			rows = append(rows, hitlRow{Type: row.Type, EntityID: row.EntityID, Actor: row.Actor, Timestamp: row.Timestamp, Details: row.Details})
		}
	}
	if body.Cutoff != nil && (math.IsNaN(*body.Cutoff) || math.IsInf(*body.Cutoff, 0)) {
		body.Cutoff = nil
	}
	return body.Cutoff, rows, true
}

// hitlJSONValue decodes JSON as JSON.parse does: numbers as float64, out of
// range ones as ±Infinity rather than an error.
func hitlJSONValue(text string) (any, bool) {
	if !json.Valid([]byte(text)) {
		return nil, false // JSON.parse throws, trailing text included
	}
	dec := json.NewDecoder(bytes.NewReader([]byte(text)))
	dec.UseNumber()
	var v any
	if dec.Decode(&v) != nil {
		return nil, false
	}
	return hitlNumbers(v), true
}

func hitlNumbers(v any) any {
	switch x := v.(type) {
	case json.Number:
		f, _ := strconv.ParseFloat(string(x), 64) // a range error leaves ±Inf, as JS reads it
		return f
	case map[string]any:
		out := make(map[string]any, len(x))
		for k, val := range x {
			out[k] = hitlNumbers(val)
		}
		return out
	case []any:
		out := make([]any, len(x))
		for i, val := range x {
			out[i] = hitlNumbers(val)
		}
		return out
	}
	return v
}

// hitlMarkOfRow is markOfRow: the mark a log row carries.
func hitlMarkOfRow(row hitlRow) (hitlMark, bool) {
	if row.Type != hitlRead && row.Type != hitlSnoozed {
		return hitlMark{}, false
	}
	if row.Details == "" {
		return hitlMark{}, false
	}
	v, ok := hitlJSONValue(row.Details)
	if !ok {
		return hitlMark{}, false
	}
	fields := map[string]any{}
	switch d := v.(type) {
	case map[string]any:
		for k, val := range d {
			fields[k] = val
		}
	case []any:
		// An array spreads its indices: no mark's fields among them.
	default:
		return hitlMark{}, false
	}
	fields["id"] = row.EntityID
	fields["kind"] = map[bool]string{true: "read", false: "snooze"}[row.Type == hitlRead]
	return hitlAsMark(fields)
}

// hitlOrdered is a JS Map of the book: values, and the order they were set in.
type hitlOrdered[V any] struct {
	vals map[string]V
	seq  map[string]uint64
	next uint64
}

func (o hitlOrdered[V]) get(k string) (V, bool) {
	v, ok := o.vals[k]
	return v, ok
}

func (o hitlOrdered[V]) clone() hitlOrdered[V] {
	out := hitlOrdered[V]{vals: make(map[string]V, len(o.vals)+1), seq: make(map[string]uint64, len(o.seq)+1), next: o.next}
	for k, v := range o.vals {
		out.vals[k] = v
		out.seq[k] = o.seq[k]
	}
	return out
}

// moved sets k last (Map: delete, then set) and forgets the oldest past hitlKept.
func (o *hitlOrdered[V]) moved(k string, v V) {
	o.next++
	o.vals[k], o.seq[k] = v, o.next
	for len(o.vals) > hitlKept {
		oldest, first := uint64(math.MaxUint64), ""
		for key, at := range o.seq {
			if at < oldest {
				oldest, first = at, key
			}
		}
		delete(o.vals, first)
		delete(o.seq, first)
	}
}

// keys are the entries in the Map's order.
func (o hitlOrdered[V]) keys() []string {
	out := make([]string, 0, len(o.vals))
	for k := range o.vals {
		out = append(out, k)
	}
	sort.Slice(out, func(i, j int) bool { return o.seq[out[i]] < o.seq[out[j]] })
	return out
}

type hitlSnooze struct {
	At    float64
	Until float64
}

// hitlBook is HitlBook: items (artifact → the newest change looked at), waits
// (agent → the wait dismissed), snoozes (`agent:<id>` | `item:<id>` → put off).
type hitlBook struct {
	items   hitlOrdered[float64]
	waits   hitlOrdered[float64]
	snoozes hitlOrdered[hitlSnooze]
}

func hitlSnoozeKey(what, id string) string { return what + ":" + id }

// hitlForward is forward(): the map with id at `at`, unless it is there already as late.
func hitlForward(m hitlOrdered[float64], id string, at float64) (hitlOrdered[float64], bool) {
	if held, ok := m.get(id); ok && held >= at {
		return m, false
	}
	next := m.clone()
	next.moved(id, at)
	return next, true
}

// hitlFold is foldHitlBook: the book with these rows in, and whether any said
// something new (the same book back when none did).
func hitlFold(book hitlBook, rows []hitlRow) (hitlBook, bool) {
	sorted := append([]hitlRow{}, rows...)
	sort.SliceStable(sorted, func(i, j int) bool { return sorted[i].Timestamp < sorted[j].Timestamp })
	next, changed := book, false
	for _, row := range sorted {
		if hitlOwnChanges[row.Type] && row.Actor == hitlOwner {
			if items, moved := hitlForward(next.items, row.EntityID, row.Timestamp); moved {
				next.items, changed = items, true
			}
			continue
		}
		mark, ok := hitlMarkOfRow(row)
		if !ok {
			continue
		}
		if mark.Kind == "read" {
			if mark.What == "item" {
				if items, moved := hitlForward(next.items, mark.ID, mark.At); moved {
					next.items, changed = items, true
				}
			} else if waits, moved := hitlForward(next.waits, mark.ID, mark.At); moved {
				next.waits, changed = waits, true
			}
			continue
		}
		key := hitlSnoozeKey(mark.What, mark.ID)
		if held, ok := next.snoozes.get(key); ok && held.At == mark.At && held.Until == mark.Until {
			continue
		}
		snoozes := next.snoozes.clone()
		snoozes.moved(key, hitlSnooze{At: mark.At, Until: mark.Until})
		next.snoozes, changed = snoozes, true
	}
	return next, changed
}

// hitlItemSeenAt is itemSeenAt: the artifact's change the owner already looked at (-Inf for none).
func hitlItemSeenAt(book hitlBook, id string) float64 {
	if at, ok := book.items.get(id); ok {
		return at
	}
	return math.Inf(-1)
}

func hitlSnoozedNow(book hitlBook, key string, at, now float64) bool {
	s, ok := book.snoozes.get(key)
	return ok && s.At >= at && now < s.Until
}

// hitlItemSnoozed is itemSnoozed: an artifact's face put off, and nothing changed since.
func hitlItemSnoozed(book hitlBook, id string, at, now float64) bool {
	return hitlSnoozedNow(book, hitlSnoozeKey("item", id), at, now)
}

// hitlAgentHeld is agentHeld: its wait dismissed, or its face put off, with
// nothing new since. An agent whose phase has no known start is never held.
func hitlAgentHeld(book hitlBook, id, why string, since *float64, now float64) bool {
	if since == nil {
		return false
	}
	if why == "waiting" {
		if at, ok := book.waits.get(id); ok && at >= *since {
			return true
		}
	}
	return hitlSnoozedNow(book, hitlSnoozeKey("agent", id), *since, now)
}

// hitlNextSnoozeEnd is nextSnoozeEnd: when the next snooze runs out after now.
func hitlNextSnoozeEnd(book hitlBook, now float64) (float64, bool) {
	soonest, found := 0.0, false
	for _, s := range book.snoozes.vals {
		if s.Until > now && (!found || s.Until < soonest) {
			soonest, found = s.Until, true
		}
	}
	return soonest, found
}

// hitlMarkRead and hitlMarkSnooze are the two marks a face's buttons write.
func hitlMarkRead(what, id string, at float64) hitlMark {
	return hitlMark{Kind: "read", What: what, ID: id, At: at}
}

func hitlMarkSnooze(what, id string, at, now float64) hitlMark {
	return hitlMark{Kind: "snooze", What: what, ID: id, At: at, Until: now + hitlSnoozeMs}
}

// hitlRowsOfMarks are the marks as the rows the machine will write (rowOfMark),
// for the optimistic fold before the machine's own rows come back.
func hitlRowsOfMarks(marks []hitlMark) []hitlRow {
	out := make([]hitlRow, 0, len(marks))
	// rowOfMark's details, its keys in its order: what, at, until.
	type details struct {
		What  string   `json:"what"`
		At    float64  `json:"at"`
		Until *float64 `json:"until,omitempty"`
	}
	for _, m := range marks {
		d := details{What: m.What, At: m.At}
		typ := hitlRead
		if m.Kind == "snooze" {
			until := m.Until
			typ, d.Until = hitlSnoozed, &until
		}
		b, _ := json.Marshal(d)
		out = append(out, hitlRow{Type: typ, EntityID: m.ID, Actor: hitlOwner, Timestamp: m.At, Details: string(b)})
	}
	return out
}
