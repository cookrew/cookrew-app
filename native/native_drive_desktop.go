//go:build !js

package main

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/base64"
	"errors"
	"fmt"
	"image"
	"image/jpeg"
	_ "image/png"
	"time"

	"github.com/cookrew/cookrew-app/native/app"
	"github.com/cookrew/cookrew-app/native/webclick"
	"golang.org/x/image/draw"
)

// AN AGENT'S STEP IN A CARD'S WEB VIEW (app/native_drive.go; the daemon's
// native-page-driver.ts): while this app holds a card in its web view, the
// agents' page verbs come here instead of to the card's Chrome.

// nativeUnplaced answers a click the view could not take as a real press (not
// laid out on screen, or a Mac before 14): the daemon clicks through the page.
const nativeUnplaced = "unplaced"

var errNoView = errors.New("no web view of this card is loaded here")

// syncHeld keeps held in step with p (UI thread): a card is held while its
// view is loaded and is the card's, at the address it is on. A view no frame
// has laid out yet (made as the card went off screen) is a 0×0 hidden page,
// blank to an agent: its card stays with its Chrome until the view shows.
func (n *nativeSet) syncHeld(p *nativePage) {
	n.mu.Lock()
	defer n.mu.Unlock()
	if !p.dropped && p.view != nil && p.ready && p.placed && n.pages[p.card] == p {
		n.held[p.card] = p.want
	} else if n.pages[p.card] == nil || n.pages[p.card] == p {
		delete(n.held, p.card)
	}
}

// Held is any goroutine's.
func (n *nativeSet) Held() []app.NativeHold {
	n.mu.Lock()
	defer n.mu.Unlock()
	out := make([]app.NativeHold, 0, len(n.held))
	for card, url := range n.held {
		out = append(out, app.NativeHold{Card: card, URL: url})
	}
	return out
}

// Run is off the UI thread.
func (n *nativeSet) Run(ctx context.Context, card string, op app.NativeOp) (any, error) {
	// A preview only looks: it must not make the page's next navigation count as the agent's.
	// A preview, and a read for the person (the page's selection), only look: neither makes the
	// page's next navigation count as the agent's.
	view, err := n.agentView(ctx, card, op.Op != "preview" && op.Op != "read")
	if err != nil {
		return nil, err
	}
	switch op.Op {
	case "eval", "read":
		return view.Eval(ctx, op.Expr)
	case "click":
		if placed, err := view.Press(op.X, op.Y); err != nil || !placed {
			return nativeUnplaced, nil
		}
		return "trusted", nil
	case "capture":
		return capture(ctx, view)
	case "preview":
		return captureJPEG(view, 480, 70)
	}
	return nil, fmt.Errorf("no such step %q", op.Op)
}

// agentView is the card's loaded web view. The agent's step counts as the
// person's for where the page goes next: a form it submits takes the card,
// and its Chrome, along (navigated).
func (n *nativeSet) agentView(ctx context.Context, card string, acts bool) (nativeView, error) {
	if n.current() == nil {
		return nil, errNoView
	}
	found := make(chan nativeView, 1)
	n.update(func() {
		p := n.pages[card]
		if p == nil || p.dropped || p.view == nil || !p.ready {
			found <- nil
			return
		}
		if acts {
			p.userNav = time.Now()
		}
		found <- p.view
	})
	select {
	case view := <-found:
		if view == nil {
			return nil, errNoView
		}
		return view, nil
	case <-ctx.Done():
		return nil, ctx.Err()
	}
}

// capture is what the view shows as the daemon saves a screenshot: base64
// JPEG, and the viewport it is of, in points.
func capture(ctx context.Context, view nativeView) (map[string]any, error) {
	shot, err := captureJPEG(view, 0, 85)
	if err != nil {
		return nil, err
	}
	size, _ := view.Eval(ctx, "({ w: innerWidth, h: innerHeight })")
	m, _ := size.(map[string]any)
	return map[string]any{"jpeg": shot, "w": m["w"], "h": m["h"]}, nil
}

func captureJPEG(view nativeView, maxSide, quality int) (string, error) {
	png, err := view.Capture()
	if err != nil {
		return "", err
	}
	img, _, err := image.Decode(bytes.NewReader(png))
	if err != nil {
		return "", fmt.Errorf("the web view's picture: %w", err)
	}
	bounds := img.Bounds()
	w, h := bounds.Dx(), bounds.Dy()
	if side := max(w, h); maxSide > 0 && side > maxSide {
		dst := image.NewRGBA(image.Rect(0, 0, max(1, w*maxSide/side), max(1, h*maxSide/side)))
		draw.ApproxBiLinear.Scale(dst, dst.Bounds(), img, bounds, draw.Src, nil)
		img = dst
	}
	var out bytes.Buffer
	if err := jpeg.Encode(&out, img, &jpeg.Options{Quality: quality}); err != nil {
		return "", err
	}
	return base64.StdEncoding.EncodeToString(out.Bytes()), nil
}

// mygoStoreID is the identifier of the website data store MyGo keeps a named
// session in (mygo session.go · sessionID): the first 16 bytes of a SHA-256,
// as a version 8 UUID. The trusted press finds the card's view by it.
func mygoStoreID(session string) string {
	sum := sha256.Sum256([]byte("mygo session " + session))
	b := sum[:16]
	b[6] = b[6]&0x0f | 0x80
	b[8] = b[8]&0x3f | 0x80
	return fmt.Sprintf("%x-%x-%x-%x-%x", b[0:4], b[4:6], b[6:8], b[8:10], b[10:16])
}

func (v *mygoView) Press(x, y float64) (bool, error) { return webclick.Press(v.storeID, x, y) }
func (v *mygoView) Capture() ([]byte, error)         { return v.view.CapturePage() }
