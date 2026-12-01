package app

import (
	"context"
	"image"
	"testing"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// p3QuietLine takes what a view tells its page and drops it.
type p3QuietLine struct{}

func (p3QuietLine) Send(map[string]any) {}
func (p3QuietLine) Close()              {}

// UseOverlay's cover (use/UseOverlay.tsx · RemoteCover): this Mac is locked
// and no picture has arrived, so .rp-cover stands over the frame with the
// panel and a plain "End session". Data: ref-p3-shots.mjs · use-cover.
func TestP3ParityUseCover(t *testing.T) {
	s := p3Store(t, StopWorkspaces)
	s.src = p3HereSource{}
	s.ctx = context.Background()
	locked := p3JSON[source.RemoteState](t, `{"id":"locked","platform":"darwin",
		"build":{"settingsName":"Cookrew","sourceBuild":false,"restart":"self","agents":"keep"},
		"then":null,"detail":null,"lastSeenAt":null,"until":null,"waiting":false}`)
	st := &useStatus{State: "live", Use: "computer", Input: true, Remote: &locked}
	view := func(c *ui.Context) {
		s.useFrame(c, InkOf(s.Skin, false), "c1", &castView{device: st, open: true, line: p3QuietLine{}}, 1180, 760, 0, func() {})
	}
	p3ShotOf(t, "use-cover", view, image.Rect(150, 290, 1030, 480), 4.5, .06)
}
