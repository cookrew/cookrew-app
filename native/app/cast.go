package app

import (
	"context"
	"image"
	"math"
	"runtime"
	"strings"
	"sync/atomic"
	"time"

	"github.com/cookrew/cookrew-app/native/core/h264dec"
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
	screen  bool          // the card is a screen or a window, not a page: its words name no browser
	src     source.Source // the source this cast was opened on: a new one is a new cast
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
	pixels     float32  // this window's pixels to a point, as last drawn (0 before)
	scaleMax   float64  // the sharpest the Mac lets this viewer ask, as it last said (0: it has not yet)
	askedScale float64  // the scale last offered
	err        string
	cancel     context.CancelFunc
	buttons    int
	touch      touchGesture // the fingers on the page (cast_touch.go)
	tap        tapWatch     // the finger that may be a tap on a field (p3_fields.go)
	fingered   bool         // the last press was a finger's: its scrolls are its own
	fingerDown bool         // a finger presses the page now
	device     *useStatus   // a screen card's t:"status" (use_overlay.go)
	frameAt    float64      // when the last frame was painted, ms
	kbd        p3Keyboard   // the phone's keyboard on the page (p3_keyboard.go)
	fields     *castFields  // where the page's text fields are, as last told (p3_fields.go)
	copied     string       // what the page copied, for this Mac's clipboard (cast_edit.go)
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
	// video is the line's H.264, once the Mac sends it (cast_video.go).
	video atomic.Pointer[castVideo]
	// meter keeps the line's numbers for the Mac's cast-stats log (cast_stats.go).
	meter *castMeter
	mark  castMark   // the corner that tells the line (cast_line_mark.go)
	hand  screenHand // the fingers on a computer's screen (cast_screen_fingers.go)
	zoom  castZoom   // how near its picture is (cast_zoom.go)
	zoomH float32    // the view's height as last drawn
	shows castShows  // how large its picture is shown, as the machine is told (cast_zoom.go)
	sight castSight  // whether anybody can see it (cast_sight.go)
	ring  tapRing    // where a finger last tapped it (cast_ring.go)
	// The watch's waits and the decoder maker as the view took them when it opened: its goroutines
	// read these and never the package's vars, which a test sets (cast_watch.go, cast_video.go).
	pace    castPace
	decoder func() (h264dec.Decoder, error)
	// What the view knows of its pictures stopping (cast_watch.go): the watch, and what it says.
	watch     castWatch
	away      atomic.Bool // the line is being dialled again
	resuming  bool        // the same, for the view
	redialled bool        // this view stands for one whose line ended
	awaySince time.Time
	waiting   bool // the machine is there and its picture is not
	// path is the badge of the line this page is watched over (pathView), set by the store.
	path func() p7PathView
	// What the view offers, for its line's dial (askAtDial): kept once its size has stood a moment
	// (settleAsk), and askKnown closed with it (askTold). stood is its size at the last look, since stoodAt.
	dialAsk  atomic.Pointer[source.CastAsk]
	askKnown chan struct{}
	askTold  bool
	stood    gridSize
	stoodAt  time.Time
}

type castOut struct{ line source.CastLine }

// castOf is the full view's browser stream, opened on first sight.
func (s *Store) castOf(id string) *castView { return s.castFor(id, "") }

// castFor is the stream of one tab of a card. The renderer mounts a frame per
// tab and only the open tab's (BrowserLayer.tsx · BrowserTabView, keyed by the
// tab): switching tabs ends one stream and starts the next, which the Mac
// attaches to the page now in front. One stream for the card kept painting the
// tab left behind.
//
// The store holds ONE stream (owner 12-25): an artifact shows its real page in its card or in
// full screen, one at a time, so there is no second surface to keep a page warm for. Asking
// for it is what keeps it: a page no card asked for is let go (artifact_pane.go · castSweep).
func (s *Store) castFor(id, tab string) *castView {
	s.castAsked = true
	return s.castForAt(&s.cast, id, tab)
}

// castForAt is the stream a slot holds for a tab of a card, dialled when it holds another.
func (s *Store) castForAt(slot **castView, id, tab string) *castView {
	prev := *slot
	if prev != nil && prev.id == id && prev.tab == tab && prev.src == s.src {
		return prev
	}
	closeCastAt(slot)
	// Keep the old picture while switching tabs of this card, not another card.
	if prev != nil && (prev.id != id || prev.src != s.src) {
		prev = nil
	}
	return s.openCastAt(slot, id, tab, prev)
}

