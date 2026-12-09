package app

import (
	"fmt"
	"testing"

	"github.com/egoist/mygo/ui"
)

// ON A PHONE AN AGENT'S ARTIFACTS ARE A ROW UNDER ITS TRANSCRIPT (owner 12-09, S24 screenshot:
// the desk's 200-wide column at the right left the transcript one letter wide). On a desk they
// stay the column at the right.
func TestAnAgentsArtifactsAreARowOnAPhone(t *testing.T) {
	for _, size := range [][2]int{{1180, 760}, {390, 844}} {
		t.Run(fmt.Sprint(size[0]), func(t *testing.T) {
			s, settle := p6Store(t, StopAgents)
			ws := s.openWorkspace()
			if ws == nil {
				t.Fatal("no crew in the fixture")
			}
			var agent *FleetAgent
			for i := range ws.Agents {
				if len(s.artsOf(&ws.Agents[i])) > 0 {
					agent = &ws.Agents[i]
					break
				}
			}
			if agent == nil {
				t.Skip("no agent with artifacts in the fixture")
			}
			s.openFull(agent.ID)
			tt := ui.NewTester(s.View, size[0], size[1])
			tt.Frame()
			settle()
			tt.Frame()
			r, ok := tt.Find(agent.Name + "'s artifacts")
			if !ok {
				t.Fatalf("no artifacts for %s: %q", agent.Name, tt.Texts())
			}
			if size[0] < 700 {
				if r.W < float32(size[0])-60 || r.Y < float32(size[1])/2 {
					t.Fatalf("on a phone the artifacts are not a row under the transcript: %v", r)
				}
				return
			}
			if r.W > 260 || r.X < float32(size[0])/2 {
				t.Fatalf("on a desk the artifacts are not the column at the right: %v", r)
			}
		})
	}
}
