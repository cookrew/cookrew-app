package app

import (
	"fmt"
	"strings"
	"time"

	"github.com/egoist/mygo/ui"
)

// THE LIVE DOT TELLS THE LINE. A view of a page from afar crosses the relay or goes direct, and
// nothing on the page said which. The dot is the badge's (p7_path_badge.go · pathView, the same
// one the header wears), its word stands beside it for a while when the line changes, and a press
// says the line in full with what the view measures of it. This Mac's own window has no line to
// tell: its dot stays as it was.

const (
	castMarkWordFor  = 5 * time.Second // the word of a line that changed stands this long
	castMarkPlateFor = 8 * time.Second // and the line in full this long, unless the page is pressed
	// The corner that takes the press at rest: small, as a page's own menu often stands beside it.
	castMarkZone = 26
)

// castMark is what the corner shows now.
type castMark struct {
	word    string    // the line as last drawn
	changed time.Time // when it became another, zero while it has not
	asked   bool      // the line was just asked for in full
	opened  time.Time // when it was, zero while it is not shown
}

// castNumbers is what the view measures of its line: how the pictures come, how many a second,
// and the round trip once one was timed.
func castNumbers(h264 bool, fps float64, trip time.Duration) string {
	codec := "JPEG"
	if h264 {
		codec = "H.264"
	}
	out := []string{codec, "still"}
	if fps >= 1 {
		out[1] = fmt.Sprintf("%.0f fps", fps)
	}
	if trip > 0 {
		out = append(out, fmt.Sprintf("%d ms", max(1, trip.Milliseconds())))
	}
	return strings.Join(out, " · ")
}

// lineMark draws the corner of a page watched from afar, over the page and beside it in the tree.
func (v *castView) lineMark(c *ui.Context, k Ink) {
	if v.path == nil || castStatsLine(v.line) == "port" || !v.open || v.frame == nil || v.device != nil || v.nativeOn.Load() {
		steadyGap(c)
		return
	}
	line, now := v.path(), c.Now()
	// Looking for a way, or none at all, is the link's health and no other line.
	if line.word != v.mark.word && line.state != "PROBING" && line.state != "OFFLINE" {
		if v.mark.word != "" {
			v.mark.changed = now
		}
		v.mark.word = line.word
	}
	if v.mark.asked {
		v.mark.asked, v.mark.opened = false, now
	}
	// left is what remains of d since at; the view is drawn again when it is over.
	left := func(at time.Time, d time.Duration) bool {
		rest := d - now.Sub(at)
		if at.IsZero() || rest <= 0 {
			return false
		}
		c.After(rest)
		return true
	}
	full := left(v.mark.opened, castMarkPlateFor)
	plate, edge := ui.RGBA(20, 20, 24, .94), ui.RGBA(255, 255, 255, .18) // read on any page, light or dark
	// The badge's dot in a ring of the plate's: it stands on any page.
	dot := func() {
		ui.Row(c).Size(11, 11).Radius(k.R(5.5)).Background(plate).AlignItems(ui.Center).Justify(ui.Center).Shrink(0).Children(func() {
			p7PathDot(c, k, line)
		})
	}
	ui.Column(c).Absolute().Top(0).Right(0).MinWidth(castMarkZone).MinHeight(castMarkZone).Padding(8).AlignItems(ui.End).ZIndex(3).
		Role(ui.RoleButton).Label("Connection: " + line.word).OnClick(func() {
		if full {
			v.mark.opened = time.Time{}
		} else {
			v.mark.asked = true
		}
	}).Children(func() {
		switch {
		case full:
			c.After(time.Second) // the numbers follow the line while they are read
			h264, fps := v.meter.now(nowMs())
			var trip time.Duration
			if r, ok := v.line.(interface{ RoundTrip() time.Duration }); ok {
				trip = r.RoundTrip()
			}
			ui.Column(c).Width(232).Padding(8, 12).Gap(4).Radius(k.R(12)).Background(plate).Border(1, edge).Children(func() {
				ui.Row(c).Gap(6).AlignItems(ui.Center).Children(func() {
					dot()
					ui.Text(c, line.word).Font(rpFace).FontSize(13).FontWeight(600).TextColor(rpInk).NoWrap()
				})
				ui.Text(c, line.sentence).Font(rpFace).FontSize(12).LineHeight(1.35).TextColor(rpInk).Wrap()
				ui.Text(c, castNumbers(h264, fps, trip)).Font(Mono).FontSize(11).TextColor(rpInk).NoWrap()
			})
		case left(v.mark.changed, castMarkWordFor):
			ui.Row(c).Height(22).Padding(0, 8, 0, 6).Gap(6).AlignItems(ui.Center).Radius(k.R(11)).Background(plate).Border(1, edge).Children(func() {
				dot()
				ui.Text(c, line.word).Font(rpFace).FontSize(12).FontWeight(600).TextColor(rpInk).NoWrap()
			})
		default:
			dot()
		}
	})
}