// openCast dials a card's stream. prev is the line this one replaces after it
// dropped: its picture stays up until the new line paints (useBrowserStream.ts ·
// keepFrameRef), and its attempts count on.
func (s *Store) openCast(id, tab string, prev *castView) *castView {
	return s.openCastAt(&s.cast, id, tab, prev)
}

func (s *Store) openCastAt(slot **castView, id, tab string, prev *castView) *castView {
	// A file artifact has no page to stream: its face stands where the page would (file_face.go).
	if card := s.itemCard(id); isFileCard(card) {
		v := &castView{id: id, tab: tab, ended: true, src: s.src}
		v.native = func(c *ui.Context, k Ink, w, h float32) bool {
			if now := s.itemCard(id); isFileCard(now) {
				s.fileView(c, k, now, w, h)
				return true
			}
			return false
		}
		*slot = v
		return v
	}
	// A card of another machine's screen streams nothing here: its face is the way in (machine_screen.go).
	if machine, far, ok := machineScreenCard(s.itemCard(id)); ok {
		v := &castView{id: id, tab: tab, ended: true, src: s.src, screen: true}
		v.native = func(c *ui.Context, k Ink, w, h float32) bool {
			s.machineScreenFace(c, k, machine, far, w, h)
			return true
		}
		*slot = v
		return v
	}
	casts, ok := s.src.(source.Casts)
	if !ok || s.noCast {
		// A bridge with no stream to give (the demo's, browser-stream.ts · the
		// demo client): the frame stands on its unavailable surface.
		return &castView{id: id, tab: tab, ended: true, screen: isScreenCard(s.itemCard(id))}
	}
	ctx, cancel := context.WithCancel(s.ctx)
	v := &castView{id: id, tab: tab, cancel: cancel, src: s.src, meter: newCastMeter(nowMs()), screen: isScreenCard(s.itemCard(id)),
		pace: castPaceFor(prev), decoder: castDecoderFor(prev), askKnown: make(chan struct{})}
	v.overlay = func(c *ui.Context, fx, fy, fw, fh float32) { s.drawCursors(c, id, fx, fy, fw, fh) }
	v.native = s.nativeFor(v)
	v.path = s.pathView
	if prev != nil {
		v.mark = prev.mark // a view opened again because its line moved says the move
		if prev.tab == tab {
			v.zoom, v.shows, v.pixels = prev.zoom, prev.shows, prev.pixels
		}
		v.attempt = prev.attempt + 1
		v.still = prev.still
		v.err = prev.err // the reason stays up while the line is dialled again
		if prev.frame != nil {
			v.still = prev.frame // the last picture, not live: no input is bound to it
		}
	}
	*slot = v
	// Every s.update builds the whole view again (mygo's Window.Update), so what
	// the view does not draw stays off it (passOver).
	v.retake = func(m map[string]any) {
		// Pictures are decoded off the UI thread; the rest is read there.
		var img ui.ImageSource
		var iw, ih float32
		if pic, ok := m["$picture"].(*image.RGBA); ok && pic != nil {
			// A picture the H.264 decoder made (cast_video.go), at the chunk's frame size.
			img = ui.NewBitmap(pic)
			w, _ := num(m, "w")
			h, _ := num(m, "h")
			iw, ih = float32(w), float32(h)
		} else if m["t"] == "frame" {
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
			if *slot == v {
				v.take(m, img, iw, ih)
			}
		})
	}
	v.line = casts.OpenCast(id, source.CastHandlers{
		H264: h264dec.Available(),
		// A picture of this screen kept from the line before is a better one to wait with than a small one.
		Preview: v.screen && v.still == nil,
		Ask:     v.askAtDial,
		OnOpen: func() {
			s.update(func() {
				if *slot == v {
					v.open = true
					v.sightOpen()
					v.offer(true)
					// A line across the relay takes H.264 where this system decodes it (cast-video.ts).
					if castVideoWanted(v.line) {
						v.line.Send(map[string]any{"t": "codecs", "h264": true})
					}
				}
			})
		},
		OnMessage: func(m map[string]any) {
			kind := m["t"]
			if kind == "frame" || kind == "vframe" {
				seq, _ := num(m, "seq")
				v.meter.frame(int(seq), msgBytes(m), kind == "vframe", nowMs())
			}
			if kind == "frame" || kind == "vframe" || kind == "same" {
				v.watch.heard(kind == "vframe", time.Now())
			}
			if kind == "frame" {
				v.watch.made() // a whole picture: whatever chunk was owed is past
			}
			if kind == "vframe" {
				if cv := v.video.Load(); cv != nil {
					v.meter.queued()
					cv.enqueue(queuedChunk{m, nowMs()}, func(q queuedChunk) { v.decode(cv, q) })
				}
				return
			}
			if m = v.videoMessage(m); m != nil && !v.passOver(m) {
				v.retake(m)
			}
		},
		OnBeat: v.watch.beat,
		OnResuming: func(on bool) {
			v.away.Store(on)
			v.watch.anew()
			s.update(func() {
				if *slot == v {
					v.resuming = on
				}
			})
		},
		OnClose: func() {
			if cv := v.video.Swap(nil); cv != nil {
				cv.close()
			}
			s.update(func() {
				if *slot != v {
					return
				}
				v.open, v.ended = false, true
				v.sightGone()
				// The Mac ends a card's lines when its page is replaced (browser-cast-ipc.ts ·
				// drop: "each reopens on the new one"), and a line can drop on its own: dial
				// again by itself, as useBrowserStream.ts · fail does, the last picture kept.
				time.AfterFunc(castRedial(v.attempt), func() {
					if ctx.Err() != nil {
						return
					}
					s.update(func() {
						if *slot == v && v.ended {
							v.cancel()
							s.openCastAt(slot, v.id, v.tab, v).redialled = true
						}
					})
				})
			})
		},
	})
	v.out.Store(&castOut{v.line})
	go v.watchPictures(ctx, func(waiting bool) {
		s.update(func() {
			if *slot == v {
				v.waiting = waiting
			}
		})
	})
	go v.reportStats(ctx, time.Duration(castStatsEvery)*time.Millisecond)
	go followCastLine(ctx, v.line, castLineLook, func() {
		s.update(func() {
			if *slot == v && !v.ended {
				v.cancel()
				s.openCastAt(slot, v.id, v.tab, v).attempt = v.attempt // a move is no failed dial
			}
		})
	})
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
				if *slot == v {
					v.still = img
				}
			})
		}
	}()
	return v
}

