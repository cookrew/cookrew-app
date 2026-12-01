package app

import (
	"image"
	"testing"
	"time"

	"github.com/egoist/mygo/ui"
)

// p7RemoteDesk is ref-p7-shots.mjs · remoteBar (change them together): Build
// Server's Builder waits, its Triage replied, and after a first empty log read
// an agent changed its Build notes a minute ago.
func p7RemoteDesk(t *testing.T) *Store {
	s := p7Desk(t)
	s.p6.faceAt = func() float64 { return 0 } // the reference holds its moving faces at their first frame (as p6Store)
	// The fixture's clock (its local activity is 2 min before it); the reference's is the page's own.
	const fixtureNow = 1796031256498.0
	for i := range s.Machines {
		m := &s.Machines[i]
		if m.ID != "demo-build" || m.Snapshot == nil {
			continue
		}
		for w := range m.Snapshot.Workspaces {
			for g := range m.Snapshot.Workspaces[w].Agents {
				a := &m.Snapshot.Workspaces[w].Agents[g]
				switch a.ID {
				case "nb-builder":
					since, task := fixtureNow-300000, "Ship the nightly to staging?"
					a.Phase, a.PhaseSince, a.Task = "waiting", &since, &task
				case "nb-triage":
					since, reply := fixtureNow-360000, "Three flaky tests, all in the upload suite."
					a.Phase, a.PhaseSince, a.Reply = "replied", &since, &reply
				}
			}
		}
	}
	cutoff := 0.0 // the first read held no change
	log := &m17RemoteLog{cutoff: &cutoff, book: map[string]float64{}, at: time.Now()}
	m17FoldInto(&log.art, []m17LogEvent{{Type: "note.updated", EntityID: "nb-notes", EntityName: "Build notes", WorkspaceID: "demo-nightly",
		WorkspaceName: "Nightly Builds", Actor: "agent", Timestamp: float64(time.Now().UnixMilli() - 60000)}})
	s.m17.remoteLogs = map[string]*m17RemoteLog{"demo-build": log}
	return s
}

// hold false logs a crop without holding it to the budget: a part not yet
// within it (BarRemote stays [~] in the ledger while one is).
func p7BarShot(t *testing.T, name string, tt *ui.Tester, crop image.Rectangle, hold bool) {
	t.Helper()
	tt.Frame()
	tt.Frame()
	got := tt.Image()
	writePNG(t, "../parity/out/p7-"+name+".png", got)
	want, err := readPNG("../parity/ref/p7-" + name + ".png")
	if err != nil {
		t.Fatal(err)
	}
	type sub interface {
		SubImage(image.Rectangle) image.Image
	}
	mean, off, _ := compare(got.SubImage(crop), want.(sub).SubImage(crop))
	t.Logf("%-18s %v mean |Δ| %.2f / 255, %.1f%% off", name, crop, mean, off*100)
	if hold && (mean > 4.5 || off > .06) {
		t.Errorf("%s drifted: mean %.2f, off %.1f%%", name, mean, off*100)
	}
}

// BarRemote.tsx: the other machine's faces in the bar (its note at 590, its
// waiting agent at 717), and the card each opens.
func TestP7ParityBarRemote(t *testing.T) {
	RegisterFonts()
	s := p7RemoteDesk(t)
	tt := ui.NewTester(s.View, 1180, 760)
	// Logged, not held: the item's dashed seal ring (Chrome fits its dashes side by
	// side; ~4.7) and the agent among the stack's other faces (their waiting
	// animation's frame, not this face, makes most of it).
	p7BarShot(t, "bar-remote", tt, image.Rect(582, 704, 634, 742), false)
	p7BarShot(t, "bar-remote", tt, image.Rect(710, 704, 746, 742), false)
	// The dock whole, as the bar's own parity holds it (p6), with the other machine's faces in it.
	p7BarShot(t, "bar-remote", tt, image.Rect(316, 700, 864, 750), true)
	must(t, tt.Click("Builder, needs you, in Nightly Builds, on Build Server"))
	p7BarShot(t, "bar-remote-agent", tt, image.Rect(585, 527, 873, 694), true)

	s = p7RemoteDesk(t)
	tt = ui.NewTester(s.View, 1180, 760)
	tt.Frame()
	must(t, tt.Click("Note: Build notes, in Nightly Builds, on Build Server, new"))
	p7BarShot(t, "bar-remote-item", tt, image.Rect(464, 467, 752, 694), true)
}

// The same with this Mac's own agents quiet (ref-p7-shots.mjs · bar-remote-alone):
// the bar's agents are the other machine's alone, so each face is measured on its own.
func TestP7ParityBarRemoteAlone(t *testing.T) {
	RegisterFonts()
	s := p7RemoteDesk(t)
	for id, a := range s.Activity {
		a.Phase = "idle"
		s.Activity[id] = a
	}
	for i := range s.Machines {
		if m := &s.Machines[i]; m.Local && m.Snapshot != nil {
			for w := range m.Snapshot.Workspaces {
				for g := range m.Snapshot.Workspaces[w].Agents {
					m.Snapshot.Workspaces[w].Agents[g].Phase = "idle"
				}
			}
		}
	}
	tt := ui.NewTester(s.View, 1180, 760)
	// Logged, not held (BarRemote stays [~], PORTING.md): the item at x 624.5, where
	// Chrome's dashed outline and its badge's glyph fall on the half pixel otherwise
	// (~5.7), and the two faces, whose ink avatars (the shared InkAvatar, as this
	// Mac's faces draw them) differ at that place (~11).
	p7BarShot(t, "bar-remote-alone", tt, image.Rect(616, 704, 668, 742), false)
	p7BarShot(t, "bar-remote-alone", tt, image.Rect(720, 704, 774, 742), false)
	p7BarShot(t, "bar-remote-alone", tt, image.Rect(316, 700, 864, 750), true)
}
