package app

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

type boardTestSource struct {
	source.Source
	gate    chan struct{}
	read    chan string
	missing bool
	refuse  bool
}

func (b *boardTestSource) Roster(context.Context) ([]source.RosterAgent, error) {
	return []source.RosterAgent{{ID: "target", Name: "Scout", Preset: "Codex", WorkspaceID: "side", WorkspaceName: "Second workspace", Active: true}}, nil
}
func (b *boardTestSource) RecoverAgent(context.Context, string) (source.AgentRecovery, error) {
	return source.AgentRecovery{}, nil
}
func (b *boardTestSource) SearchTurns(_ context.Context, q string) ([]source.BoardTurn, error) {
	if q != "earlier protocol" {
		return nil, nil
	}
	return []source.BoardTurn{{TerminalID: "target", TurnIndex: 7, Snippet: "An earlier protocol"}}, nil
}

// The target's transcript: 40 turns, T0…T39, the matching one T7.
func boardTestTurns() ([]StreamCheckpoint, []TraceBlock) {
	var index []StreamCheckpoint
	var blocks []TraceBlock
	for i := 0; i < 40; i++ {
		id := "turn-" + itoa(i)
		prompt := "Prompt number " + itoa(i)
		if i == 7 {
			prompt = "Design the earlier protocol"
		}
		index = append(index, StreamCheckpoint{Identity: id, Ordinal: i, PromptHead: prompt})
		blocks = append(blocks, TraceBlock{ID: id, Ordinal: i, Prompt: prompt, Reply: "Reply " + itoa(i)})
	}
	return index, blocks
}
func (b *boardTestSource) StreamOpen(context.Context, string) (json.RawMessage, error) {
	index, _ := boardTestTurns()
	return json.Marshal(streamOpen{Index: index})
}
func (b *boardTestSource) StreamBlocks(context.Context, string, source.Cursor) (json.RawMessage, error) {
	_, blocks := boardTestTurns()
	return json.Marshal(blockPage{Blocks: blocks, Total: len(blocks)})
}
func (b *boardTestSource) FollowTail(context.Context, string, bool, func(json.RawMessage)) {}
func (b *boardTestSource) SwitchWorkspace(_ context.Context, id string) (json.RawMessage, error) {
	if b.refuse {
		return nil, errors.New("workspace refused")
	}
	return json.Marshal(WorkspaceList{ActiveID: id})
}
func (b *boardTestSource) Workspace(ctx context.Context) (json.RawMessage, error) {
	b.read <- "side"
	select {
	case <-b.gate:
	case <-ctx.Done():
		return nil, ctx.Err()
	}
	if b.missing {
		return json.RawMessage(`{"name":"Side","nodes":[]}`), nil
	}
	return json.RawMessage(`{"name":"Side","nodes":[{"id":"target","kind":"terminal","name":"Scout","command":"codex"}]}`), nil
}

