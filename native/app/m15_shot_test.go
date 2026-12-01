package app

import (
	"encoding/json"
	"os"
	"testing"

	"github.com/egoist/mygo/ui"
)

// TestM15Shots writes one frame of the walk for the eye: the crew coming out
// of the machine's fan, and the dive from every machine into one's screen.
func TestM15Shots(t *testing.T) {
	if os.Getenv("M15_SHOTS") == "" {
		t.Skip("set M15_SHOTS=1 to write the walk's frames to /tmp")
	}
	fx := loadFixture(t)
	for _, v := range []float64{-2, -1.7, -1.3, -0.6, 0.2, 0.7, 1} {
		s := &Store{Machines: fx.Machines, Skin: "ink", stop: StopAgents, src: parityDeskSource{}}
		var canvas Workspace
		json.Unmarshal(fx.Canvas, &canvas)
		s.Workspace = &canvas
		s.m15Aim()
		s.m15.freeze = true
		s.m15.m.Dir, s.m15.m.V = "agents", v
		s.m15Move(1180, 760, false)
		writePNG(t, "/tmp/m15f-"+jsNumber(v)+".png", ui.Render(s.View, 1180, 760, 1))
	}
}
