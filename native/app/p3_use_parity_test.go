package app

import (
	"bytes"
	"context"
	"image"
	"image/color"
	"image/draw"
	"image/png"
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

// UseOverlay's bar (RemotePanel.tsx · RemoteBarView via UseOverlay's RemoteBar):
// a live picture, remote control on, nobody holding it — "View only" with
// Take control and End session. Data: ref-p3-shots.mjs · use-bar (the
// reference stands the overlay on #16161a, as the picture here is).
func TestP3ParityUseBar(t *testing.T) {
	s := p3Store(t, StopWorkspaces)
	s.src = p3HereSource{}
	s.ctx = context.Background()
	st := &useStatus{State: "live", Use: "computer", Input: true,
		Control: p3JSON[*cardControl](t, `{"switchOn":true,"until":null,"heldBy":null,"awake":false,"machine":"darwin"}`)}
	pic := image.NewRGBA(image.Rect(0, 0, 1180, 760))
	draw.Draw(pic, pic.Bounds(), image.NewUniform(color.RGBA{0x16, 0x16, 0x1a, 0xff}), image.Point{}, draw.Src)
	var b bytes.Buffer
	png.Encode(&b, pic)
	frame, err := ui.DecodeImage(b.Bytes())
	if err != nil {
		t.Fatal(err)
	}
	v := &castView{device: st, open: true, line: p3QuietLine{}, frame: frame, frameW: 1180, frameH: 760, w: 1180, h: 760}
	view := func(c *ui.Context) {
		s.useFrame(c, InkOf(s.Skin, false), "c1", v, 1180, 760, 0, func() {})
	}
	p3ShotOf(t, "use-bar", view, image.Rect(4, 4, 1176, 56), 4.5, .06)
}
