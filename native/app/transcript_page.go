package app

import (
	"math"
	"sort"
	"strings"
)

// The transcript's pages and the rail's rows, as pure arithmetic
// (TranscriptView.tsx, transcript.ts, stream/stream-reducer.ts · anchorFor,
// stream/stream-rows.ts). The view lays itself out in ORDINALS — a block's
// place in the whole chain — and fetches every window by an identity. Each
// function here is checked against the TS (fullview_oracle_test.go).

// StreamCheckpoint is one rail row as /stream/open and /stream/index answer it.
type StreamCheckpoint struct {
	Identity   string       `json:"identity"`
	Ordinal    int          `json:"ordinal"`
	StartedAt  float64      `json:"startedAt"`
	EndedAt    float64      `json:"endedAt"`
	PromptHead string       `json:"promptHead"`
	Compacted  bool         `json:"compacted"`
	File       string       `json:"file"`
	RolledBack bool         `json:"rolledBack,omitempty"`
	Marks      *StreamMarks `json:"marks,omitempty"`
	Compaction *struct {
		PreTokens  *float64 `json:"preTokens,omitempty"`
		PostTokens *float64 `json:"postTokens,omitempty"`
	} `json:"compaction,omitempty"`
	PreviousSessionID *string `json:"previousSessionId,omitempty"`
}

// StreamMarks is a position's marks ledger (stream-types.ts · StreamMarks):
// its title, when it was seen, the member who asked for it through the room, and the
// room message ids its prompt carried (how a room turn is told, owner 12-16).
type StreamMarks struct {
	Title  *string  `json:"title,omitempty"`
	SeenAt *float64 `json:"seenAt,omitempty"`
	Author *string  `json:"author,omitempty"`
	Room   []int64  `json:"room,omitempty"`
}

// The page sizes (TranscriptView.tsx): a window, the full blocks kept, a placeholder's first guess.
const (
	traceWindow   = 20
	traceMax      = 60
	traceEstimate = 88.0
)

// transcriptIdentitySpace is the ordinals the scroll spans: the index's and the loaded blocks', ascending, once each.
func transcriptIdentitySpace(identities []int, blocks []TraceBlock) []int {
	seen := map[int]bool{}
	out := make([]int, 0, len(identities)+len(blocks))
	add := func(v int) {
		if !seen[v] {
			seen[v] = true
			out = append(out, v)
		}
	}
	for _, v := range identities {
		add(v)
	}
	for _, b := range blocks {
		add(b.Ordinal)
	}
	sort.Ints(out)
	return out
}

// activeIdentityForOffsets is the last identity whose top is at or above scrollTop (binary search).
func activeIdentityForOffsets(ids []int, offsetOf func(int) (float64, bool), scrollTop float64) (int, bool) {
	lo, hi := 0, len(ids)-1
	active, found := 0, false
	for lo <= hi {
		mid := (lo + hi) / 2
		top, ok := offsetOf(ids[mid])
		if !ok {
			return active, found
		}
		if top <= scrollTop {
			active, found = ids[mid], true
			lo = mid + 1
		} else {
			hi = mid - 1
		}
	}
	return active, found
}

// mergeTrace takes a page in: incoming wins on a shared ordinal; ascending.
func mergeTrace(loaded, incoming []TraceBlock) []TraceBlock {
	by := map[int]TraceBlock{}
	order := []int{}
	for _, list := range [][]TraceBlock{loaded, incoming} {
		for _, b := range list {
			if _, ok := by[b.Ordinal]; !ok {
				order = append(order, b.Ordinal)
			}
			by[b.Ordinal] = b
		}
	}
	sort.Ints(order)
	out := make([]TraceBlock, len(order))
	for i, o := range order {
		out[i] = by[o]
	}
	return out
}

// evictTrace keeps at most max blocks, the window centred on the first at or after anchor.
func evictTrace(blocks []TraceBlock, anchor, max int) []TraceBlock {
	if len(blocks) <= max {
		return append([]TraceBlock(nil), blocks...)
	}
	center := len(blocks) - 1
	for i, b := range blocks {
		if b.Ordinal >= anchor {
			center = i
			break
		}
	}
	start := center - max/2
	if start < 0 {
		start = 0
	}
	end := min(len(blocks), start+max)
	start = end - max
	if start < 0 {
		start = 0
	}
	return append([]TraceBlock(nil), blocks[start:end]...)
}

// pruneToTotal drops blocks past the stream's ceiling (a rewind).
func pruneToTotal(blocks []TraceBlock, total int) []TraceBlock {
	out := []TraceBlock{}
	for _, b := range blocks {
		if b.Ordinal <= total {
			out = append(out, b)
		}
	}
	return out
}

// withLiveTail puts the open turn over the row already showing it (and never adds a row).
func withLiveTail(loaded []TraceBlock, tail *TraceBlock) []TraceBlock {
	if tail == nil {
		return loaded
	}
	for i := range loaded {
		if loaded[i].ID == tail.ID {
			out := append([]TraceBlock(nil), loaded...)
			out[i] = *tail
			return out
		}
	}
	return loaded
}

