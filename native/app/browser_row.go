package app

import (
	"context"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// One browser on the board (BrowserRow.tsx) and its card (nodes/BrowserNode.tsx).
// Both bind what the canvas card shows: the card's still for the picture and
// its showing tab for the address, so the board shows the page the canvas
// does. No still yet: the browser glyph stands in.

// rowStill is a card's still, asked for once (browser:snapshot; /api/browser/:id/thumb).
type rowStill struct {
	img   ui.ImageSource
	asked bool
}

func (s *Store) browserStill(id string) ui.ImageSource {
	if s.browser.stills == nil {
		s.browser.stills = map[string]*rowStill{}
	}
	st := s.browser.stills[id]
	if st == nil {
		st = &rowStill{}
		s.browser.stills[id] = st
	}
	if st.asked {
		return st.img
	}
	st.asked = true
	casts, ok := s.src.(source.Casts)
	if !ok || s.ctx == nil || s.update == nil {
		return nil
	}
	go func() {
		ctx, cancel := context.WithTimeout(s.ctx, 10*time.Second)
		defer cancel()
		jpeg, err := casts.BrowserStill(ctx, id)
		if err != nil || len(jpeg) == 0 {
			return
		}
		if img, err := ui.DecodeImage(jpeg); err == nil {
			s.update(func() { st.img = img })
		}
	}()
	return nil
}

// workspaceName is a workspace's name on this machine ("" when it is not known).
func (s *Store) workspaceName(id string) string {
	for _, ws := range s.localWorkspaces() {
		if ws.ID == id {
			return ws.Name
		}
	}
	return ""
}

// marked is a run of text with the searched words marked (.ags-mark).
func marked(c *ui.Context, k Ink, parts []markPart, font string, size float32, color ui.Color) ui.Element {
	spans := make([]ui.Span, 0, len(parts))
	for _, p := range parts {
		sp := ui.Span{Text: p.text, Font: font, Size: size, Color: color}
		if p.mark {
			// .ags-mark in the ink: the seal's fill, its paper, 2px corners.
			sp.Background, sp.PaddingX, sp.Color, sp.Radius = k.SealFill, 1, k.OnSeal, 2
		}
		spans = append(spans, sp)
	}
	return ui.RichText(c, spans...)
}