// decode takes one chunk on the decoder's goroutine: the picture it makes goes to the view.
func (v *castView) decode(cv *castVideo, q queuedChunk) {
	v.meter.dequeued(nowMs() - q.at)
	if v.video.Load() != cv {
		return // the receiver was made anew: this one's chunks are done with
	}
	m := v.videoMessage(q.m)
	if m == nil {
		return
	}
	v.watch.made()
	seq, _ := num(m, "seq")
	v.meter.decoded(int(seq), nowMs())
	if !v.passOver(m) {
		v.retake(m)
	}
}

// castRedial is browser-stream.ts · reconnectDelayMs: 1 s doubling, 10 s at most.
func castRedial(attempt int) time.Duration {
	return time.Duration(min(10_000, 1000<<max(0, min(attempt, 4)))) * time.Millisecond
}

func (s *Store) closeCast() { closeCastAt(&s.cast) }

// closeCastAt ends the cast a slot holds.
func closeCastAt(slot **castView) {
	v := *slot
	if v == nil {
		return
	}
	*slot = nil
	v.sightGone()
	if v.cancel != nil {
		v.cancel()
	}
	if v.line != nil {
		v.line.Close()
	}
	if cv := v.video.Swap(nil); cv != nil {
		cv.close() // the decoder holds the system's memory, not Go's
	}
}

func num(m map[string]any, key string) (float64, bool) {
	v, ok := m[key].(float64)
	return v, ok && !math.IsNaN(v) && !math.IsInf(v, 0)
}

