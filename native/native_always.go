//go:build !js

package main

import (
	"time"

	"github.com/egoist/mygo/ui"
)

// THE DESKTOP DRAWS A CARD'S PAGE WITH ITS WEB VIEW, NEVER THE CAST (owner
// 12-07: 「desktop始终使用webview渲染，不走回退」). A card whose page the web
// view can show is drawn by it from its first frame:
//
//   - while its view is being made: the last picture of that card's view, or
//     the app's own loading sheet (app/native_page.go · nativeLoading);
//   - while its page loads: the view itself, which paints it as it comes;
//   - when the page cannot load: the view, with why said over it (Failed);
//   - under a sheet, a panel or a menu (app/native_held.go): a picture of the
//     view taken as the sheet opened. The view is not built meanwhile, so
//     MyGo hides it and it takes no wheel; the picture is the view's own
//     rendering, not the cast's.

// nativeFreezeWait is how long a view stays built under a sheet while its
// picture is taken; past it the view hides whatever came.
const nativeFreezeWait = 400 * time.Millisecond

// nativeStillsMax bounds the pictures kept of views let go.
const nativeStillsMax = 16

type nativeStill struct {
	img ui.ImageSource
	at  time.Time
}

// frozenOut reports whether the view must not be built this frame (UI
// thread): a sheet stands over the stage, and its picture was taken since
// the sheet opened, or taking it took too long. Until then it asks for one.
func (n *nativeSet) frozenOut(p *nativePage, frozen bool) bool {
	if !frozen {
		p.frozenSince = time.Time{}
		return false
	}
	if p.frozenSince.IsZero() {
		p.frozenSince = time.Now()
	}
	if st, ok := n.stills[p.card]; ok && !st.at.Before(p.frozenSince) {
		return true
	}
	if time.Since(p.frozenSince) >= nativeFreezeWait {
		return true
	}
	n.capture(p)
	return false
}

// Snap takes a picture of the card's page now, if its web view is up (app.NativeStills).
func (n *nativeSet) Snap(card string) {
	if p := n.pages[card]; p != nil && p.view != nil {
		n.capture(p)
	}
}

// Still is the card's newest picture, nil before any (app.NativeStills).
func (n *nativeSet) Still(card string) ui.ImageSource {
	if st, ok := n.stills[card]; ok {
		return st.img
	}
	return nil
}

// capture takes a picture of p's view, kept as the card's still (UI thread; taken off it).
func (n *nativeSet) capture(p *nativePage) {
	if p.capturing || p.view == nil {
		return
	}
	p.capturing = true
	view, card := p.view, p.card
	go func() {
		png, err := view.Capture()
		var img ui.ImageSource
		if err == nil {
			img, err = ui.DecodeImage(png)
		}
		n.update(func() {
			p.capturing = false
			if err != nil {
				return
			}
			n.keepStill(card, nativeStill{img: img, at: time.Now()})
		})
	}()
}

func (n *nativeSet) keepStill(card string, st nativeStill) {
	n.stills[card] = st
	for len(n.stills) > nativeStillsMax {
		oldest := ""
		for id, s := range n.stills {
			if _, live := n.pages[id]; !live && (oldest == "" || s.at.Before(n.stills[oldest].at)) {
				oldest = id
			}
		}
		if oldest == "" {
			return
		}
		delete(n.stills, oldest)
	}
}

// drawStill draws the card's last picture of its view, w×h, with over on it;
// false when there is none (the app draws its loading sheet). UI thread.
func (n *nativeSet) drawStill(c *ui.Context, card string, w, h, radius float32, over func()) bool {
	st, ok := n.stills[card]
	if !ok || st.img == nil {
		return false
	}
	ui.Box(c).Size(w, h).Radius(radius).Clip().Children(func() {
		ui.Image(c, st.img).Size(w, h).Fit(ui.Cover)
		over()
	})
	return true
}

// Failed is why the card's page could not load, "" while it loads or
// loaded (UI thread): the app says it over the view.
func (n *nativeSet) Failed(card string) string {
	if p := n.pages[card]; p != nil {
		return p.failed
	}
	return ""
}
