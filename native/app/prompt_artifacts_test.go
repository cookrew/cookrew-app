package app

import (
	"fmt"
	"reflect"
	"slices"
	"testing"
)

// The artifacts' owners are their wires' other ends, in the wires' order, whichever end the
// artifact is; one with no wire has an empty list, and terminals are not artifacts.
func TestPromptArtifactsReadTheWiresOnce(t *testing.T) {
	s := &Store{Workspace: &Workspace{
		Nodes: []Card{
			{ID: "t1", Kind: "terminal", Name: "Agent 1"},
			{ID: "n1", Kind: "note", Name: "Notes"},
			{ID: "b1", Kind: "browser", Name: "Docs"},
			{ID: "n2", Kind: "note", Name: "Alone"},
		},
	}}
	for _, w := range [][2]string{{"t2", "n1"}, {"n1", "t1"}, {"b1", "b1"}, {"t1", "b1"}, {"t3", "t1"}} {
		s.Workspace.Connections = append(s.Workspace.Connections, struct {
			A string `json:"a"`
			B string `json:"b"`
		}{w[0], w[1]})
	}
	want := []promptArtifact{
		{ID: "n1", Name: "Notes", Kind: "note", Owners: []string{"t2", "t1"}},
		{ID: "b1", Name: "Docs", Kind: "browser", Owners: []string{"b1", "t1"}},
		{ID: "n2", Name: "Alone", Kind: "note", Owners: []string{}},
	}
	if got := s.promptArtifacts(); !reflect.DeepEqual(got, want) {
		t.Fatalf("artifacts %+v, want %+v", got, want)
	}
	if got := (&Store{}).promptArtifacts(); got != nil {
		t.Fatalf("no workspace gave %+v", got)
	}
}

// promptArtifactsNested is the read as it was: every wire looked at for every card.
func promptArtifactsNested(s *Store) []promptArtifact {
	var out []promptArtifact
	for _, n := range s.Workspace.Nodes {
		if n.Kind != "note" && n.Kind != "browser" {
			continue
		}
		a := promptArtifact{ID: n.ID, Name: n.Name, Kind: n.Kind, Owners: []string{}}
		for _, cn := range s.Workspace.Connections {
			if cn.A == n.ID {
				a.Owners = append(a.Owners, cn.B)
			} else if cn.B == n.ID {
				a.Owners = append(a.Owners, cn.A)
			}
		}
		out = append(out, a)
	}
	return out
}

// largeWorkspaceStore is a workspace the size of the owner's: 540 artifacts, 120 agents, 350 wires.
func largeWorkspaceStore() *Store {
	ws := &Workspace{}
	for i := 0; i < 120; i++ {
		ws.Nodes = append(ws.Nodes, Card{ID: fmt.Sprintf("0199c3a2-7b1e-7000-8000-%012d", i), Kind: "terminal"})
	}
	for i := 0; i < 540; i++ {
		id := fmt.Sprintf("0199c3a2-7b1e-7000-9000-%012d", i)
		ws.Nodes = append(ws.Nodes, Card{ID: id, Kind: []string{"browser", "note"}[i%2]})
		if i < 350 {
			ws.Connections = append(ws.Connections, struct {
				A string `json:"a"`
				B string `json:"b"`
			}{ws.Nodes[(i*7)%120].ID, id})
		}
		if i%50 == 0 && i > 0 {
			ws.Connections = append(ws.Connections, struct {
				A string `json:"a"`
				B string `json:"b"`
			}{id, ws.Nodes[120+i-1].ID})
		}
	}
	return &Store{Workspace: ws}
}

// A large workspace reads as it did, and an owner added to one artifact's list stays out of the next's.
func TestPromptArtifactsOnALargeWorkspace(t *testing.T) {
	s := largeWorkspaceStore()
	got, want := s.promptArtifacts(), promptArtifactsNested(s)
	if !reflect.DeepEqual(got, want) {
		t.Fatal("the artifacts' owners differ from the nested read's")
	}
	next := slices.Clone(got[1].Owners)
	_ = append(got[0].Owners, "someone")
	if !slices.Equal(got[1].Owners, next) {
		t.Fatalf("adding to one artifact's owners changed the next's: %v, was %v", got[1].Owners, next)
	}
}

// BenchmarkPromptArtifacts is one read on a workspace the size of the owner's. It is asked
// for several times a frame.
func BenchmarkPromptArtifacts(b *testing.B) {
	s := largeWorkspaceStore()
	b.ReportAllocs()
	for b.Loop() {
		if len(s.promptArtifacts()) != 540 {
			b.Fatal("artifacts lost")
		}
	}
}

// BenchmarkPromptArtifactsNested is the same read as it was, for the comparison.
func BenchmarkPromptArtifactsNested(b *testing.B) {
	s := largeWorkspaceStore()
	b.ReportAllocs()
	for b.Loop() {
		if len(promptArtifactsNested(s)) != 540 {
			b.Fatal("artifacts lost")
		}
	}
}