func TestBoardSearchOpensTargetAfterSwitch(t *testing.T) {
	for _, tc := range []struct {
		name, query                 string
		missing, refuse, checkpoint bool
	}{
		{name: "agent", query: "Scout"},
		{name: "historical checkpoint", query: "earlier protocol", checkpoint: true},
		{name: "missing card", query: "Scout", missing: true},
		{name: "refused switch", query: "Scout", refuse: true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
			defer cancel()
			updates := make(chan func(), 16)
			src := &boardTestSource{gate: make(chan struct{}), read: make(chan string, 1), missing: tc.missing, refuse: tc.refuse}
			fx := loadFixture(t)
			fx.Machines[0].Snapshot.Workspaces = append(fx.Machines[0].Snapshot.Workspaces, FleetWorkspace{ID: "side", Name: "Second workspace", Agents: []FleetAgent{{ID: "target", Name: "Scout", Harness: "Codex", Phase: "idle"}}})
			s := &Store{Machines: fx.Machines, Workspace: &Workspace{Name: "Original"}, List: WorkspaceList{ActiveID: "demo-ws"}, src: src, ctx: ctx, update: func(fn func()) {
				select {
				case updates <- fn:
				case <-ctx.Done():
				}
			}}
			tt := ui.NewTester(s.View, 1180, 760)
			pump := func(ready func() bool) {
				t.Helper()
				for !ready() {
					select {
					case fn := <-updates:
						fn()
						tt.Frame()
					case <-ctx.Done():
						t.Fatalf("board=%+v open=%q card=%q texts=%q", s.board, s.open, s.card, tt.Texts())
					}
				}
			}
			if tc.checkpoint {
				tt.Key(0, ui.KeySlash)
			} else if err := tt.Click("Search the board"); err != nil {
				t.Fatal(err)
			}
			if s.board == nil {
				t.Fatal("board did not open")
			}
			pump(func() bool { return !s.board.loading })
			// The Board is only its search (owner 12-08): it finds in every workspace, no facet first.
			tt.Frame()
			tt.Type(tc.query)
			if s.board.query != tc.query {
				t.Fatalf("search autofocus lost text: %q", s.board.query)
			}
			if tc.checkpoint {
				// AgentRow's .ags-hit: the checkpoint's tag, then what matched.
				pump(func() bool { return tt.HasText("T7") && tt.HasText("An earlier protocol") })
			}
			if err := tt.Click("Scout"); err != nil {
				t.Fatal(err)
			}
			if !tc.refuse {
				select {
				case <-src.read:
				case <-ctx.Done():
					t.Fatal("no workspace read")
				}
				if s.board == nil || s.board.opening != "target" || s.card != "" || s.List.ActiveID != "demo-ws" {
					t.Fatal("opened before reading the target canvas")
				}
				close(src.gate)
			}
			pump(func() bool { return !s.pending })
			if tc.refuse || tc.missing {
				if s.board == nil || !strings.Contains(s.board.message, "Could not open") || s.card != "" {
					t.Fatalf("miss lost the board: %+v", s.board)
				}
				return
			}
			// A press opens the agent in full (owner 12-18), not its card on the crew.
			if s.board != nil || s.open != "side" || s.List.ActiveID != "side" || s.full != "target" {
				t.Fatalf("missed target: full=%q list=%+v", s.full, s.List)
			}
			// Its transcript reads; a found turn stands at the top of the view, ringed.
			settle := func(done func() bool) {
				t.Helper()
				for i := 0; i < 60 && !done(); i++ {
					select {
					case fn := <-updates:
						fn()
					default:
					}
					tt.Frame()
				}
			}
			if !tc.checkpoint {
				settle(func() bool { return s.chat != nil && s.chat.loaded && tt.HasText("Prompt number 39") })
				if s.chat == nil || !s.chat.stuck || s.jumps.pending != nil {
					t.Fatalf("an agent press left the foot: chat=%+v", s.chat)
				}
				return
			}
			settle(func() bool { return s.chat != nil && s.chat.hasActive && s.chat.active == 7 && s.chat.seek == nil })
			if s.chat == nil || s.chat.active != 7 || s.chat.stuck || s.jumps.pending != nil {
				t.Fatalf("turn press did not land on T7: active=%v stuck=%v pending=%+v", s.chat != nil && s.chat.active == 7, s.chat != nil && s.chat.stuck, s.jumps.pending)
			}
			if !tt.HasText("Design the earlier protocol") || s.jumps.flashOrdinal != 7 || s.jumps.flashAgent != "target" {
				t.Fatalf("T7 not shown or not ringed: %q", tt.Texts())
			}
		})
	}
}