func identityAtFraction(ids []int, f float64) (int, bool) {
	if len(ids) == 0 {
		return 0, false
	}
	f = math.Max(0, math.Min(1, f))
	return ids[int(jsRound(f*float64(len(ids)-1)))], true
}

// fractionOfIdentity is an ordinal's place in the space, 0 the oldest; 1 for none (live).
func fractionOfIdentity(ids []int, id int, has bool) float64 {
	if !has || len(ids) <= 1 {
		return 1
	}
	for i, v := range ids {
		if v == id {
			return float64(i) / float64(len(ids)-1)
		}
	}
	return 1
}

// refineEstimate is the mean measured height, zeros left out; prev when none.
func refineEstimate(prev float64, measured []float64) float64 {
	sum, n := 0.0, 0
	for _, h := range measured {
		if h > 0 {
			sum += h
			n++
		}
	}
	if n == 0 {
		return prev
	}
	return sum / float64(n)
}

func isAtBottom(top, height, client float64) bool { return height-(top+client) <= 24 }

func shouldStick(pinned bool, top, height, client float64) bool {
	return pinned && !isAtBottom(top, height, client)
}

// anchorFor is the identity a window CONTAINING identity starts after ("" = from the oldest).
func anchorFor(index []StreamCheckpoint, identity string, limit int) (string, bool) {
	at := -1
	for i, r := range index {
		if r.Identity == identity {
			at = i
			break
		}
	}
	if at < 0 {
		return "", false
	}
	start := at - limit/2
	if start < 0 {
		start = 0
	}
	if start > 0 {
		return index[start-1].Identity, true
	}
	return "", true
}

// CheckpointRow is a rail row (stream-rows.ts): an ordinal and what is marked on it.
type CheckpointRow struct {
	Index      int      `json:"index"`
	ID         string   `json:"id"`
	Title      *string  `json:"title,omitempty"`
	PromptHead string   `json:"promptHead"`
	Compacted  bool     `json:"compacted"`
	RolledBack bool     `json:"rolledBack"`
	SeenAt     *float64 `json:"seenAt,omitempty"`
}

func rowsOfIndex(index []StreamCheckpoint) []CheckpointRow {
	out := make([]CheckpointRow, len(index))
	for i, e := range index {
		r := CheckpointRow{Index: e.Ordinal, ID: e.Identity, PromptHead: e.PromptHead, Compacted: e.Compacted, RolledBack: e.RolledBack}
		if e.Marks != nil {
			r.Title, r.SeenAt = e.Marks.Title, e.Marks.SeenAt
		}
		out[i] = r
	}
	return out
}

// TraceMarkerRow is a boundary on the rail: ◆ compact, ⇥ clear, ⟲ rewind.
type TraceMarkerRow struct {
	Kind              string   `json:"kind"`
	AfterIndex        int      `json:"afterIndex"`
	PreTokens         *float64 `json:"preTokens,omitempty"`
	PostTokens        *float64 `json:"postTokens,omitempty"`
	PreviousSessionID *string  `json:"previousSessionId,omitempty"`
	ToIndex           *int     `json:"toIndex,omitempty"`
}

// RollbackNote is a /rewind as the index records it.
type RollbackNote struct {
	FromOrdinal int     `json:"fromOrdinal"`
	At          float64 `json:"at"`
}

func markersOfIndex(index []StreamCheckpoint, rolled []RollbackNote) []TraceMarkerRow {
	out := []TraceMarkerRow{}
	for _, e := range index {
		if !e.Compacted {
			continue
		}
		m := TraceMarkerRow{Kind: "compact", AfterIndex: e.Ordinal - 1, PreviousSessionID: e.PreviousSessionID}
		if e.Compaction == nil && e.PreviousSessionID != nil {
			m.Kind = "clear"
		}
		if e.Compaction != nil {
			m.PreTokens, m.PostTokens = e.Compaction.PreTokens, e.Compaction.PostTokens
		}
		out = append(out, m)
	}
	for _, n := range rolled {
		to := n.FromOrdinal - 1
		if to > 0 {
			t := to
			out = append(out, TraceMarkerRow{Kind: "rewind", AfterIndex: to, ToIndex: &t})
		}
	}
	sort.SliceStable(out, func(i, j int) bool { return out[i].AfterIndex < out[j].AfterIndex })
	return out
}

// checkpointRowTitle is a row's words in the title mode: the Sous title, or the prompt's head; never blank.
func checkpointRowTitle(r CheckpointRow, mode string) string {
	head := r.PromptHead
	if isHarnessNotice(&head) {
		head = noticeLine(head)
	}
	label := func(t string) string {
		if s := strings.TrimSpace(t); s != "" {
			return s
		}
		return "T" + itoa(r.Index)
	}
	if mode == "precise" || r.Title == nil {
		return label(head)
	}
	return label(*r.Title)
}

// railAnchorTop is a rail fraction's y in a rail h tall: 16px in from each end.
func railAnchorTop(f, h float64) float64 {
	f = math.Max(0, math.Min(1, f))
	return 16 + f*(h-32)
}
