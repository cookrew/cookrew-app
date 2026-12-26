package app

import (
	"context"
	"encoding/json"
	"errors"
	"testing"

	"github.com/cookrew/cookrew-app/native/core/api"
	"github.com/cookrew/cookrew-app/native/core/source"
)

// An agent opened in full for the first time shows the turns the feed already holds, and the
// record's own turns take their place.
func TestChatSeedStandsInForTheRecord(t *testing.T) {
	s, _ := aheadWorld("thinking")
	prompt, start := "second ask", 3000.0
	s.Activity["a1"] = Activity{TerminalID: "a1", Agent: true, Phase: "thinking", Prompt: &prompt, TurnStartedAt: &start}
	s.slips.hist = map[string]*slipHist{"a1": {records: []source.TurnRecord{
		{Prompt: "first ask", Reply: "first reply", StartedAt: 1000, EndedAt: 2000, Final: true},
	}}}
	m := &chatModel{id: "a1", open: map[string]bool{}, est: traceEstimate}
	s.chatSeed(m)
	if !m.ahead || len(m.blocks) != 2 || m.blocks[0].Reply != "first reply" || m.blocks[1].Prompt != "second ask" || m.final {
		t.Fatalf("seeded %+v (ahead %v final %v)", m.blocks, m.ahead, m.final)
	}
	if m.loaded {
		t.Fatal("a seed must not count as the record read")
	}
	m.shedSeed()
	m.takeTail(streamTail{Block: &TraceBlock{ID: "real", Ordinal: 41, Prompt: "second ask"}, Total: 41})
	if m.ahead || len(m.blocks) != 1 || m.blocks[0].ID != "real" {
		t.Fatalf("the record's turn did not replace the seed: %+v", m.blocks)
	}
}

func TestChatOpeningWindowSkipsSecondRead(t *testing.T) {
	s := &Store{update: func(fn func()) { fn() }}
	m := &chatModel{id: "a1", ahead: true, blocks: []TraceBlock{{ID: "seed", Ordinal: 1}}}
	s.readChatWindow(context.Background(), m, streamOpen{
		Index:  []StreamCheckpoint{{Identity: "real", Ordinal: 42}},
		Window: &blockPage{Blocks: []TraceBlock{{ID: "real", Ordinal: 42}}, Total: 42},
	})
	if !m.loaded || m.ahead || m.total != 42 || len(m.blocks) != 1 || m.blocks[0].ID != "real" {
		t.Fatalf("opening window was not applied: loaded=%v total=%d blocks=%+v", m.loaded, m.total, m.blocks)
	}
}

type rejectedOpening struct {
	source.Transcripts
	legacy int
}

func (*rejectedOpening) StreamOpenWithWindow(context.Context, string, string) (api.Tagged, error) {
	return api.Tagged{}, errors.New("bundled response too large")
}

func (r *rejectedOpening) StreamOpen(context.Context, string) (json.RawMessage, error) {
	r.legacy++
	return json.RawMessage(`{"index":[{"identity":"legacy","ordinal":1}]}`), nil
}

func TestChatOpeningFallsBackAfterBundledFailure(t *testing.T) {
	src := &rejectedOpening{}
	opened, err := openChatStream(context.Background(), src, "a1", "")
	if err != nil || src.legacy != 1 || len(opened.Index) != 1 || opened.Index[0].Identity != "legacy" {
		t.Fatalf("legacy open = %+v (calls %d), err %v", opened, src.legacy, err)
	}
}
