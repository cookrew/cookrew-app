package app

import (
	"sort"
	"testing"
)

func phoneFace(id, name, phase string, since float64) p6Face {
	return p6Face{a: FleetAgent{ID: id, Name: name, Phase: phase, PhaseSince: &since}}
}

func noteIDs(ns []phoneNote) []string {
	out := []string{}
	for _, n := range ns {
		out = append(out, n.ID)
	}
	sort.Strings(out)
	return out
}

func TestPhoneNotesOfSaysTheDesksWords(t *testing.T) {
	away := phoneFace("a1", "Sous", "waiting", 1)
	away.where = "Cookrew Dev"
	since := 5.0
	remote := p6Face{remote: &m17RemoteAgent{m17RemotePlace: m17RemotePlace{MachineID: "m2", MachineName: "Studio", WorkspaceName: "Site"}, AgentID: "b", Name: "Codex", Why: "reply", Since: &since}}
	got := phoneNotesOf([]p6Face{away, phoneFace("a2", "Pi", "replied", 2), remote})
	want := []phoneNote{
		{ID: "agent:a1", Title: "Sous needs you", Body: "in Cookrew Dev"},
		{ID: "agent:a2", Title: "Pi replied", Body: ""},
		{ID: "agent:m2/b", Title: "Codex replied", Body: "in Site on Studio"},
	}
	for i, w := range want {
		if got[i].ID != w.ID || got[i].Title != w.Title || got[i].Body != w.Body {
			t.Fatalf("note %d = %+v, want %+v", i, got[i], w)
		}
	}
}

func TestPhoneNotesStepTellsOnlyNewsOutOfSight(t *testing.T) {
	waits := phoneNotesOf([]p6Face{phoneFace("a1", "Sous", "waiting", 1)})

	// The first look tells nothing: what already waited is in the capsule.
	show, closing, told := phoneNotesStep(nil, nil, waits, true, false)
	if len(show) != 0 || len(closing) != 0 {
		t.Fatalf("first look showed %v closed %v", show, closing)
	}

	// A new agent out of sight is told; the one already told is not told again.
	both := phoneNotesOf([]p6Face{phoneFace("a1", "Sous", "waiting", 1), phoneFace("a2", "Pi", "replied", 2)})
	show, _, told = phoneNotesStep(told, map[string]bool{}, both, false, false)
	if got := noteIDs(show); len(got) != 1 || got[0] != "agent:a2" {
		t.Fatalf("showed %v, want only agent:a2", got)
	}

	// The same agent with a new reply is news again; one no longer wanting you comes down.
	again := phoneNotesOf([]p6Face{phoneFace("a2", "Pi", "replied", 9)})
	show, closing, told = phoneNotesStep(told, map[string]bool{"agent:a1": true, "agent:a2": true}, again, false, false)
	if got := noteIDs(show); len(got) != 1 || got[0] != "agent:a2" {
		t.Fatalf("showed %v, want agent:a2 again", got)
	}
	if len(closing) != 1 || closing[0] != "agent:a1" {
		t.Fatalf("closed %v, want agent:a1", closing)
	}

	// Coming to the front shows nothing, even news, and every standing one comes down.
	news := phoneNotesOf([]p6Face{phoneFace("a2", "Pi", "replied", 9), phoneFace("a3", "Amp", "waiting", 3)})
	show, closing, _ = phoneNotesStep(told, map[string]bool{"agent:a2": true}, news, false, true)
	if len(show) != 0 || len(closing) != 1 || closing[0] != "agent:a2" {
		t.Fatalf("arriving showed %v closed %v", show, closing)
	}
}

func TestPhoneIsToldOfEachArtifactOnce(t *testing.T) {
	d := dockPendingData{items: []m17Artifact{{ID: "i1", Kind: "note", Title: "Plan", WorkspaceName: "Site", At: 5}}}
	show, _, told := phoneNotesStep(map[string]string{}, nil, phoneItemNotes(d), false, false)
	if len(show) != 1 || show[0].Title != "Note changed: Plan" || show[0].Body != "in Site" {
		t.Fatalf("showed %+v", show)
	}
	d.items[0].At = 9
	if show, _, _ = phoneNotesStep(told, nil, phoneItemNotes(d), false, false); len(show) != 0 {
		t.Fatalf("the same row was told again: %+v", show)
	}
	if _, closing, _ := phoneNotesStep(told, map[string]bool{"item:i1": true}, nil, false, false); len(closing) != 1 {
		t.Fatalf("closed %v", closing)
	}
}
