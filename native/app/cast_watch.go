package app

import (
	"context"
	"sync"
	"time"

	"github.com/egoist/mygo/ui"
)

// THE VIEW TELLS THE TRUTH ABOUT ITS PICTURE. A picture stays up while its line is dialled again
// (25 s at most) and when the pictures stop on an open line, and nothing said it was an old one.
// Two things are told apart here, each by what the machine itself says once a second or oftener:
//
//   - pictures came and none could be drawn: the machine sent chunks and the decoder made nothing
//     of them (castOwedFor). A key frame is asked for, then the decoder is made anew, and after
//     castVideoGiveUpAfter of those the view takes JPEG again, as with a decoder that says it failed;
//   - the machine beats and says nothing of a picture. A page or a screen at rest is said to stand
//     (`same`) every 750 ms, so castSilentBeats beats without a word are no still page. The beats
//     come in order behind the pictures: a slow line delays both, and is not taken for silence.
//
// A line to this Mac's own daemon has neither beat nor bridge, and is not watched.

const (
	castSilentBeats = 5
	castAskEvery    = 5 * time.Second
	castAwayFor     = time.Second // a line back sooner than this is not worth a word
)

// Vars so a test need not wait. A view takes them once, as it opens (castPaceFor): its watcher
// runs on beside the test that set them, and reads the view's own.
var (
	castWatchEvery = 500 * time.Millisecond // how often a view looks at its pictures
	castOwedFor    = 2 * time.Second        // chunks came and no picture: said, and a key frame asked for
	castRebuildFor = 6 * time.Second        // still none: the decoder is made anew, and again after as long
	castSizeWait   = 120 * time.Millisecond // how long a line's dial waits for its view's size to stand (cast.go · askAtDial)
)

// castPace is those as a view took them when it opened.
type castPace struct{ every, owedFor, rebuildFor, sizeWait time.Duration }

func castPaceNow() castPace {
	return castPace{castWatchEvery, castOwedFor, castRebuildFor, castSizeWait}
}

// castPaceFor is the pace of a view that opens: the vars as they stand, or what the view it
// stands for opened with.
func castPaceFor(prev *castView) castPace {
	if prev != nil && prev.pace.every > 0 {
		return prev.pace
	}
	return castPaceNow()
}

// castWatch is what a view last heard of its pictures. Safe from any goroutine.
type castWatch struct {
	mu        sync.Mutex
	beats     int       // the machine's beats since it last said anything of a picture
	owedAt    time.Time // the first chunk that came since the last picture made, zero for none
	askedAt   time.Time
	rebuiltAt time.Time
	rebuilds  int // decoders made anew since the last picture
}

// heard is a word of a picture from the machine: one sent (a chunk is owed until it makes a
// picture), or that the last one stands.
func (w *castWatch) heard(chunk bool, now time.Time) {
	w.mu.Lock()
	defer w.mu.Unlock()
	w.beats = 0
	if chunk && w.owedAt.IsZero() {
		w.owedAt = now
	}
}

// made is a picture made of a chunk.
func (w *castWatch) made() {
	w.mu.Lock()
	defer w.mu.Unlock()
	w.owedAt, w.rebuilds = time.Time{}, 0
}

func (w *castWatch) beat() {
	w.mu.Lock()
	defer w.mu.Unlock()
	w.beats++
}

// anew forgets it all: another line, another chain.
func (w *castWatch) anew() {
	w.mu.Lock()
	defer w.mu.Unlock()
	w.beats, w.owedAt = 0, time.Time{}
}

// look says whether the picture shown is waited for, and what to do about it now.
func (w *castWatch) look(now time.Time, p castPace) (waiting, ask, rebuild, giveUp bool) {
	w.mu.Lock()
	defer w.mu.Unlock()
	owed := time.Duration(0)
	if !w.owedAt.IsZero() {
		owed = now.Sub(w.owedAt)
	}
	if owed < p.owedFor && w.beats < castSilentBeats {
		return false, false, false, false
	}
	if owed >= p.rebuildFor && now.Sub(w.rebuiltAt) >= p.rebuildFor {
		w.rebuiltAt, rebuild = now, true
		w.rebuilds++
		giveUp = w.rebuilds > castVideoGiveUpAfter
	}
	if rebuild || now.Sub(w.askedAt) >= castAskEvery {
		w.askedAt, ask = now, true
	}
	return true, ask, rebuild, giveUp
}

// watchPictures looks at a view's pictures while its line lives. tell is told when what the view
// says of them changes.
func (v *castView) watchPictures(ctx context.Context, tell func(waiting bool)) {
	if !castVideoLine(v.line) {
		return
	}
	tick := time.NewTicker(v.pace.every)
	defer tick.Stop()
	was := false
	for {
		select {
		case <-ctx.Done():
			return
		case <-tick.C:
		}
		if v.away.Load() || v.unseen() {
			// The line itself is on its way back, and that is what is said; or nobody looks, and
			// the machine sends no picture.
			v.watch.anew()
		}
		waiting, ask, rebuild, giveUp := v.watch.look(time.Now(), v.pace)
		if cv := v.video.Load(); rebuild && cv != nil {
			next := v.newVideo()
			if giveUp {
				next = nil
				v.line.Send(map[string]any{"t": "codecs", "h264": false})
			}
			if v.video.CompareAndSwap(cv, next) {
				v.meter.emptied()
				cv.close()
			}
		}
		if ask {
			v.line.Send(map[string]any{"t": "vkey"})
		}
		if waiting != was {
			was = waiting
			tell(waiting)
		}
	}
}

// connection is what a view says of its line, a key of connectionWords: its picture is live, the
// line is dialled again, or the machine is there and the picture is waited for.
func (v *castView) connection(c *ui.Context) string {
	if v.ended || v.redialled && v.frame == nil {
		return "reconnecting"
	}
	if !v.resuming {
		v.awaySince = time.Time{}
	} else {
		if v.awaySince.IsZero() {
			v.awaySince = c.Now()
		}
		if left := castAwayFor - c.Now().Sub(v.awaySince); left > 0 {
			c.After(left)
		} else {
			return "reconnecting"
		}
	}
	// A device at rest or gone says so itself (deviceLine): no picture is due.
	if v.waiting && (v.device == nil || v.device.State == "live") {
		return "stalled"
	}
	return "live"
}

// pictureLine says over a page's last picture that it is not the page now: the pill a screen's
// card has for its device (use_overlay.go), with the words its bar has for the line.
func (v *castView) pictureLine(c *ui.Context, k Ink, w float32) {
	said := v.connection(c)
	if said == "live" || v.device != nil || v.frame == nil && v.still == nil || v.nativeOn.Load() {
		steadyGap(c)
		return
	}
	words := connectionWords[said]
	ui.Row(c).Absolute().Left(0).Top(10).Width(w).Justify(ui.Center).ZIndex(2).PassThrough().Children(func() {
		ui.Box(c).Padding(4, 10).Radius(k.R(10)).Background(ui.RGBA(20, 20, 24, .94)).Border(1, ui.RGBA(255, 255, 255, .18)).
			Role(ui.RoleStatus).Label(words).Children(func() {
			ui.Text(c, words).Font(rpFace).FontSize(12).FontWeight(600).LineHeight(1.35).TextColor(rpInk).NoWrap()
		})
	})
}
