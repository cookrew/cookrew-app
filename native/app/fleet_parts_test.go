package app

import (
	"encoding/json"
	"fmt"
	"os"
	"reflect"
	"slices"
	"strings"
	"testing"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// The events as the machine sends them: tests/fleet-parts.test.ts holds its cut against the same file.
func fleetPartsFixture(t *testing.T) (whole *FleetSnapshot, first, rest FleetEvent) {
	t.Helper()
	raw, err := os.ReadFile("../../tests/fixtures/fleet-parts.json")
	if err != nil {
		t.Fatal(err)
	}
	var v struct {
		Whole *FleetSnapshot
		First *FleetSnapshot
		Rest  json.RawMessage
	}
	if err := json.Unmarshal(raw, &v); err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal(v.Rest, &rest); err != nil {
		t.Fatal(err)
	}
	rest.Type, rest.Rev, rest.Mark, rest.Tag = "rest", v.Whole.Rev, "run.41", "tag"
	return v.Whole, FleetEvent{Type: "snapshot", More: true, Snapshot: v.First}, rest
}

func TestAFleetInTwoPartsIsTheWholeFleet(t *testing.T) {
	whole, first, rest := fleetPartsFixture(t)
	s := &Store{}
	s.applyFleet(first)
	m := s.localMachine()
	if m.Snapshot == nil || len(m.Snapshot.Workspaces[0].Agents) != 5 || s.fleetMark != "" || s.fleetTag != "" || !s.fleetShort() {
		t.Fatalf("after the first part: %+v, mark %q", m.Snapshot, s.fleetMark)
	}
	if got := s.shelfTitleNow(0, 0); got != "SHELF · READING…" {
		t.Fatalf("the Shelf says %q", got)
	}
	s.applyFleet(rest)
	if !reflect.DeepEqual(m.Snapshot, whole) {
		t.Fatalf("not the fleet it was cut from:\n%+v\n%+v", m.Snapshot, whole)
	}
	if s.fleetMark != "run.41" || s.fleetTag != "tag" || s.fleetShort() || s.shelfTitleNow(3, 0) != "SHELF · 3 ARTIFACTS" {
		t.Fatalf("mark %q tag %q, short %v", s.fleetMark, s.fleetTag, s.fleetShort())
	}
	// The changes after it fold as they do on a snapshot.
	moved := whole.Workspaces[0].Agents[1]
	moved.Phase = "thinking"
	s.applyFleet(FleetEvent{Type: "agent", Rev: 42, WorkspaceID: "w1", Agent: &moved, Mark: "run.42"})
	if m.Snapshot.Rev != 42 || m.Snapshot.Workspaces[0].Agents[1].Phase != "thinking" || s.fleetGap {
		t.Fatalf("a change after the parts did not fold: rev %d", m.Snapshot.Rev)
	}
}

// A page that shows a fleet goes on showing all of it while the next one's parts come.
func TestAPageWithAFleetNeverShowsAFirstPart(t *testing.T) {
	whole, first, rest := fleetPartsFixture(t)
	s := &Store{}
	s.applyFleet(FleetEvent{Type: "snapshot", Snapshot: whole, Mark: "old.7"})
	s.applyFleet(first)
	if a := s.localMachine().Snapshot.Workspaces[0].Agents[1]; len(a.Attachments) != 2 || a.Reply == nil || s.fleetMark != "old.7" {
		t.Fatalf("the first part was drawn over a whole fleet: %+v, mark %q", a, s.fleetMark)
	}
	s.applyFleet(rest)
	if !reflect.DeepEqual(s.localMachine().Snapshot, whole) || s.fleetMark != "run.41" {
		t.Fatalf("mark %q", s.fleetMark)
	}
}

type resyncCount struct {
	source.Source
	n int
}

func (r *resyncCount) ResyncFleet() { r.n++ }

// Parts that do not belong together, or a line that broke between them, start the feed over.
func TestPartsThatDoNotFitStartTheFleetOver(t *testing.T) {
	for name, spoil := range map[string]func(first, rest *FleetEvent) []FleetEvent{
		"of two revisions": func(first, rest *FleetEvent) []FleetEvent { rest.Rev++; return []FleetEvent{*first, *rest} },
		"a workspace short": func(first, rest *FleetEvent) []FleetEvent {
			rest.Workspaces = rest.Workspaces[:1]
			return []FleetEvent{*first, *rest}
		},
		"an agent short": func(first, rest *FleetEvent) []FleetEvent {
			rest.Workspaces[0].Agents = rest.Workspaces[0].Agents[:4]
			return []FleetEvent{*first, *rest}
		},
		"with no first part": func(_, rest *FleetEvent) []FleetEvent { return []FleetEvent{*rest} },
		"with a change between": func(first, _ *FleetEvent) []FleetEvent {
			return []FleetEvent{*first, {Type: "focus", Rev: 42, WorkspaceID: "w2"}}
		},
	} {
		t.Run(name, func(t *testing.T) {
			whole, first, rest := fleetPartsFixture(t)
			src := &resyncCount{}
			s := &Store{src: src}
			for _, e := range spoil(&first, &rest) {
				s.applyFleet(e)
			}
			if src.n != 1 || s.fleetMark != "" {
				t.Fatalf("started over %d times, mark %q", src.n, s.fleetMark)
			}
			if name != "with no first part" && !s.fleetShort() {
				t.Fatal("what is drawn lacks its rest, and does not say so")
			}
			_, first, rest = fleetPartsFixture(t)
			s.applyFleet(first)
			s.applyFleet(rest)
			if !reflect.DeepEqual(s.localMachine().Snapshot, whole) || s.fleetGap {
				t.Fatal("the fleet after it is not whole")
			}
			if s.fleetShort() {
				t.Fatal("the whole fleet says it is short")
			}
		})
	}
}

// inTwo cuts a fleet as the machine does.
func inTwo(t *testing.T, whole *FleetSnapshot) (first, rest FleetEvent) {
	t.Helper()
	cut := *whole
	cut.Workspaces = slices.Clone(whole.Workspaces)
	var left []fleetRest
	for i := range cut.Workspaces {
		ws := &cut.Workspaces[i]
		l := fleetRest{Loose: ws.Loose}
		ws.Loose, ws.Agents = nil, slices.Clone(ws.Agents)
		for j := range ws.Agents {
			a := &ws.Agents[j]
			var words = l.Agents
			words = append(words, struct {
				Attachments []FleetAttachment `json:"attachments"`
				Said        string            `json:"said"`
				Reply       *string           `json:"reply"`
				Task        *string           `json:"task"`
				Status      *string           `json:"status"`
			}{})
			if a.Phase == "offline" && a.LastReply != nil && (a.LastReply.Seen || a.LastReply.EndedAt == nil) {
				w := &words[j]
				w.Attachments, w.Said, w.Reply, w.Task, w.Status = a.Attachments, a.Said, a.Reply, a.Task, a.Status
				a.Attachments, a.Said, a.Reply, a.Task, a.Status = nil, "", nil, nil, nil
			}
			l.Agents = words
		}
		left = append(left, l)
	}
	return FleetEvent{Type: "snapshot", More: true, Snapshot: &cut}, FleetEvent{Type: "rest", Rev: whole.Rev, Workspaces: left}
}

// On every way in: the feed of a first part is the feed of the whole fleet, every agent is on the Bench in its order, and
// with the rest the whole page is as it was.
func TestAFirstPartShowsTheWholeFeedOnEverySource(t *testing.T) {
	asShipped(t)
	for _, width := range []int{390, firstWindowW} {
		onEverySource(t, width, func(t *testing.T, sw *sourceWorld) {
			s, tt := sw.s, sw.tt
			m := s.localMachine()
			seen := FleetLastReply{Seen: true}
			ws := s.openWorkspace()
			for i := range ws.Agents {
				if a := &ws.Agents[i]; a.Phase == "idle" || a.Phase == "offline" {
					a.Phase, a.LastReply = "offline", &seen
				}
			}
			// An artifact of nobody's, and one of an agent at rest: what a first part leaves out.
			ws.Loose = append(ws.Loose, FleetAttachment{ID: "zz-loose", Kind: "note", Title: "Loose note"})
			held := false
			for i := range ws.Agents {
				if a := &ws.Agents[i]; a.Phase == "offline" && !held {
					held = true
					a.Attachments = append(slices.Clone(a.Attachments), FleetAttachment{ID: "zz-held", Kind: "note", Title: "Held note"})
				}
			}
			if !held {
				t.Fatal("nobody rests in this world")
			}
			sw.settle()
			whole := *m.Snapshot
			before, lanes := tt.Texts(), s.chatStations(s.openWorkspace())
			ids := func(xs []FleetAgent) (out []string) {
				for _, a := range xs {
					out = append(out, a.ID)
				}
				return out
			}
			feed, bench := ids(lanes.feed), ids(s.benchOf(lanes))
			first, rest := inTwo(t, &whole)
			m.Snapshot = nil
			s.applyFleet(first)
			sw.settle()
			lanes = s.chatStations(s.openWorkspace())
			if got := ids(lanes.feed); !slices.Equal(got, feed) || len(feed) == 0 {
				t.Fatalf("the feed of the first part: %v, want %v", got, feed)
			}
			if got := ids(s.benchOf(lanes)); !slices.Equal(got, bench) || len(bench) < 2 {
				t.Fatalf("the Bench of the first part: %v, want %v", got, bench)
			}
			if width != 390 && !strings.Contains(strings.Join(tt.Texts(), "\n"), "SHELF · READING…") {
				t.Fatalf("the Shelf does not say it is coming: %q", tt.Texts())
			}
			s.applyFleet(rest)
			sw.settle()
			if after := tt.Texts(); !slices.Equal(after, before) {
				t.Fatalf("the page is another:\n%q\n%q", after, before)
			}
			// An artifact opened before the fleet came (a route's, a notification's) stays open through both parts.
			for _, id := range []string{"zz-loose", "zz-held"} {
				open := func() {
					s.openItem("")
					m.Snapshot = nil
					s.openItem(id)
					sw.settle()
				}
				open()
				s.applyFleet(FleetEvent{Type: "snapshot", Snapshot: &whole})
				sw.settle()
				before := tt.Texts()
				open()
				first, rest := inTwo(t, &whole)
				s.applyFleet(first)
				sw.settle()
				shot(t, tt, fmt.Sprintf("open-item-first-part-%d-%s.png", width, strings.ReplaceAll(sw.kind, " ", "-")))
				for _, x := range tt.Texts() {
					if sw.nested() && width != 390 {
						break // the window's own page stands under this one, its Shelf counted
					}
					if strings.HasSuffix(x, " ARTIFACTS") || strings.HasSuffix(x, " ARTIFACT") {
						t.Fatalf("%s: a first part counts what it does not have: %q", id, x)
					}
				}
				if s.item != id || !tt.HasText("Reading the artifact…") {
					t.Fatalf("%s: after the first part %q is open: %q", id, s.item, tt.Texts())
				}
				s.applyFleet(rest)
				sw.settle()
				if after := tt.Texts(); s.item != id || !slices.Equal(after, before) {
					t.Fatalf("%s: after the rest %q is open:\n%q\n%q", id, s.item, after, before)
				}
				if id != "zz-loose" || width != 390 {
					continue // once is enough of what follows
				}
				// One that is in neither part is gone, once both are here; and the person can leave it before.
				s.openItem("")
				m.Snapshot = nil
				s.openItem("zz-nowhere")
				s.applyFleet(first)
				sw.settle()
				if s.item == "" {
					t.Fatal("closed before the rest could say it is gone")
				}
				s.applyFleet(rest)
				sw.settle()
				if s.item != "" {
					t.Fatalf("%q stays open, and nobody has it", s.item)
				}
				open()
				s.applyFleet(first)
				sw.settle()
				tt.Key(0, ui.KeyEscape)
				sw.settle()
				if s.item != "" {
					t.Fatal("no way back while it reads")
				}
				s.applyFleet(rest)
				sw.settle()
			}
		})
	}
}

// A workspace's tile says that its artifacts are on their way, not that it has none, nor how many it has.
func TestATileOfAFirstPartDoesNotSayItHasNoArtifacts(t *testing.T) {
	s, tt, settle := chatFullWorld(t, 1280)
	m := s.localMachine()
	ws := s.openWorkspace()
	seen := FleetLastReply{Seen: true}
	for i := range ws.Agents {
		ws.Agents[i].Phase, ws.Agents[i].LastReply = "offline", &seen
	}
	ws.Newest = nil
	s.goStop(StopWorkspaces)
	settle()
	before := strings.Join(tt.Texts(), "\n")
	none := strings.Count(before, "no artifacts")
	whole := *m.Snapshot
	first, rest := inTwo(t, &whole)
	m.Snapshot = nil
	s.applyFleet(first)
	settle()
	if got := strings.Join(tt.Texts(), "\n"); !strings.Contains(got, "reading…") || strings.Count(got, "no artifacts") != none {
		t.Fatalf("%q", tt.Texts())
	}
	s.applyFleet(rest)
	settle()
	if got := strings.Join(tt.Texts(), "\n"); got != before {
		t.Fatalf("the page is another:\n%q\n%q", got, before)
	}
}
