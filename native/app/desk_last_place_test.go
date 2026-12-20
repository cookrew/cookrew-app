package app

import (
	"encoding/json"
	"testing"
	"time"
)

func keptPlace(t *testing.T, kept keptMap) deskPlace {
	t.Helper()
	var p deskPlace
	if raw, ok := kept[deskPlaceKey]; ok {
		if err := json.Unmarshal([]byte(raw), &p); err != nil {
			t.Fatal(err)
		}
	}
	return p
}

// Launched where it was left (owner 12-20, L441): into the kept machine, at the kept
// workspace there; leaving it keeps this machine as the place.
func TestDeskReturnsToTheKeptPlace(t *testing.T) {
	s, _, view, wait, other := guestFlow(t, "K-other", nil)
	far := loadFixture(t).Machines[0].Snapshot.Workspaces[1].ID // Docs Site, not the far machine's active one
	kept := keptMap{}
	raw, _ := json.Marshal(deskPlace{Machine: other.ID, Workspace: far})
	kept[deskPlaceKey] = string(raw)
	s.Kept = kept
	view.Frame()
	wait("into the kept machine, at its workspace", func() bool {
		g := s.p6.guest
		if g == nil || g.state != "open" || g.st.pending {
			return false
		}
		ws := g.st.openWorkspace()
		return ws != nil && ws.ID == far
	})
	if p := keptPlace(t, kept); p.Machine != other.ID || p.Workspace != far {
		t.Fatalf("kept %+v", p)
	}
	s.leaveMachine()
	wait("this machine kept", func() bool { return keptPlace(t, kept).Machine == "" && keptPlace(t, kept).Workspace != "" })
}

// A kept machine not online is not waited on for ever, and nothing is said; the window stays here.
func TestDeskLeavesAnOfflinePlaceAlone(t *testing.T) {
	was := deskPlaceWait
	deskPlaceWait = 50 * time.Millisecond
	t.Cleanup(func() { deskPlaceWait = was })
	s, _, view, wait, other := guestFlow(t, "K-other", nil)
	other.Online = false
	kept := keptMap{}
	raw, _ := json.Marshal(deskPlace{Machine: other.ID, Workspace: "w"})
	kept[deskPlaceKey] = string(raw)
	s.Kept = kept
	view.Frame()
	if keptPlace(t, kept).Machine != other.ID {
		t.Fatal("the kept place was written over before the launch's return was decided")
	}
	time.Sleep(80 * time.Millisecond)
	wait("decided, this machine kept", func() bool { return s.deskPlace.decided && keptPlace(t, kept).Machine == "" })
	if s.p6.guest != nil || s.p6.visits != 0 || s.p6.left != "" {
		t.Fatalf("went somewhere or said something: %v %q", s.p6.guest != nil, s.p6.left)
	}
}

// Entered by the launch and refused (no key in time), it leaves with no sentence.
func TestDeskReturnFailsQuietly(t *testing.T) {
	shortKeyWait(t)
	s, _, view, wait, other := guestFlow(t, "", nil)
	kept := keptMap{}
	raw, _ := json.Marshal(deskPlace{Machine: other.ID})
	kept[deskPlaceKey] = string(raw)
	s.Kept = kept
	view.Frame()
	wait("entered", func() bool { return s.p6.visits == 1 })
	wait("left", func() bool { return s.p6.guest == nil })
	if s.p6.left != "" || view.HasText("can’t be opened yet") {
		t.Fatalf("said %q", s.p6.left)
	}
}