// receipt tells the cast a frame was drawn or passed over. A picture that came as an H.264 chunk
// has none: its chunk was acknowledged as it arrived (cast_video.go), and the Mac paces by that alone.
func receipt(line source.CastLine, m map[string]any, seq int) {
	if m["$picture"] == nil {
		line.Send(map[string]any{"t": "painted", "seq": seq})
	}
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
		v.meter.paint(int(seq), nowMs())
		receipt(out.line, m, int(seq))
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
		// A new line (or the same card again): it knows nothing of a watch asked on the last one.
		v.kbd.watching, v.fields = false, nil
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
		// A Mac from before it said how sharp a viewer may ask (no scaleMax) allows 1.
		if v.scaleMax, _ = num(m, "scaleMax"); v.scaleMax == 0 {
			v.scaleMax = 1
		}
		if v.asked.cols > 0 && (v.asked.cols != v.w || v.asked.rows != v.h || v.scale() > 1) {
			v.offer(false)
		} else {
			v.rescale() // it asked for its window's own before it was told, and is allowed less
		}
	case "video":
		// An H.264 viewer on the relay may be sharper than a JPEG one, and back (cast-viewer.ts · allowedScale).
		if most, ok := num(m, "scaleMax"); ok {
			v.scaleMax = most
			v.rescale()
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
			v.frame, v.seq, v.waiting = img, int(seq), false
			if v.screen && v.frameW > 0 && v.frameW != iw && v.fields != nil {
				f := v.fields.onFrame(float64(iw / v.frameW)) // the same screen, captured at another size
				v.fields = &f
			}
			v.frameW, v.frameH = iw, ih
			rev, ok := num(m, "revision")
			if meta, isMap := m["meta"].(map[string]any); !ok && isMap {
				rev, ok = num(meta, "revision")
			}
			v.hand.framed(m)
			if ok {
				v.frameRev = int(rev)
			}
		}
		receipt(v.line, m, int(seq)) // drawn or passed over, the cast is paced by it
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
	case "fields":
		if f, ok := parseCastFields(m); ok {
			v.tookFields(f, nowMs()) // a field's focus raises the keyboard (p3_fields.go)
		}
	}
	if m["t"] == "frame" && img != nil {
		v.frameAt = nowMs()
		v.err = ""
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
	msg := map[string]any{"t": "viewport-offer", "width": v.asked.cols, "height": v.asked.rows, "mobile": false}
	v.askedScale = v.scale()
	if v.saysScale(v.askedScale) {
		msg["scale"] = v.askedScale
	}
	v.meter.sharpness(float64(v.pixels), v.askedScale)
	v.line.Send(msg)
}

// saysScale is whether an offer says this scale: a page's above 1, a screen's once its window is drawn.
func (v *castView) saysScale(scale float64) bool { return scale > 1 || v.screen && v.pixels > 0 }

// castSizeStood is how long a view's size has stood when its line's dial says it. A view is sized as it
// is built and learns its window's pixels as it is drawn, both a moment after it opened its line
// (openCastAt); and one still being laid out (its sheet opening, a keyboard leaving) would say a size it
// does not keep, which the page would take before the next.
const castSizeStood = 40 * time.Millisecond

// settleAsk keeps what the view offers for its line's dial, once its size has stood castSizeStood: it
// looks again until then. A view whose size keeps changing says nothing as it dials, and offers once
// its line is open, as every view did.
func (v *castView) settleAsk(c *ui.Context) {
	if v.askTold || v.askKnown == nil || v.asked.cols == 0 {
		return
	}
	now := c.Now()
	if v.asked != v.stood {
		v.stood, v.stoodAt = v.asked, now
	}
	if left := castSizeStood - now.Sub(v.stoodAt); left > 0 {
		c.After(left)
		return
	}
	ask := source.CastAsk{W: v.asked.cols, H: v.asked.rows}
	if scale := v.scale(); v.saysScale(scale) {
		ask.Scale = scale
	}
	v.dialAsk.Store(&ask)
	v.askTold = true
	close(v.askKnown)
}

// askAtDial is the view's first offer, said in the address its line dials (source.CastHandlers.Ask): the
// machine makes the first picture for it. An offer on the open line comes a round trip later, after a
// first picture at the size the page was left at: a key frame nobody keeps, and the one kept behind it.
// It runs on the line's goroutine, and waits castSizeWait at most for the view's size to stand: a few
// frames, against the round trip it saves.
func (v *castView) askAtDial(ctx context.Context) source.CastAsk {
	wait := time.NewTimer(v.pace.sizeWait)
	defer wait.Stop()
	select {
	case <-v.askKnown:
	case <-wait.C:
	case <-ctx.Done():
	}
	if ask := v.dialAsk.Load(); ask != nil {
		return *ask
	}
	return source.CastAsk{}
}

