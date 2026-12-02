package app

import (
	"bytes"
	"context"
	"image/png"
	"testing"

	"github.com/cookrew/cookrew-app/native/core/console"
	"github.com/cookrew/cookrew-app/native/core/console/consoletest"
	"github.com/egoist/mygo/ui"
)

// The page a browser at /pair is shown is the one main.go mounts — ConsoleApp.View —
// not PairView called by hand. With Pairing set before Run (as console_web.go sets
// it), Run boots only the session, and View has to draw the pair page; before this,
// it drew the runtime's "starting" splash forever (found by the Wasm console preview).
func TestP3ConsoleViewAtPairIsThePairPage(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	reg := consoletest.NewRegistry(t)
	c := console.New(console.Platform{
		Config: console.Config{APIOrigin: reg.URL(), AuthOrigin: reg.AuthOrigin},
		Kept:   &console.MemKV{}, Pending: &console.MemKV{}, Devices: &console.MemDevices{},
		UserAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Safari/604.1",
		Navigate:  func(string) {},
		Router:    console.NewMemRouter(console.DevicesRoute), RetryEvery: 100000000000,
	})
	a := NewConsoleApp(c)
	a.Pairing = true
	a.Run(ctx, func(func()) {})
	enc := func(f func(*ui.Context)) []byte {
		ui.Render(f, 1180, 760, 1)
		var b bytes.Buffer
		png.Encode(&b, ui.Render(f, 1180, 760, 1))
		return b.Bytes()
	}
	mounted, pair := enc(a.View), enc(a.PairView)
	if !bytes.Equal(mounted, pair) {
		t.Fatal("at /pair the mounted view is not the pair page")
	}
	if view, _ := c.Runtime.State(); view.Kind != "starting" {
		t.Fatalf("the pair page booted the console's runtime (%s)", view.Kind)
	}
	a.Pairing = false
	if bytes.Equal(enc(a.View), pair) {
		t.Fatal("the check cannot tell the pair page from the console's own")
	}
}
