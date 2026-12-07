package app

import (
	"context"
	"encoding/json"
	"image"
	"testing"
	"time"

	"github.com/egoist/mygo/ui"
)

// p7TrustSource answers this Mac's proof as missing and holds a prove open.
type p7TrustSource struct{ p2DeskSource }

func (p7TrustSource) TrustState(context.Context) (json.RawMessage, error) {
	return json.RawMessage(`{"trusted":false}`), nil
}
func (p7TrustSource) ProveMachine(ctx context.Context) (bool, error) {
	<-ctx.Done()
	return false, ctx.Err()
}

// MachineTrustRow (ref-p7-shots.mjs · trust-row, trust-row-busy): the devices
// stop with the others online and unread; asked, then waiting on the browser.
func TestP7ParityTrustRow(t *testing.T) {
	s, settle := p6Store(t, StopDevices)
	s.src = p7TrustSource{s.src.(p2DeskSource)}
	for i := range s.Machines {
		if !s.Machines[i].Local {
			// As the reference patches it: its fleet and its gauges unread.
			s.Machines[i].Snapshot, s.Machines[i].Gauges = nil, nil
		}
	}
	tt := ui.NewTester(s.View, 1180, 760)
	tt.Frame()
	// The registry's answer lands through the store's updates.
	for deadline := time.Now().Add(5 * time.Second * testSlow); !s.m17.proof.known; {
		if time.Now().After(deadline) {
			t.Fatal("the proof's state never came")
		}
		time.Sleep(10 * time.Millisecond)
		settle()
		tt.Frame()
	}
	shot := func(name string, crop image.Rectangle) {
		tt.Frame()
		got := tt.Image()
		writePNG(t, "../parity/out/p7-"+name+".png", got)
		parityOnMac(t)
		want, err := readPNG("../parity/ref/p7-" + name + ".png")
		if err != nil {
			t.Fatal(err)
		}
		type sub interface {
			SubImage(image.Rectangle) image.Image
		}
		mean, off, _ := compare(got.SubImage(crop), want.(sub).SubImage(crop))
		t.Logf("%-16s %v mean |Δ| %.2f / 255, %.1f%% off", name, crop, mean, off*100)
		if mean > 4.5 || off > .06 {
			t.Errorf("%s drifted: mean %.2f, off %.1f%%", name, mean, off*100)
		}
	}
	shot("trust-row", image.Rect(250, 554, 930, 626))
	must(t, tt.Click(m17TrustButton))
	tt.Frame()
	if !s.m17.proof.busy {
		t.Fatal("the press did not ask for the proof")
	}
	shot("trust-row-busy", image.Rect(460, 587, 720, 626))
}
