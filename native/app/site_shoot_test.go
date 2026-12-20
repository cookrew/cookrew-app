package app

import (
	"bytes"
	"context"
	"encoding/json"
	"image/png"
	"os"
	"path/filepath"
	"testing"

	"github.com/cookrew/cookrew-app/native/core/source"
)

// TestSiteShoot renders the website stills with the same demo crew and native view as the film.
// FILM_SHOOT=<dir> go test ./app -run '^TestSiteShoot$' -count=1
// The directory must contain desktop and phone browser captures of the demo release-notes page.
func TestSiteShoot(t *testing.T) {
	dir := os.Getenv("FILM_SHOOT")
	if dir == "" {
		t.Skip("set FILM_SHOOT to the stills directory")
	}
	t.Run("desktop", func(t *testing.T) {
		d := siteOpen(t, 1200, 750, 2, filepath.Join(dir, "release-notes.png"))
		s := d.s
		s.dockOpen()
		d.sitePair("workspaces")
		s.dockDismiss()
		s.openRoom()
		d.sitePair("docs-crew")
		s.dockDismiss()
		s.adock.hidden = true
		s.openBoard()
		s.board.query = "release"
		d.sitePair("board")
		s.closeBoard()
		s.openRouting()
		d.pump("routing", func() bool { return s.routing.state != nil })
		d.sitePair("routing")
		s.routing.open = false
		s.openItem("rr-note")
		d.sitePair("artifacts")
		s.openItem("")
		d.siteBrowser("browser-card")
	})
	t.Run("phone", func(t *testing.T) {
		d := siteOpen(t, 390, 760, 3, filepath.Join(dir, "release-notes-phone.png"))
		s := d.s
		s.dockOpen()
		d.sitePair("phone-workspaces")
		s.dockDismiss()
		s.showShelf()
		d.sitePair("ops-cards")
		s.chatSheet = ""
		s.openItem("rr-note")
		d.sitePair("artifacts-phone")
		s.openItem("")
		d.siteBrowser("browser-card-phone")
	})
}

func (d *filmDirector) siteBrowser(name string) {
	d.s.openItem("rr-browser")
	d.step()
	d.pump("the release-notes picture", func() bool { return d.s.cast != nil && d.s.cast.frame != nil })
	d.sitePair(name)
}

func siteOpen(t *testing.T, width, height int, scale float32, pageFile string) *filmDirector {
	t.Helper()
	page, err := os.ReadFile(pageFile)
	if err != nil {
		t.Fatal(err)
	}
	size, err := png.DecodeConfig(bytes.NewReader(page))
	if err != nil {
		t.Fatal(err)
	}
	wasDock := agentsDockOn
	agentsDockOn = true
	t.Cleanup(func() { agentsDockOn = wasDock })
	d := filmOpen(t, "site", width, height, scale, 0)
	d.s.src = &siteStillsSource{filmSource: d.src, page: page, width: float64(size.Width), height: float64(size.Height)}
	d.s.SchemeAuto = true
	d.pointAt(float32(width-24), 24)
	d.status("rr-checker", "Checking links…", "Browser open notes.example/release-notes.html")
	d.replied("rr-planner", "The release plan is ready. I put the remaining checks in release-checklist.")
	d.asks("rr-reviewer", filmReviewerMenu)
	atRest(t, d.s, d.tt)
	return d
}

func (d *filmDirector) sitePair(name string) {
	for _, dark := range []bool{false, true} {
		d.tt.SetDark(dark)
		d.until(d.now + 0.4)
		file := "demo-" + name
		if dark {
			file += "-night"
		}
		d.write(file+".jpg", d.tt.Image())
	}
	d.tt.SetDark(false)
}

type siteStillsSource struct {
	*filmSource
	page          []byte
	width, height float64
}

func (s *siteStillsSource) OpenCast(id string, h source.CastHandlers) source.CastLine {
	if id != "rr-browser" {
		return s.accountSource.OpenCast(id, h)
	}
	c := &fakeCast{a: s.accountSource, h: h}
	go func() {
		h.OnOpen()
		h.OnMessage(map[string]any{"t": "ready", "w": s.width, "h": s.height, "revision": 3.0})
		h.OnMessage(map[string]any{"t": "frame", "seq": 1.0, "jpeg": s.page, "meta": map[string]any{"revision": 3.0}})
	}()
	return c
}

func (s *siteStillsSource) RouteState(context.Context) (json.RawMessage, error) {
	return json.RawMessage(`{"schemaVersion":2,"status":"online","gateway":{"url":"http://127.0.0.1:8317","source":"plugin"},"defaultModel":"group/review","providers":2,"models":[{"id":"group/review","displayName":"review","ownedBy":"magpie","group":true},{"id":"deepseek/deepseek-chat","displayName":"DeepSeek Chat","ownedBy":"deepseek","group":false},{"id":"claude/claude-sonnet-5-5","displayName":"Claude Sonnet","ownedBy":"claude","group":false}],"harnesses":[{"id":"claude","name":"Claude Code","installed":true,"signedIn":true,"inDock":true,"routable":true},{"id":"codex","name":"Codex","installed":true,"signedIn":true,"inDock":true,"routable":true},{"id":"opencode","name":"OpenCode","installed":true,"signedIn":true,"inDock":true,"routable":true},{"id":"pi","name":"Pi","installed":true,"signedIn":true,"inDock":true,"routable":true}]}`), nil
}

func (s *siteStillsSource) RouteSetDefault(ctx context.Context, _ *string) (json.RawMessage, error) {
	return s.RouteState(ctx)
}

func (s *siteStillsSource) RouteSetSharedMcp(ctx context.Context, _ bool) (json.RawMessage, error) {
	return s.RouteState(ctx)
}
