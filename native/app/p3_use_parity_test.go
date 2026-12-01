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

// p3BarCast is a computer card with a #16161a picture of the given size,
// remote control on and unheld; open says whether frames are arriving.
func p3BarCast(t *testing.T, fw, fh int, open bool) *castView {
	t.Helper()
	st := &useStatus{State: "live", Use: "computer", Input: true,
		Control: p3JSON[*cardControl](t, `{"switchOn":true,"until":null,"heldBy":null,"awake":false,"machine":"darwin"}`)}
	pic := image.NewRGBA(image.Rect(0, 0, fw, fh))
	draw.Draw(pic, pic.Bounds(), image.NewUniform(color.RGBA{0x16, 0x16, 0x1a, 0xff}), image.Point{}, draw.Src)
	var b bytes.Buffer
	png.Encode(&b, pic)
	frame, err := ui.DecodeImage(b.Bytes())
	if err != nil {
		t.Fatal(err)
	}
	return &castView{device: st, open: open, line: p3QuietLine{}, frame: frame, frameW: float32(fw), frameH: float32(fh), w: fw, h: fh}
}

// UseOverlay's bar as a pill down the right (remote-layout.ts gives a tall
// picture the 64 column). Data: ref-p3-shots.mjs · use-pill; the crop is the band.
func TestP3ParityUsePill(t *testing.T) {
	s := p3Store(t, StopWorkspaces)
	s.src = p3HereSource{}
	s.ctx = context.Background()
	v := p3BarCast(t, 400, 1400, true)
	view := func(c *ui.Context) {
		ui.Box(c).Size(1180, 760).Background(ui.Hex("#16161a")).Children(func() {
			s.useFrame(c, InkOf(s.Skin, false), "c1", v, 1180, 760, 0, func() {})
		})
	}
	p3ShotOf(t, "use-pill", view, image.Rect(1116, 0, 1180, 130), 4.5, .06)
}

// UseOverlay with an old picture: .rp-stale dims it, the bar says it waits for
// a frame. Data: ref-p3-shots.mjs · use-stale.
func TestP3ParityUseStale(t *testing.T) {
	s := p3Store(t, StopWorkspaces)
	s.src = p3HereSource{}
	s.ctx = context.Background()
	v := p3BarCast(t, 1180, 760, false)
	view := func(c *ui.Context) {
		ui.Box(c).Size(1180, 760).Background(ui.Hex("#16161a")).Children(func() {
			s.useFrame(c, InkOf(s.Skin, false), "c1", v, 1180, 760, 0, func() {})
		})
	}
	p3ShotOf(t, "use-stale", view, image.Rect(0, 0, 1180, 760), 4.5, .06)
}

// p3PictureCast is a cast showing a #16161a picture with the given status: the
// ground the references stand UseOverlay on (their own, not the frame's
// placeholder, which belongs to MobileBrowserFrame).
func p3PictureCast(t *testing.T, st *useStatus) *castView {
	t.Helper()
	v := p3BarCast(t, 1180, 760, true)
	v.device = st
	return v
}

// UseOverlay's device line (.use-device): an offline card's sentence, a rust
// pill top centre. Data: ref-p3-shots.mjs · use-line.
func TestP3ParityUseLine(t *testing.T) {
	s := p3Store(t, StopWorkspaces)
	s.src = p3HereSource{}
	s.ctx = context.Background()
	msg := "Screen Recording is off"
	st := &useStatus{State: "offline", Message: &msg, Use: "computer"}
	view := func(c *ui.Context) {
		ui.Box(c).Size(1180, 760).Background(ui.Hex("#16161a")).Children(func() {
			s.useFrame(c, InkOf(s.Skin, false), "c1", p3PictureCast(t, st), 1180, 760, 0, func() {})
		})
	}
	// The pill's own box.
	p3ShotOf(t, "use-line", view, image.Rect(517, 10, 663, 33), 4.5, .06)
}

// UseOverlay's gone offer (.use-offer): the card's window closed — Show the
// screen / Pick another window, centred. Data: ref-p3-shots.mjs · use-gone.
func TestP3ParityUseGone(t *testing.T) {
	s := p3Store(t, StopWorkspaces)
	s.src = p3HereSource{}
	s.ctx = context.Background()
	st := &useStatus{State: "offline", Use: "computer", Gone: "window"}
	view := func(c *ui.Context) {
		ui.Box(c).Size(1180, 760).Background(ui.Hex("#16161a")).Children(func() {
			s.useFrame(c, InkOf(s.Skin, false), "c1", p3PictureCast(t, st), 1180, 760, 0, func() {})
		})
	}
	// The offer row's own box (.use-offer, 420×36 centred).
	p3ShotOf(t, "use-gone", view, image.Rect(380, 362, 800, 398), 4.5, .06)
}
