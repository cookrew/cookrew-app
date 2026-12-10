package app

import (
	"context"
	"math"
	"runtime"
	"sync/atomic"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// A browser card's live page (useBrowserStream.ts, browser-stream.ts): the
// cast's frames as pictures, and what is done on them sent back as input
// bound to the frame it was done on. Without a live line the card's still
// is shown (browser:snapshot; /api/browser/:id/thumb).

const (
	viewportMin = 320  // browser-stream.ts · VIEWPORT_MIN
	viewportMax = 2048 // VIEWPORT_MAX
)

func clampViewport(px float32) int {
	return int(math.Max(viewportMin, math.Min(viewportMax, math.Round(float64(px)))))
}

type castView struct {
	id   string
	tab  string // the tab it was opened for: a tab's page is its own stream (BrowserTabView · key)
	line source.CastLine
	// attempt counts redials of a line that dropped (useBrowserStream.ts · attemptRef).
	attempt int
	open    bool
	ended   bool
	src     source.Source // the source this cast was opened on: a new one is a new cast
	// keep hears each new frame's picture: the keyframe the pinned rail's operating
	// picture shows (rail_pip.go · railPipKeep). Nil for a cast of no store.
	keep func(card string, img ui.ImageSource)
	// The page's viewport as the cast says it: its size, and the revision input must carry.
	w, h      int
	revision  int
	hasRev    bool
	agentHeld bool
	moving    bool
	// The newest frame: its picture, seq and revision.
	frame      ui.ImageSource
	frameW     float32
	frameH     float32
	seq        int
	frameRev   int
	still      ui.ImageSource
	asked      gridSize // the size last offered
	err        string
	cancel     context.CancelFunc
	buttons    int
	touch      touchGesture // the fingers on the page (cast_touch.go)
	fingered   bool         // the last press was a finger's: its scrolls are its own
	fingerDown bool         // a finger presses the page now
	device     *useStatus   // a screen card's t:"status" (use_overlay.go)
	// A desktop-session-only card (the person signs in to it on the desktop) is
	// view-only here until THIS device takes control. controlSeen is set once the
	// Mac sends a t:"control" (so the card is protected); controlHeld is whether
	// this device holds it now; controlHolder names who does, for showing it. The
	// Mac enforces this too (card-control.ts) — this only keeps the phone honest.
	controlSeen   bool
	controlHeld   bool
	controlUntil  float64 // epoch ms the grant lapses (card-control.ts · until); 0 = none
	controlHolder string
	// The control panel is shown from attach and asks the Mac for its state, so
	// Take control always exists even if the Mac never pushes t:"control" (a card
	// whose cast attached before it was marked). controlAsked: the {t:"control-state"}
	// was sent. controlAnswered: t:"control" arrived. controlProtected: that answer
	// says the card needs control (false = an ordinary card: hide the panel).
	// controlRequestAt: when we asked, for the 2 s "keep it tappable anyway" timeout.
	controlAsked     bool
	controlAnswered  bool
	controlProtected bool
	controlRequestAt float64
	// testTyped is a test run's one-shot injection of castTypeForTest (a mapped press
	// then {t:"text"}) after control is held; never set on a real phone.
	testTyped bool
	frameAt   float64    // when the last frame was painted, ms
	kbd       p3Keyboard // the phone's keyboard on the page (p3_keyboard.go)
	copied    string     // what the page copied, for this Mac's clipboard (cast_edit.go)
	// overlay draws over the frame where it stands in the page box (the agents'
	// cursors, agent_cursors.go); set by the store that opened the cast.
	overlay func(c *ui.Context, fx, fy, fw, fh float32)
	// native draws the page in the system's web view instead of the frames,
	// false while it cannot (native_page.go); nil where there is none.
	native func(c *ui.Context, k Ink, w, h float32) bool
	// nativeOn is whether the web view drew the page in the last frame built
	// (pageView): the cast's frames are not drawn then, and are passed over off
	// the UI thread (passOver). passed is the newest one passed over, taken
	// (retake) once the frames show again; out is the line, for the acks.
	nativeOn atomic.Bool
	passed   atomic.Pointer[map[string]any]
	out      atomic.Pointer[castOut]
	retake   func(m map[string]any)
}

type castOut struct{ line source.CastLine }

// castOf is the full view's browser stream, opened on first sight.
func (s *Store) castOf(id string) *castView { return s.castFor(id, "") }

// castFor is the stream of one tab of a card. The renderer mounts a frame per
// tab and only the open tab's (BrowserLayer.tsx · BrowserTabView, keyed by the
// tab): switching tabs ends one stream and starts the next, which the Mac
// attaches to the page now in front. One stream for the card kept painting the
// tab left behind.
func (s *Store) castFor(id, tab string) *castView {
	if s.cast != nil && s.cast.id == id && s.cast.tab == tab && s.cast.src == s.src {
		return s.cast
	}
	// The picture it had stays up until the new line paints (openCast · prev):
	// tapping a thumb to make it live must not blank the rail (QA F3, 12-06).
	prev := s.cast
	s.closeCast()
	return s.openCast(id, tab, prev)
}

// openCast dials a card's stream. prev is the line this one replaces after it
// dropped: its picture stays up until the new line paints (useBrowserStream.ts ·
// keepFrameRef), and its attempts count on.
func (s *Store) openCast(id, tab string, prev *castView) *castView {
	// A file artifact has no page to stream: its face stands where the page would (file_face.go).
	if card := s.itemCard(id); isFileCard(card) {
		v := &castView{id: id, tab: tab, ended: true, src: s.src}
		v.native = func(c *ui.Context, k Ink, w, h float32) bool {
			if now := s.itemCard(id); isFileCard(now) {
				s.fileFace(c, k, now, w, h)
				return true
			}
			return false
		}
		s.cast = v
		return v
	}
	casts, ok := s.src.(source.Casts)
	if !ok || s.noCast {
		// A bridge with no stream to give (the demo's, browser-stream.ts · the
		// demo client): the frame stands on its unavailable surface.
		return &castView{id: id, tab: tab, ended: true}
	}
	ctx, cancel := context.WithCancel(s.ctx)
	v := &castView{id: id, tab: tab, cancel: cancel, src: s.src}
	v.overlay = func(c *ui.Context, fx, fy, fw, fh float32) { s.drawCursors(c, id, fx, fy, fw, fh) }
	v.native = s.nativeFor(v)
	v.keep = s.railPipKeep
	if prev != nil {
		v.attempt = prev.attempt + 1
		v.still = prev.still
		if prev.frame != nil {
			v.still = prev.frame // the last picture, not live: no input is bound to it
		}
	}
	s.cast = v
	// Every s.update builds the whole view again (mygo's Window.Update), so what
	// the view does not draw stays off it (passOver).
	v.retake = func(m map[string]any) {
		// Pictures are decoded off the UI thread; the rest is read there.
		var img ui.ImageSource
		var iw, ih float32
		if m["t"] == "frame" {
			if b, ok := m["jpeg"].([]byte); ok && len(b) > 0 {
				if dec, err := ui.DecodeImage(b); err == nil {
					img = dec
					if sz, ok := dec.(interface{ Size() (int, int) }); ok {
						w, h := sz.Size()
						iw, ih = float32(w), float32(h)
					}
				}
			}
		}
		s.update(func() {
			if s.cast == v {
				v.take(m, img, iw, ih)
			}
		})
	}
	v.line = casts.OpenCast(id, source.CastHandlers{
		OnOpen: func() {
			s.update(func() {
				if s.cast == v {
					v.open = true
					v.offer(true)
				}
			})
		},
		OnMessage: func(m map[string]any) {
			if !v.passOver(m) {
				v.retake(m)
			}
		},
		OnClose: func() {
			s.update(func() {
				if s.cast != v {
					return
				}
				v.open, v.ended = false, true
				// The Mac ends a card's lines when its page is replaced (browser-cast-ipc.ts ·
				// drop: "each reopens on the new one"), and a line can drop on its own: dial
				// again by itself, as useBrowserStream.ts · fail does, the last picture kept.
				time.AfterFunc(castRedial(v.attempt), func() {
					if ctx.Err() != nil {
						return
					}
					s.update(func() {
						if s.cast == v && v.ended {
							v.cancel()
							s.openCast(v.id, v.tab, v)
						}
					})
				})
			})
		},
	})
	v.out.Store(&castOut{v.line})
	go func() {
		c, stop := context.WithTimeout(ctx, 10*time.Second)
		defer stop()
		jpeg, err := casts.BrowserStill(c, id)
		if err != nil || len(jpeg) == 0 {
			return
		}
		img, err := ui.DecodeImage(jpeg)
		if err == nil {
			s.update(func() {
				if s.cast == v {
					v.still = img
				}
			})
		}
	}()
	return v
}

// castRedial is browser-stream.ts · reconnectDelayMs: 1 s doubling, 10 s at most.
func castRedial(attempt int) time.Duration {
	return time.Duration(min(10_000, 1000<<max(0, min(attempt, 4)))) * time.Millisecond
}

func (s *Store) closeCast() {
	if s.cast == nil {
		return
	}
	if s.railCast == s.cast {
		s.railCast = nil
	}
	if s.cast.cancel != nil {
		s.cast.cancel()
	}
	if s.cast.line != nil {
		s.cast.line.Close()
	}
	s.cast = nil
}

func num(m map[string]any, key string) (float64, bool) {
	v, ok := m[key].(float64)
	return v, ok && !math.IsNaN(v) && !math.IsInf(v, 0)
}

// passOver answers, off the UI thread, a message of the stream that changes
// nothing the view draws, reporting whether it did: a "same" (the page did not
// change), or a frame while the system's web view draws the page (nativeOn).
// Through s.update each built the whole view again: a live page casts 10–30
// frames a second, and the Mac's web view over it drew the Agents page anew at
// that rate, 90–135% of a core (perf 12-10), on top of decoding every frame.
// The cast is paced by the acks (take), so they are sent as take sends them.
func (v *castView) passOver(m map[string]any) bool {
	out := v.out.Load()
	if out == nil || out.line == nil {
		return false
	}
	switch m["t"] {
	case "same":
		if seq, ok := num(m, "seq"); ok {
			out.line.Send(map[string]any{"t": "painted", "seq": int(seq)})
		}
		return true
	case "frame":
		if !v.nativeOn.Load() {
			return false
		}
		v.passed.Store(&m)
		seq, _ := num(m, "seq")
		out.line.Send(map[string]any{"t": "painted", "seq": int(seq)})
		return true
	}
	return false
}

// showsFrames is pageView telling the line whether its frames are drawn: once
// the web view no longer draws the page, the newest frame passed over meanwhile
// is taken, as the cast sends none until the page changes.
func (v *castView) showsFrames(native bool) {
	v.nativeOn.Store(native)
	if native {
		return
	}
	if m := v.passed.Swap(nil); m != nil && v.retake != nil {
		go v.retake(*m)
	}
}

// take reads one message of the stream (browser-stream.ts · parseStreamObject).
func (v *castView) take(m map[string]any, img ui.ImageSource, iw, ih float32) {
	switch m["t"] {
	case "ready":
		// The viewer attached: ask the Mac for its control state, so Take control
		// always appears — even if the Mac never pushes t:"control" (it only pushes
		// on attach for a card already marked, and only again on take/stop). Show
		// "Checking control…" (disabled) until the answer, then the real state.
		if !v.controlAsked {
			v.controlAsked = true
			v.controlSeen = true
			v.controlRequestAt = nowMs()
			v.line.Send(map[string]any{"t": "control-state"})
		}
		if w, ok := num(m, "w"); ok && w > 0 {
			v.w = int(w)
		}
		if h, ok := num(m, "h"); ok && h > 0 {
			v.h = int(h)
		}
		if r, ok := num(m, "revision"); ok {
			v.revision, v.hasRev = int(r), true
		}
		// ready is the viewer attached to the page. An offer made before it (on open,
		// while a cold engine was still starting) found no page and was dropped
		// (cast-viewer.ts · onMessage: no instance, nothing), which left the page at
		// the card's size, letterboxed, and every input bound to a revision that was
		// never painted. Offer the view's size again now that there is a page.
		if v.asked.cols > 0 && (v.asked.cols != v.w || v.asked.rows != v.h) {
			v.offer(false)
		}
	case "viewport-state":
		if r, ok := num(m, "revision"); ok {
			v.revision, v.hasRev = int(r), true
		}
		if w, ok := num(m, "width"); ok {
			v.w = int(w)
		}
		if h, ok := num(m, "height"); ok {
			v.h = int(h)
		}
		v.agentHeld, _ = m["agentHeld"].(bool)
		v.moving, _ = m["transitioning"].(bool)
	case "frame":
		seq, _ := num(m, "seq")
		if img != nil {
			v.frame, v.seq = img, int(seq)
			// A keyframe for the pinned rail's operating picture (rail_pip.go).
			if v.keep != nil {
				v.keep(v.id, img)
			}
			v.frameW, v.frameH = iw, ih
			rev, ok := num(m, "revision")
			if meta, isMap := m["meta"].(map[string]any); !ok && isMap {
				rev, ok = num(meta, "revision")
			}
			if ok {
				v.frameRev = int(rev)
			}
		}
		v.line.Send(map[string]any{"t": "painted", "seq": int(seq)}) // drawn or passed over, the cast is paced by it
	case "same":
		if seq, ok := num(m, "seq"); ok {
			v.line.Send(map[string]any{"t": "painted", "seq": int(seq)})
		}
	case "error":
		v.err, _ = m["msg"].(string)
	case "status":
		v.device = parseUseStatus(m) // a screen card's state (use_overlay.go)
	case "copy":
		v.tookCopy(m) // the page's copy, for the clipboard (cast_edit.go)
	case "control":
		// The Mac's answer to control-state (or a take/stop): who holds control and
		// whether it is us. protected=false means an ordinary card — hide the panel;
		// an older Mac sent t:"control" only for protected cards, so absence = true.
		v.controlAnswered = true
		if prot, ok := m["protected"].(bool); ok {
			v.controlProtected = prot
		} else {
			v.controlProtected = true
		}
		v.controlSeen = v.controlProtected
		v.controlHeld, _ = m["youHold"].(bool)
		v.controlHolder, _ = m["holder"].(string)
		v.controlUntil, _ = m["until"].(float64)
	}
	if m["t"] == "frame" && img != nil {
		v.frameAt = nowMs()
	}
}

// fit sizes the page to the view: it is offered the view's size (viewport-offer).
func (v *castView) fit(w, h float32) {
	size := gridSize{clampViewport(w), clampViewport(h)}
	if size == v.asked {
		return
	}
	v.asked = size
	v.offer(false)
}

func (v *castView) offer(first bool) {
	if !v.open || v.asked.cols == 0 {
		return
	}
	v.line.Send(map[string]any{"t": "viewport-offer", "width": v.asked.cols, "height": v.asked.rows, "mobile": false})
}

// canDrive is browser-stream.ts · streamCanDrive: a live frame of the viewport now.
func (v *castView) canDrive() bool {
	// A protected card (the Mac sent a t:"control") is view-only until this
	// device holds control. The Mac enforces this regardless; this keeps the
	// phone from sending input it would only have dropped.
	if v.controlSeen && !v.holdsControl() {
		return false
	}
	return v.open && v.frame != nil && v.hasRev && !v.agentHeld && !v.moving && v.frameRev == v.revision
}

// holdsControl is whether this device holds a LIVE grant: held and not past its
// lease. The client-side lapse keeps the view-only state prompt on expiry even
// before the Mac says so (the Mac drops any late input regardless).
func (v *castView) holdsControl() bool {
	return v.controlHeld && (v.controlUntil == 0 || nowMs() < v.controlUntil)
}

// viewOnly is whether a protected card is showing without this device's control
// (the UI offers Take control; browser_layer.go). False for ordinary cards.
func (v *castView) viewOnly() bool { return v.controlSeen && !v.holdsControl() }

// controlBar shows who controls a desktop-session-only card and offers Take
// control (or Stop while this device holds it). It is a SIBLING of the page, not
// under the page's input handler, so the button receives the click. Nothing is
// drawn for an ordinary card.
func (v *castView) controlBar(c *ui.Context, k Ink, w, h float32) {
	if !v.controlSeen {
		return
	}
	now := nowMs()
	// Until the Mac answers control-state, "Checking control…" with the button
	// disabled — but only 2 s: a Mac that never answers must not leave Take control
	// dead, so it turns on anyway (a real phone can always try; the Mac still
	// authorises the take). An answered ordinary card (protected=false) has no panel.
	checking := !v.controlAnswered && v.controlRequestAt > 0 && now-v.controlRequestAt < 2000
	if !checking && v.controlAnswered && !v.controlProtected {
		return
	}
	holds := v.holdsControl()
	msg := "View only — take control to type"
	btnLabel := "Take control"
	switch {
	case checking:
		msg = "Checking control…"
	case holds:
		msg = "You’re controlling this card"
		btnLabel = "Stop"
	case v.controlHolder != "":
		msg = v.controlHolder + " is controlling"
	}
	var act func()
	if !checking {
		if holds {
			act = v.stopControl
		} else {
			act = v.takeControl
		}
	}
	ui.Row(c).Absolute().Left(0).Right(0).Bottom(0).Height(34).Padding(0, 10).Gap(8).AlignItems(ui.Center).Background(k.Paper2).ZIndex(6).Children(func() {
		ui.Text(c, msg).Font(Mono).FontSize(10).TextColor(k.InkSoft).SingleLine()
		btn := ui.Box(c).Height(22).MinWidth(70).Padding(0, 10).Radius(k.R(6)).Background(k.GoldSoft).InsetShadow(0, 0, 0, 1, k.Hair2).AlignItems(ui.Center).Justify(ui.Center)
		if act != nil {
			btn.OnClick(act)
		}
		btn.DimDisabled(false).Key("cast-control").Label(btnLabel).Children(func() {
			ui.Text(c, btnLabel).Font(Mono).FontSize(9).TextColor(k.Ink).NoWrap()
		})
	})
}

// takeControl / stopControl ask the Mac to grant or end this device's control of
// a desktop-session-only card (card-control.ts). The grant is keyed on this
// device's proven paired identity there, not on anything sent here.
func (v *castView) takeControl() {
	if v.open {
		v.line.Send(map[string]any{"t": "take-control"})
	}
}

func (v *castView) stopControl() {
	if v.open {
		v.line.Send(map[string]any{"t": "stop-control"})
	}
	// Drop control and any in-progress gesture AT ONCE, so nothing already begun
	// keeps applying after release: no trailing move or press leaves the phone,
	// and the card is view-only immediately (the Mac also stops honouring it).
	v.controlHeld = false
	v.controlUntil = 0
	v.buttons = 0
	v.touch = touchGesture{}
	v.fingerDown = false
	v.fingered = false
}

// send binds input to the viewport's revision, and a pointer's to the frame it
// was aimed at (browser-stream.ts · streamInputAllowed): what only lets go may
// cross a hold, never a revision.
func (v *castView) send(msg map[string]any, pointer bool) {
	if !v.canDrive() && !(releaseKind(msg["t"]) && v.open && v.hasRev && v.frame != nil && v.frameRev == v.revision) {
		return
	}
	msg["revision"] = v.revision
	if pointer {
		msg["frameSeq"] = v.seq
	}
	v.line.Send(msg)
}

// mods is CDP's modifier bits (browser-stream.ts · modsOf).
func mods(m ui.Modifiers) int {
	n := 0
	if m&ui.Alt != 0 {
		n |= 1
	}
	if m&ui.Ctrl != 0 {
		n |= 2
	}
	if m&ui.Super != 0 {
		n |= 4
	}
	if m&ui.Shift != 0 {
		n |= 8
	}
	return n
}

var castKeys = map[ui.Key][2]string{
	ui.KeyEnter: {"Enter", "Enter"}, ui.KeyTab: {"Tab", "Tab"}, ui.KeyBackspace: {"Backspace", "Backspace"},
	ui.KeyEscape: {"Escape", "Escape"}, ui.KeyDelete: {"Delete", "Delete"}, ui.KeyHome: {"Home", "Home"},
	ui.KeyEnd: {"End", "End"}, ui.KeyPageUp: {"PageUp", "PageUp"}, ui.KeyPageDown: {"PageDown", "PageDown"},
	ui.KeyUp: {"ArrowUp", "ArrowUp"}, ui.KeyDown: {"ArrowDown", "ArrowDown"}, ui.KeyLeft: {"ArrowLeft", "ArrowLeft"},
	ui.KeyRight: {"ArrowRight", "ArrowRight"},
}

// view draws the page w×h and takes what is done on it.
func (v *castView) view(c *ui.Context, k Ink, label string, w, h float32) {
	v.viewWith(c, k, label, w, h, nil)
}

// viewWith is the frame with its own buttons over the page's foot right
// (MobileBrowserFrame.tsx · browser-frame-actions): the full view's hand-over.
func (v *castView) viewWith(c *ui.Context, k Ink, label string, w, h float32, actions func()) {
	ui.Box(c).Size(w, h).Children(func() {
		v.pageView(c, k, label, w, h)
		// The frame's buttons stand over the page, beside it in the tree rather than in it: the
		// page's own input handler takes every press on its box (as the renderer's buttons stop
		// the pointer reaching the page's handlers), so inside it they never got a click.
		ui.Row(c).Absolute().Right(8).Bottom(8).Gap(6).AlignItems(ui.Center).ZIndex(3).Children(func() {
			v.p3FrameKeys(c, k)
			if actions != nil {
				actions()
			}
		})
	})
}

// pageView is the page itself: its picture (or what the line is doing) and what is done on it.
func (v *castView) pageView(c *ui.Context, k Ink, label string, w, h float32) {
	v.fit(w, h)
	v.flushCopy(c)
	// The system's web view draws the page itself when it can; the line stays
	// open under it (the viewport, the agents' hold, the fallback).
	if v.native != nil && v.native(c, k, w, h) {
		v.showsFrames(true)
		return
	}
	v.showsFrames(false)
	pic, pw, ph := v.frame, v.frameW, v.frameH
	// What is drawn is letterboxed by its own size: the still's until a live frame's (onLoad · natural).
	dw, dh := pw, ph
	if pic == nil {
		pic = v.still
		if sz, ok := pic.(interface{ Size() (int, int) }); ok && pic != nil {
			iw, ih := sz.Size()
			dw, dh = float32(iw), float32(ih)
		}
	}
	// Where the frame stands in the view (contain), and a view point as a page point.
	fitRect := func() (x, y, fw, fh float32) {
		if pw <= 0 || ph <= 0 || v.w <= 0 {
			return 0, 0, w, h
		}
		sc := min(w/pw, h/ph)
		fw, fh = pw*sc, ph*sc
		return (w - fw) / 2, (h - fh) / 2, fw, fh
	}
	// A view point as a point of the frame's own pixels (viewToFramePoint);
	// the Mac takes them to the page's (cast-input.ts).
	toPage := func(x, y float32) (float64, float64) {
		fx, fy, fw, fh := fitRect()
		frameW, frameH := float64(pw), float64(ph)
		if frameW <= 0 || frameH <= 0 {
			frameW, frameH = float64(v.w), float64(v.h)
		}
		px, py := framePoint(float64(x), float64(y), float64(fx), float64(fy), float64(fw), float64(fh), frameW, frameH)
		return math.Round(px*10) / 10, math.Round(py*10) / 10
	}
	state := v.p6Surface(pic != nil)
	// AppKit can mark a mouse/trackpad event as touch, but MyGo's macOS
	// surface has no touchscreen contacts. The paired touch path is used
	// by touchscreen surfaces, including tests with touch preferences.
	macPointer := runtime.GOOS == "darwin" && c.Preferences().AnyPointer != ui.PointerCoarse
	// A test run types into the page once it holds control: a mapped press on the
	// field, then the keyboard's own text message — the very path p3Forward uses.
	// Set only by a loopback test run (COOKREW_CAST_TYPE), never on a real phone.
	if castTypeForTest != "" && !v.testTyped && v.canDrive() && pw > 0 && ph > 0 {
		cx, cy := float64(pw)*0.5, float64(ph)*0.25
		v.send(map[string]any{"t": "down", "x": cx, "y": cy}, true)
		v.send(map[string]any{"t": "up", "x": cx, "y": cy}, true)
		v.send(map[string]any{"t": "text", "text": castTypeForTest}, false)
		v.testTyped = true
	}
	ui.Box(c).Size(w, h).Children(func() {
		page := ui.Box(c).Size(w, h).Background(p6PhosBg).Clip().Focusable().Label(label).Children(func() {
			if pic != nil {
				// The page as a rounded sheet in its letterbox (.browser-frame-img).
				fx, fy, fw, fh := float32(0), float32(0), w, h
				if dw > 0 && dh > 0 {
					sc := min(w/dw, h/dh)
					fw, fh = dw*sc, dh*sc
					fx, fy = (w-fw)/2, (h-fh)/2
				}
				At(ui.Image(c, pic).Size(fw, fh).Fit(ui.Contain).Radius(k.R(10)).Clip(), float64(fx), float64(fy))
				// Who is acting on the page, over it (every host of a cast draws this one).
				if v.overlay != nil {
					v.overlay(c, fx, fy, fw, fh)
				}
			} else {
				// No picture yet: the browser's mark and what the line is doing (.browser-frame-loading).
				ui.Column(c).Absolute().Left(0).Top(0).Right(0).Bottom(0).AlignItems(ui.Center).Justify(ui.Center).Gap(8).Children(func() {
					ui.Box(c).Size(28, 28).Opacity(0.7).Children(func() {
						At(k.CrGlyph(c, "browser", k.Muted, 14), 0, 5)
					})
					ui.Text(c, Caps(p6StatusText[state])).Font(Mono).FontSize(10).LetterSpacing(1).TextColor(k.InkSoft).NoWrap()
				})
			}
			// The live dot keeps the corner to itself (.browser-frame-live).
			if state == "live" && v.device == nil {
				ui.Box(c).Absolute().Top(8).Right(8).Size(9, 9).Radius(k.R(4.5)).Background(p6LiveDot).ZIndex(2)
			}
		}).HandleInput(func(ev ui.InputEvent) bool {
			if !macPointer && v.fingerInput(ev) {
				return true // a finger is a touch on the page (touches below), not a mouse or a wheel
			}
			switch ev.Kind {
			case ui.InputPointerDown, ui.InputPointerUp:
				x, y := toPage(ev.X, ev.Y)
				t := "down"
				if ev.Kind == ui.InputPointerUp {
					t = "up"
					v.buttons = 0
				} else {
					v.buttons = 1 << ev.Button
				}
				msg := map[string]any{"t": t, "x": x, "y": y}
				if ev.Clicks > 1 {
					msg["count"] = ev.Clicks
				}
				if ev.Button == 1 {
					msg["button"] = "right"
				} else if ev.Button == 2 {
					msg["button"] = "middle"
				}
				if m := mods(ev.Mods); m != 0 {
					msg["mods"] = m
				}
				v.send(msg, true)
				return true
			case ui.InputPointerMove:
				x, y := toPage(ev.X, ev.Y)
				msg := map[string]any{"t": "move", "x": x, "y": y}
				if held := v.buttons & 7; held > 0 {
					msg["buttons"] = held
				}
				v.send(msg, true)
				return true
			case ui.InputScroll:
				x, y := toPage(ev.X, ev.Y)
				msg := map[string]any{"t": "wheel", "x": x, "y": y, "dy": ev.DY}
				if ev.DX != 0 {
					msg["dx"] = ev.DX
				}
				v.send(msg, true)
				return true
			case ui.InputCommand:
				return v.editCommand(c, ev.Text) // the Edit menu's ⌘C, ⌘A, ⌘V… (cast_edit.go)
			case ui.InputText:
				if ev.Text != "" {
					t := ev.Text
					if len(t) > 4096 {
						t = t[:4096]
					}
					v.send(map[string]any{"t": "text", "text": t}, false)
				}
				return true
			case ui.InputKeyDown:
				name, ok := castKeys[ev.Key]
				m := mods(ev.Mods)
				if !ok {
					if ev.Key >= ui.KeyA && ev.Key <= ui.KeyZ && m&(2|4) != 0 {
						l := string(rune('a' + (ev.Key - ui.KeyA)))
						name, ok = [2]string{l, "Key" + string(rune('A'+(ev.Key-ui.KeyA)))}, true
					}
				}
				if !ok {
					return false
				}
				msg := map[string]any{"t": "key", "key": name[0], "code": name[1]}
				if m != 0 {
					msg["mods"] = m
				}
				v.send(msg, false)
				return true
			}
			return false
		})
		v.touches(page.Touches(), toPage)
		v.controlBar(c, k, w, h)
	})
}

// The frame's own surface (styles.css · .browser-frame: var(--phos-bg)) and
// its live dot (.browser-frame-live: var(--hp)).
var (
	p6PhosBg  = ui.RGB(0x14, 0x11, 0x0a)
	p6LiveDot = ui.RGB(0x6b, 0xbe, 0x58)
)

// p6StatusText is what the frame says it is showing (MobileBrowserFrame.tsx · STREAM_STATUS_TEXT).
var p6StatusText = map[string]string{
	"idle":        "browser stream idle",
	"loading":     "loading live browser view",
	"live":        "live browser view",
	"stalled":     "live browser view stalled",
	"fallback":    "browser preview",
	"unavailable": "live browser view unavailable",
}

// p6Surface is the frame's state (browser-stream.ts · streamSurfaceState, the
// headless stream's: its fallback is the neutral surface, not a thumb): a line
// that never came or went is unavailable; open, it is loading until a frame
// lands, then live; a frame held after the line dropped is stalled.
func (v *castView) p6Surface(picture bool) string {
	switch {
	case v.open && v.frame != nil:
		return "live"
	case v.ended && v.frame != nil && picture:
		return "stalled"
	case v.ended:
		return "unavailable"
	}
	return "loading"
}