func TestBoardNotesAndBrowsers(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	fx := loadFixture(t)
	note := Card{ID: "note-x", Name: "Readme", Kind: "note", Content: "Unrelated lead. The cedar checklist is here."}
	browser := Card{ID: "browser-x", Name: "Docs", Kind: "browser", URL: "https://example.org"}
	if err := json.Unmarshal([]byte(`[{"url":"https://example.org/path","title":"Secondary tab"}]`), &browser.Tabs); err != nil {
		t.Fatal(err)
	}
	fx.Machines[0].Snapshot.Workspaces[0].Loose = append(fx.Machines[0].Snapshot.Workspaces[0].Loose, FleetAttachment{ID: note.ID, Kind: note.Kind, Title: note.Name})
	s := &Store{Machines: fx.Machines, Workspace: &Workspace{Nodes: []Card{note, browser}}, List: WorkspaceList{ActiveID: fx.Machines[0].Snapshot.Workspaces[0].ID}, ctx: ctx, src: &accountSource{fx: fx}}
	tt := ui.NewTester(s.View, 1180, 760)
	if err := tt.Click("Search the board"); err != nil {
		t.Fatal(err)
	}
	tt.Type("secondary path")
	if !tt.HasText("Docs") {
		t.Fatalf("tab search: %q", tt.Texts())
	}
	tt.Key(0, ui.KeyEscape)
	if s.board == nil || s.board.query != "" {
		t.Fatal("Escape did not clear the query")
	}
	tt.Type("cedar checklist")
	if err := tt.Click("Readme"); err != nil {
		t.Fatal(err)
	}
	if s.board != nil || s.item != note.ID {
		t.Fatal("did not open the note from search")
	}
}

func (b *boardTestSource) MetricEvents(context.Context, int64, int) ([]source.MetricEvent, error) {
	slow, fast := 1500.0, 100.0
	return []source.MetricEvent{
		{Type: "terminal.booted", WorkspaceName: "Side", EntityName: "Scout", Timestamp: time.Now().UnixMilli(), DurationMS: &slow},
		{Type: "terminal.booted", WorkspaceName: "Side", EntityName: "Scout", Timestamp: time.Now().UnixMilli(), DurationMS: &fast},
	}, nil
}

// More → Connection and More → Activity open their panels and read their data.
func TestMoreMenuConnectionAndActivity(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second*testSlow)
	defer cancel()
	updates := make(chan func(), 16)
	fx := loadFixture(t)
	s := &Store{Machines: fx.Machines, Link: "live", PathOrigin: "http://192.168.1.10:8643", Workspace: &Workspace{}, src: &boardTestSource{}, ctx: ctx,
		update: func(fn func()) { updates <- fn }}
	tt := ui.NewTester(s.View, 1180, 760)
	for _, label := range []string{"More", "Connection"} {
		if err := tt.Click(label); err != nil {
			t.Fatal(err)
		}
	}
	// PathSheet: the path's own sentence (shared/path-badge.ts) and its round trip.
	if !tt.HasText("Direct over this Wi-Fi.") || !tt.HasText("Latency not measured yet.") {
		t.Fatalf("connection: %q", tt.Texts())
	}
	tt.Key(0, ui.KeyEscape)
	for _, label := range []string{"More", "Activity…"} {
		if err := tt.Click(label); err != nil {
			t.Fatal(err)
		}
	}
	for !tt.HasText("2 events") {
		select {
		case fn := <-updates:
			fn()
			tt.Frame()
		case <-ctx.Done():
			t.Fatalf("activity: %q", tt.Texts())
		}
	}
	// The LATENCY table (MetricsPanel.tsx): Booted's row, P50 800ms, P95 1.4s, P98 and MAX 1.5s.
	for _, want := range []string{"2 timed events", "Booted", "terminal.booted", "800ms", "1.4s", "1.5s", "Agents spawned"} {
		if !tt.HasText(want) {
			t.Fatalf("activity has no %q: %q", want, tt.Texts())
		}
	}
	// A range chip reads the log again over its span.
	if err := tt.Click("ALL"); err != nil {
		t.Fatal(err)
	}
	for s.metrics.rng != "all" || s.metrics.loading {
		select {
		case fn := <-updates:
			fn()
			tt.Frame()
		case <-ctx.Done():
			t.Fatalf("ALL: range %q, loading %v", s.metrics.rng, s.metrics.loading)
		}
	}
	if len(s.metrics.events) != 2 {
		t.Fatalf("ALL read %d events", len(s.metrics.events))
	}
	// ✕ closes it, and the panel's state goes with it.
	if err := tt.Click("Close"); err != nil {
		t.Fatal(err)
	}
	if s.inspector != nil || s.metrics != nil {
		t.Fatalf("still open after ✕")
	}
}
