package app

import (
	"context"
	"encoding/json"
	"image"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// P2's references: the prompt's own states (a new agent, who, the model
// list), the full view's log look, and an agent's sheet with its artifacts.
// Shot from the renderer on the fixture by native/parity/ref-p2.mjs.
//
//	go test ./app -run P2Parity -v

// p2DeskSource is the fixture's source with the reference's screen picker (see parityDeskSource).
type p2DeskSource struct {
	*accountSource
	source.UseDesk
	// The reference is the Mac's own window: its owner's launch settings make it the desktop (isRemote).
	source.LaunchSettings
}

// Attach is the demo bridge's pty (demo-api.ts · ptyAttach): no size of its own, its banner in grey
// and the prompt, a moment after the attach.
func (p2DeskSource) Attach(ctx context.Context, id string, s source.PtyStream) {
	s.OnData("\x1b[90mCookrew browser demo — simulated shell (the desktop app runs real PTYs)\x1b[0m\r\n" + p2DemoPrompt)
	<-ctx.Done()
}

// p2DemoPrompt is demo-api.ts · DEMO_PROMPT.
const p2DemoPrompt = "\x1b[32m➜\x1b[0m \x1b[36mdemo\x1b[0m $ "

// Away: the reference page is the Mac's own window (the ⋯ menu's remote switch asks while it draws).
func (p2DeskSource) Away() bool { return false }

// p2Store is the demo cast at its agents stop, as the fixture leaves it, and a
// settle that renders a frame and applies what the loaders found meanwhile.
func p2Store(t *testing.T) (*Store, func()) {
	t.Helper()
	fx := loadFixture(t)
	ctx, cancel := context.WithCancel(context.Background())
	t.Cleanup(cancel)
	updates := make(chan func(), 256)
	// The reference page's bridge has the screen picker: the head carries Remote desktop.
	src := p2DeskSource{accountSource: &accountSource{fx: fx}}
	s := &Store{Machines: fx.Machines, Skin: "ink", stop: StopAgents, src: src, ctx: ctx,
		update: func(fn func()) { updates <- fn }}
	for _, a := range fx.Activity {
		s.putActivity(a)
	}
	var canvas Workspace
	json.Unmarshal(fx.Canvas, &canvas)
	s.Workspace = &canvas
	// The reference's routing read-out (scripts/site-demo/fixture/seed.ts · cleanRoute): online,
	// group/default the default, two groups and one local model.
	def := "group/default"
	group := func(id, name string) RouteModel {
		return RouteModel{ID: id, DisplayName: name, OwnedBy: "magpie", Group: true, Reasoning: true, Levels: []string{"low", "medium", "high"}}
	}
	cw := 32000.0
	s.routing = &routing{state: &RouteState{Status: "online", DefaultModel: &def, Models: []RouteModel{
		group("group/default", "default"), group("group/review", "review"),
		{ID: "ollama/qwen3:32b", DisplayName: "qwen3:32b", OwnedBy: "ollama", Levels: []string{}, ContextWindow: &cw},
	}}, read: true, available: true}
	// The reference's desktop has an ear, so the box draws its mic.
	s.pr.ear.asked, s.pr.ear.avail = true, true
	settle := func() {
		for len(updates) > 0 {
			(<-updates)()
		}
	}
	return s, settle
}

// p2Unown takes an item off every agent that holds it and leaves it loose in its workspace: its
// cables cut on the canvas (whose users the box reads) and in the fleet (the thumbs' owners).
func p2Unown(s *Store, id string) {
	if s.Workspace != nil {
		keep := s.Workspace.Connections[:0]
		for _, cn := range s.Workspace.Connections {
			if cn.A != id && cn.B != id {
				keep = append(keep, cn)
			}
		}
		s.Workspace.Connections = keep
	}
	for mi := range s.Machines {
		snap := s.Machines[mi].Snapshot
		if snap == nil {
			continue
		}
		for wi := range snap.Workspaces {
			ws := &snap.Workspaces[wi]
			for ai := range ws.Agents {
				a := &ws.Agents[ai]
				keep := a.Attachments[:0]
				for _, t := range a.Attachments {
					if t.ID == id {
						ws.Loose = append(ws.Loose, t)
						continue
					}
					keep = append(keep, t)
				}
				a.Attachments = keep
			}
		}
	}
}

// p2Crop compares one more part of a frame p2Draw already wrote (parity/out/<name>.png).
func p2Crop(t *testing.T, name string, crop image.Rectangle, what string, mean, off float64) {
	t.Helper()
	got, err := readPNG(filepath.Join("..", "parity", "out", name+".png"))
	if err != nil {
		t.Fatal(err)
	}
	parityOnMac(t)
	ref, err := readPNG(filepath.Join("..", "parity", "ref", "p2-"+name+".png"))
	if err != nil {
		t.Fatal(err)
	}
	type sub interface {
		SubImage(image.Rectangle) image.Image
	}
	m, o, _ := compare(got.(sub).SubImage(crop), ref.(sub).SubImage(crop))
	t.Logf("%s %s %v mean |Δ| %.2f / 255, %.1f%% off", name, what, crop, m, o*100)
	if m > mean || o > off {
		t.Errorf("%s %s drifted: mean %.2f off %.3f", name, what, m, o)
	}
}

// p2DrawAt compares a frame the caller has already made (a hover, a key) with the reference.
func p2DrawAt(t *testing.T, s *Store, view *ui.Tester, name string, crop image.Rectangle, mean, off float64) {
	t.Helper()
	out := filepath.Join("..", "parity", "out")
	view.Frame()
	got := view.Image()
	writePNG(t, filepath.Join(out, name+".png"), got)
	parityOnMac(t)
	ref, err := readPNG(filepath.Join("..", "parity", "ref", "p2-"+name+".png"))
	if err != nil {
		t.Fatalf("%s: no reference (%v); run parity/ref-p2.mjs", name, err)
	}
	type subImager interface {
		SubImage(image.Rectangle) image.Image
	}
	m, o, diff := compare(got.SubImage(crop), ref.(subImager).SubImage(crop))
	writePNG(t, filepath.Join(out, name+"-diff.png"), diff)
	t.Logf("%-9s %v mean |Δ| %.2f / 255, %.1f%% of pixels off by more than 32", name, crop, m, o*100)
	if m > mean || o > off {
		t.Errorf("%s drifted from the renderer: mean %.2f (budget %.2f), off %.1f%% (budget %.1f%%); see parity/out/%s-diff.png",
			name, m, mean, o*100, off*100, name)
	}
}

// p2Draw renders the store (a first frame notes what the second reads) and
// compares a crop of it with the reference.
func p2Draw(t *testing.T, s *Store, settle func(), name string, crop image.Rectangle, mean, off float64) {
	t.Helper()
	out := filepath.Join("..", "parity", "out")
	os.MkdirAll(out, 0o755)
	view := ui.NewTester(s.View, 1180, 760)
	view.Frame()
	time.Sleep(50 * testSlow * time.Millisecond) // the loads' quiet window, longer under -race
	settle()
	view.Frame()
	got := view.Image()
	writePNG(t, filepath.Join(out, name+".png"), got)
	parityOnMac(t)
	ref, err := readPNG(filepath.Join("..", "parity", "ref", "p2-"+name+".png"))
	if err != nil {
		t.Fatalf("%s: no reference (%v); run parity/ref-p2.mjs", name, err)
	}
	type subImager interface {
		SubImage(image.Rectangle) image.Image
	}
	g := got.SubImage(crop)
	r := ref.(subImager).SubImage(crop)
	m, o, diff := compare(g, r)
	writePNG(t, filepath.Join(out, name+"-diff.png"), diff)
	t.Logf("%-9s %v mean |Δ| %.2f / 255, %.1f%% of pixels off by more than 32", name, crop, m, o*100)
	if m > mean || o > off {
		t.Errorf("%s drifted from the renderer: mean %.2f (budget %.2f), off %.1f%% (budget %.1f%%); see parity/out/%s-diff.png",
			name, m, mean, o*100, off*100, name)
	}
}

func TestP2Parity(t *testing.T) {
	t.Run("attach", func(t *testing.T) {
		s, settle := p2Store(t)
		s.openFull("rr-planner")
		s.p2ToggleAttach("rr-planner", "rr-note") // its thumb pressed (AgentArtifacts → attachView.toggle)
		p2Draw(t, s, settle, "attach", image.Rect(21, 129, 1159, 653), 4.5, 0.06)
	})
	t.Run("sent", func(t *testing.T) {
		s, settle := p2Store(t)
		s.openFull("rr-reviewer")
		// What a send leaves (prompt_state.go · the toast): the words over the box for their moment.
		s.pr.toast = &sentToast{"Reviewer", "ship it", time.Now()}
		p2Draw(t, s, settle, "sent", image.Rect(510, 655, 670, 697), 4.5, 0.06) // the toast and its lift
	})
	t.Run("wait", func(t *testing.T) {
		s, settle := p2Store(t)
		s.openFull("rr-planner")
		p2Draw(t, s, settle, "wait", image.Rect(110, 495, 630, 700), 4.5, 0.06)
	})
	t.Run("arts", func(t *testing.T) {
		// The column's compact cards (owner 2026-12-04, docs/media-cards-2026-12-04.html P3: glyph and name over
		// the thumb, pulled out to float) are ahead of the renderer: back on once its artifacts column draws the same.
		t.Skip("the native column's compact cards are ahead of the renderer (media-cards P3)")
		s, settle := p2Store(t)
		s.openFull("rr-checker")
		p2Draw(t, s, settle, "arts", image.Rect(958, 129, 1159, 653), 4.5, 0.06)
	})
	t.Run("who", func(t *testing.T) {
		s, settle := p2Store(t)
		s.openFull("rr-reviewer")
		// The reference's bridge lists the demo's harnesses (demo-api.ts · listPresets).
		s.pr.presetsAsked, s.pr.presets = true, p2Presets
		s.pr.who = true
		p2Draw(t, s, settle, "who", image.Rect(110, 252, 410, 692), 4.5, 0.06)
	})
	t.Run("wholog", func(t *testing.T) {
		s, settle := p2Store(t)
		s.openFull("rr-reviewer")
		// The newer harnesses, whose rows wear their vendors' marks (HarnessGlyph; ref-p2.mjs · patches).
		s.pr.presetsAsked, s.pr.presets = true, p2LogoPresets
		s.pr.who = true
		p2Draw(t, s, settle, "wholog", image.Rect(110, 252, 410, 692), 4.5, 0.06)
		// Each logo over its own 18px box (HarnessGlyph · .pf-harness-glyph).
		for i, y := range []int{526, 564, 602, 640} {
			p2Crop(t, "wholog", image.Rect(130, y, 148, y+18), p2LogoPresets[i].Name, 4.5, 0.06)
		}
	})
	t.Run("itemref", func(t *testing.T) {
		s, settle := p2Store(t)
		// Nobody has used the note (ref-p2.mjs · patches.itemref cuts its cable to Planner).
		p2Unown(s, "rr-note")
		s.openItem("rr-note")
		s.openPrompt()
		p2Draw(t, s, settle, "itemref", image.Rect(110, 700, 1070, 748), 4.5, 0.06)
		p2Crop(t, "itemref", image.Rect(387, 711, 566, 737), "chip", 4.5, 0.06)
	})
	t.Run("btabs", func(t *testing.T) {
		// 12-10 (owner): the native sheet's head is the page's head — one row, the open tab's
		// address under the name, a round + after it and Full screen by the pin, no Minimize.
		// The renderer's item sheet still draws its title over a second address row, so the
		// head differs by design: back on once ItemView/BrowserLayer draw that one row.
		t.Skip("the native sheet's one-row browser head is ahead of the renderer (owner 12-10)")
		s, settle := p2Store(t)
		s.noCast = true // the reference's demo bridge has no stream to give
		s.closeCast()
		// Release notes holds a second tab (ref-p2.mjs · patches.btabs); its strip is open from the start.
		card := s.itemCard("rr-browser")
		card.Tabs = []CardTab{{ID: "rr-browser-tab-0", URL: card.URL}, {ID: "rr-browser-tab-1", URL: "http://notes.example/changelog.html", Title: "Changelog"}}
		card.ActiveTabID = "rr-browser-tab-0"
		s.openItem("rr-browser")
		p2Draw(t, s, settle, "btabs", image.Rect(15, 123, 1165, 208), 4.5, 0.06) // to the strip's foot: the page under it is the iframe's
	})
	t.Run("baddr", func(t *testing.T) {
		// 12-10 (owner): the native sheet's head is the page's head — one row, the open tab's
		// address under the name, a round + after it and Full screen by the pin, no Minimize.
		// The renderer's item sheet still draws its title over a second address row, so the
		// head differs by design: back on once ItemView/BrowserLayer draw that one row.
		t.Skip("the native sheet's one-row browser head is ahead of the renderer (owner 12-10)")
		s, settle := p2Store(t)
		s.noCast = true
		s.closeCast()
		s.openItem("rr-browser")
		// A press on the plate: its address to edit (BrowserLayer · setEditingAddress).
		card := s.itemCard("rr-browser")
		b := s.chromeFor(*card)
		active := activeBrowserTab(*card)
		b.address, b.editing, b.shownTab, b.shownURL = active.URL, true, active.ID, active.URL
		p2Draw(t, s, settle, "baddr", image.Rect(15, 123, 1165, 161), 4.5, 0.06) // the head; the page under it is the iframe's
	})
	t.Run("fullmore", func(t *testing.T) {
		s, settle := p2Store(t)
		s.openFull("rr-reviewer")
		s.shell.demo = true // the reference page runs on the demo bridge: its chip in the status row
		s.openMore()
		// What the demo bridge answers the menu's other rows (demo-api.ts · remoteAccess, telemetryStatus):
		// they set its width (fit-content), which places the agent's block.
		ra := &source.RemoteAccess{}
		ra.Control.Available = true
		s.remote = &remoteRows{access: ra, read: true}
		s.shell.telemetry = &source.TelemetryStatus{}
		// The agent's own block of ⋯ (TerminalOverlay · zoomSlots.menu), over its rows.
		p2Draw(t, s, settle, "fullmore", image.Rect(909, 44, 1164, 304), 4.5, 0.06)
	})
	t.Run("live", func(t *testing.T) {
		s, settle := p2Store(t)
		s.openFull("rr-reviewer")
		s.look = LookLive
		p2Draw(t, s, settle, "live", image.Rect(21, 129, 1159, 653), 4.5, 0.06)
	})
	t.Run("served", func(t *testing.T) {
		s, settle := p2Store(t)
		// Reviewer is a session bought at admission (ref-p2.mjs · patches.served).
		s.itemCard("rr-reviewer").ServedSession = json.RawMessage(`{"slug":"release-crew","openedAt":1795638240000,"paid":{"price":"2.00","asset":"USDC"}}`)
		s.openFull("rr-reviewer")
		p2Draw(t, s, settle, "served", image.Rect(21, 129, 1159, 157), 4.5, 0.06)
		p2Crop(t, "served", image.Rect(21, 157, 1159, 653), "body", 4.5, 0.06)
	})
	t.Run("empty", func(t *testing.T) {
		s, settle := p2Store(t)
		s.openFull("rr-notes") // no conversation yet (TerminalOverlay · chat-empty)
		p2Draw(t, s, settle, "empty", image.Rect(21, 129, 1159, 653), 4.5, 0.06)
		p2Crop(t, "empty", image.Rect(480, 360, 700, 420), "words", 4.5, 0.06)
	})
	t.Run("trfail", func(t *testing.T) {
		s, settle := p2Store(t)
		s.openFull("rr-reviewer")
		// A translation asked of a bridge with no translator (demo-api.ts · translateCheckpoint: disabled).
		tr := s.trOf("rr-reviewer")
		tr.language, tr.err = "zh-Hans", translateFailureText["disabled"]
		p2Draw(t, s, settle, "trfail", image.Rect(21, 129, 1159, 161), 4.5, 0.06)
	})
	t.Run("clip", func(t *testing.T) {
		s, settle := p2Store(t)
		s.openFull("rr-reviewer")
		s.look = LookLive
		// The tray's PASTE with nothing on the clipboard (ref-p2.mjs · clip).
		s.p2NoteClip("rr-reviewer", "Nothing to paste")
		p2Draw(t, s, settle, "clip", image.Rect(21, 129, 1159, 653), 4.5, 0.06)
		p2Crop(t, "clip", image.Rect(21, 129, 1159, 152), "note", 4.5, 0.06)
	})
	t.Run("drop", func(t *testing.T) {
		s, settle := p2Store(t)
		s.openFull("rr-reviewer")
		s.deep.dropHeld = true // a file held over the body (ref-p2.mjs · drop)
		p2Draw(t, s, settle, "drop", image.Rect(21, 129, 1159, 653), 4.5, 0.06)
		p2Crop(t, "drop", image.Rect(490, 365, 690, 418), "label", 4.5, 0.06)
		p2Crop(t, "drop", image.Rect(21, 129, 1159, 135), "edge", 4.5, 0.06)
	})
	t.Run("failure", func(t *testing.T) {
		// Checker cannot start (ref-p2.mjs · patches.failure, P4's fixture): offline, its launch check failing.
		raw, err := os.ReadFile(filepath.Join("..", "parity", "ref-fixture", "p4-failure.json"))
		if err != nil {
			t.Fatal(err)
		}
		s, settle := p2Store(t)
		s.src = p4LaunchSource{s.src.(p2DeskSource), raw}
		ws := s.frontWorkspace()
		for i := range ws.Agents {
			if ws.Agents[i].ID == "rr-checker" {
				ws.Agents[i].Phase = "offline"
			}
		}
		s.openFull("rr-checker")
		// The card alone is not cropped (owner 12-15): the sheet lost its artifacts column, so
		// the card stands centered in a body 200 wider than the reference's.
		p2Draw(t, s, settle, "failure", image.Rect(21, 129, 959, 653), 4.5, 0.06)
	})
	t.Run("tune", func(t *testing.T) {
		s, settle := p2Store(t)
		s.openPrompt()
		s.pr.tuneOpen = true
		p2Draw(t, s, settle, "tune", image.Rect(280, 245, 465, 750), 4.5, 0.06)
	})
	t.Run("log", func(t *testing.T) {
		s, settle := p2Store(t)
		s.openFull("rr-reviewer")
		s.look = LookLog
		p2Draw(t, s, settle, "log", image.Rect(14, 63, 1166, 656), 4.5, 0.06)
		// The agents' pager under the sheet (DeckParts.tsx · DeckPager), over its own band.
		p2Crop(t, "log", image.Rect(500, 662, 680, 692), "pager", 4.5, 0.06)
	})
	t.Run("newagent", func(t *testing.T) {
		s, settle := p2Store(t)
		s.openPrompt()
		p2Draw(t, s, settle, "newagent", image.Rect(100, 695, 1080, 755), 4.5, 0.06)
	})
}

// p2LogoPresets are the harnesses with their own artwork, then Shell (ref-p2.mjs · patches.wholog).
var p2LogoPresets = []source.Preset{
	{Name: "Antigravity CLI", Command: "agy"},
	{Name: "Devin", Command: "devin"},
	{Name: "DeepSeek Harness", Command: "dsh"},
	{Name: "Alma", Command: "alma"},
	{Name: "Shell", Command: ""},
}

// p2Presets is the demo bridge's harness list (demo-api.ts · listPresets).
var p2Presets = []source.Preset{
	{Name: "Claude Code", Command: "claude --permission-mode bypassPermissions"},
	{Name: "Codex", Command: "codex"},
	{Name: "OpenCode", Command: "opencode"},
	{Name: "Pi", Command: "pi"},
	{Name: "Shell", Command: ""},
}

// TestP2ItemRefLeftOut: the chip's × leaves the item out of the words until the view moves.
func TestP2ItemRefLeftOut(t *testing.T) {
	s, settle := p2Store(t)
	p2Unown(s, "rr-note")
	s.openItem("rr-note")
	s.openPrompt()
	view := ui.NewTester(s.View, 1180, 760)
	view.Frame()
	settle()
	view.Frame()
	if !view.HasText("#release-checklist") {
		t.Fatalf("no chip: %q", view.Texts())
	}
	if err := view.Click("Leave release-checklist out"); err != nil {
		t.Fatal(err)
	}
	view.Frame()
	if view.HasText("#release-checklist") || s.attachedItem("") != nil {
		t.Fatalf("still attached: %q", view.Texts())
	}
}