// castScaleMost is the sharpest a page is ever asked for (cast-viewport.ts · VIEWPORT_SCALE_MAX).
const castScaleMost = 3

// scale is the device pixels to a page point a view from afar asks for (useBrowserStream.ts ·
// viewportAsk, browser-stream.ts · viewScale): its window's own in half steps, up to what the Mac
// allows it. This Mac's own window asks none: its frames stay 1x.
//
// Until the Mac has said what it allows, the view asks for its window's own: the Mac holds every
// ask to what it allows as it arrives (cast-viewer.ts · allowedScale). Asked at 1 until then, a
// page the same phone had left sharp could be made plain and sharp again as its next view opened,
// and every size a page takes is a key frame on the line (two offers and three key frames as five
// views opened, cast-stats 2026-12-28 and 12-29).
func (v *castView) scale() float64 {
	if v.screen {
		return v.shownScale()
	}
	if r, ok := v.line.(interface{ Remote() bool }); !ok || !r.Remote() {
		return 1
	}
	most := v.scaleMax
	if most == 0 {
		most = castScaleMost
	}
	return max(1, min(most, math.Round(float64(v.pixels)*2)/2))
}

// rescale offers the page again when the scale to ask is no longer the one asked.
func (v *castView) rescale() {
	if v.askedScale != 0 && v.scale() != v.askedScale {
		v.offer(false)
	}
}

// drawnAt is the window drawing the page at this many pixels to a point, with the frame it holds.
func (v *castView) drawnAt(pixels float32) {
	if v.frame != nil {
		v.meter.paint(v.seq, nowMs()) // once for each: it is known by its arrival
	}
	if pixels != v.pixels {
		v.pixels = pixels
		v.rescale()
	}
}

// canDrive is browser-stream.ts · streamCanDrive: a live frame of the viewport now.
func (v *castView) canDrive() bool {
	return v.open && v.frame != nil && v.hasRev && !v.agentHeld && !v.moving && v.frameRev == v.revision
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
	if v.meter != nil {
		v.meter.input(nowMs())
	}
}

// reportStats sends the line's numbers every castStatsEvery while the cast is
// open (cast-stats-meter.ts · CAST_STATS_EVERY_MS); a stretch with no frame says nothing.
func (v *castView) reportStats(ctx context.Context, every time.Duration) {
	tick := time.NewTicker(every)
	defer tick.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-tick.C:
			out := v.out.Load()
			if out == nil || out.line == nil {
				continue
			}
			if r := v.meter.report(nowMs(), castStatsLine(out.line)); r != nil {
				out.line.Send(r)
			}
		}
	}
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
		v.lineMark(c, k)
		v.pictureLine(c, k, w)
		// The frame's buttons stand over the page, beside it in the tree rather than in it: the
		// page's own input handler takes every press on its box (as the renderer's buttons stop
		// the pointer reaching the page's handlers), so inside it they never got a click.
		ui.Row(c).Absolute().Right(8).Bottom(8 + v.keysOver(c)).Gap(6).AlignItems(ui.Center).ZIndex(3).Children(func() {
			v.fitKey(c, k)
			v.p3FrameKeys(c, k)
			if actions != nil {
				actions()
			}
		})
	})
}

// pageView is the page itself: its picture (or what the line is doing) and what is done on it.
func (v *castView) pageView(c *ui.Context, k Ink, label string, w, h float32) {
	v.windowHidden(c.WindowHidden())
	v.fit(w, h)
	v.settleAsk(c)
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
	v.keepTypedInView(h)
	// Where the frame stands in the view (contain, or nearer), and a view point as a page point.
	fitRect := func() (x, y, fw, fh float32) {
		if pw <= 0 || ph <= 0 || v.w <= 0 {
			return 0, 0, w, h
		}
		return v.zoom.place(w, h, pw, ph)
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
	page := ui.Box(c).Size(w, h).Background(p6PhosBg).Clip().Focusable().Label(label).Draw(func(p *ui.Painter, _ ui.Rect) { v.drawnAt(p.Scale()) }).Children(func() {
		if pic != nil {
			// The page as a rounded sheet in its letterbox (.browser-frame-img).
			fx, fy, fw, fh := v.zoom.place(w, h, dw, dh)
			At(ui.Image(c, pic).Size(fw, fh).Fit(ui.Contain).Radius(k.R(10)).Clip(), float64(fx), float64(fy))
			// Who is acting on the page, over it (every host of a cast draws this one).
			if v.overlay != nil {
				v.overlay(c, fx, fy, fw, fh)
			}
			v.drawRing(c, fx, fy, fw, fh)
		} else {
			// No picture yet: the browser's mark and what the line is doing (.browser-frame-loading).
			ui.Column(c).Absolute().Left(0).Top(0).Right(0).Bottom(0).AlignItems(ui.Center).Justify(ui.Center).Gap(8).Children(func() {
				ui.Box(c).Size(28, 28).Opacity(0.7).Children(func() {
					At(k.CrGlyph(c, "browser", p6PhosInk, 14), 0, 5)
				})
				ui.Text(c, Caps(p6StatusWords(state, v.screen))).Font(Mono).FontSize(10).LetterSpacing(1).TextColor(p6PhosInk).NoWrap()
				// The host said why it has no picture (cast-viewer.ts · fail): said, not left at "loading".
				if v.err != "" {
					ui.Text(c, v.err).Font(Mono).FontSize(11).LineHeight(1.4).TextColor(p6PhosInk).Wrap().TextAlign(ui.Center).MaxWidth(max(w-48, 120))
				}
			})
		}
		// The live dot keeps the corner to itself (.browser-frame-live).
		if state == "live" && v.device == nil && castStatsLine(v.line) == "port" { // from afar, it tells the line (lineMark)
			ui.Box(c).Absolute().Top(8).Right(8).Size(9, 9).Radius(k.R(4.5)).Background(p6LiveDot).ZIndex(2)
		}
	}).HandleInput(func(ev ui.InputEvent) bool {
		if ev.Kind == ui.InputPointerDown {
			v.mark.opened = time.Time{} // back to the page: the corner closes, the press goes on
		}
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
				if !ok && m&(2|4) != 0 && v.isComputer() && v.device.Input {
					name, ok = signOrDigit(ev.Key)
				}
			}
			if !ok {
				return false
			}
			msg := map[string]any{"t": "key", "key": name[0], "code": name[1]}
			if m != 0 {
				msg["mods"] = m
			}
			if macPointer && m&p3Ctrl != 0 && v.isComputer() {
				msg["control"] = true // a Mac's keyboard has both keys, and this one is Control
			}
			v.send(msg, false)
			return true
		}
		return false
	})
	if v.isComputer() {
		v.screenFingers(c, page.Touches(), page.LongPressed(), toPage, castStand{w, h, pw, ph})
		return
	}
	v.touches(page.Touches(), toPage)
}

// The frame's own surface (styles.css · .browser-frame: var(--phos-bg)) and
// its live dot (.browser-frame-live: var(--hp)). The plate is dark in every
// skin, so its words and mark are one light ink of its own, never the skin's.
var (
	p6PhosBg  = ui.RGB(0x14, 0x11, 0x0a)
	p6PhosInk = ui.RGB(0x9a, 0x94, 0x88)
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

// p6StatusWords is the frame's line for a state: a screen or a window is no
// browser, so its line leaves the word out ("live view unavailable").
func p6StatusWords(state string, screen bool) string {
	words := p6StatusText[state]
	if screen {
		return strings.Replace(words, "browser ", "", 1)
	}
	return words
}

// isScreenCard is a card whose page is a use and no web page: a screen, a
// window, a phone or a camera (shared/use-url.ts · UseKind). The page is the
// card's active tab: a tab of a web card may name a screen.
func isScreenCard(card *Card) bool {
	if card == nil {
		return false
	}
	address := activeBrowserTab(*card).URL
	for _, scheme := range []string{"screen://", "window://", "adb://", "vphone://", "cam://"} {
		if strings.HasPrefix(address, scheme) {
			return true
		}
	}
	return false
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
