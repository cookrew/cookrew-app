package app

import (
	"context"
	"encoding/json"
	"strings"
	"time"
)

// A MARK ON THE PAGE (design · B5). A system web view shows over anything drawn on it, so the
// marking is the page's own: Mark puts a layer into the card's page (markStartScript) where the
// person drags a box; the page keeps the box, in proportions of the whole document, and the words
// under it. The app reads them back with the look-only step Comment uses, and the next comment is
// about that box: an anchor {kind: mark, box, description, underText} (shared/artifact-book.ts),
// which feedback_list hands the agent as it is. Esc in the page, or Clear here, lets it go.
//
// Desktop only: a phone's web view takes no step from the app (native_drive_desktop.go).

// deskMark is a box the person drew: x0, y0, x1, y1 as parts of the document, and the words under it.
type deskMark struct {
	Box       [4]float64 `json:"box"`
	UnderText string     `json:"underText"`
}

const (
	markPollEvery = 400 * time.Millisecond
	markWaitMost  = 90 * time.Second
	markUnderMax  = 1000
)

// markStartScript lays a crosshair layer over the page; a drag leaves a dashed box and the answer in
// window.__cookrewMark. A second Mark replaces the first; Esc ends without one.
const markStartScript = `(() => {
  document.getElementById('__cookrew-mark-layer')?.remove();
  document.getElementById('__cookrew-mark-box')?.remove();
  window.__cookrewMark = null;
  const doc = document.documentElement;
  const layer = document.createElement('div');
  layer.id = '__cookrew-mark-layer';
  layer.style.cssText = 'position:fixed;inset:0;z-index:2147483646;cursor:crosshair;background:rgba(224,102,27,.06)';
  const box = document.createElement('div');
  box.id = '__cookrew-mark-box';
  box.style.cssText = 'position:absolute;z-index:2147483647;border:2px dashed #e0661b;background:rgba(224,102,27,.10);pointer-events:none;display:none';
  document.body.appendChild(box);
  let start = null;
  const at = (e) => ({ x: e.clientX + window.scrollX, y: e.clientY + window.scrollY });
  const draw = (a, b) => {
    box.style.display = 'block';
    box.style.left = Math.min(a.x, b.x) + 'px'; box.style.top = Math.min(a.y, b.y) + 'px';
    box.style.width = Math.abs(a.x - b.x) + 'px'; box.style.height = Math.abs(a.y - b.y) + 'px';
  };
  const under = (r) => {
    const out = [];
    const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let n = walk.nextNode(); n && out.join(' ').length < 1000; n = walk.nextNode()) {
      const t = n.textContent.trim();
      if (!t) continue;
      const range = document.createRange(); range.selectNodeContents(n);
      const q = range.getBoundingClientRect();
      if (q.right > r.left && q.left < r.right && q.bottom > r.top && q.top < r.bottom) out.push(t);
    }
    return out.join(' ').slice(0, 1000);
  };
  const end = () => { layer.remove(); window.removeEventListener('keydown', esc, true); };
  const esc = (e) => { if (e.key === 'Escape') { box.remove(); end(); window.__cookrewMark = { cancelled: true }; } };
  layer.addEventListener('pointerdown', (e) => { start = at(e); layer.setPointerCapture(e.pointerId); });
  layer.addEventListener('pointermove', (e) => { if (start) draw(start, at(e)); });
  layer.addEventListener('pointerup', (e) => {
    if (!start) return;
    const b = at(e), a = start; start = null; end();
    const W = Math.max(doc.scrollWidth, 1), H = Math.max(doc.scrollHeight, 1);
    if (Math.abs(a.x - b.x) < 6 || Math.abs(a.y - b.y) < 6) { box.remove(); window.__cookrewMark = { cancelled: true }; return; }
    const r = { left: Math.min(a.x, b.x) - window.scrollX, right: Math.max(a.x, b.x) - window.scrollX, top: Math.min(a.y, b.y) - window.scrollY, bottom: Math.max(a.y, b.y) - window.scrollY };
    window.__cookrewMark = { box: [Math.min(a.x, b.x) / W, Math.min(a.y, b.y) / H, Math.max(a.x, b.x) / W, Math.max(a.y, b.y) / H], underText: under(r) };
  });
  window.addEventListener('keydown', esc, true);
  document.body.appendChild(layer);
  return true;
})()`

const markReadScript = `(() => window.__cookrewMark || null)()`
const markClearScript = `(() => { document.getElementById('__cookrew-mark-layer')?.remove(); document.getElementById('__cookrew-mark-box')?.remove(); window.__cookrewMark = null; return true })()`

// markOf reads what the page said: a mark, cancelled (true), or nothing yet.
func markOf(raw any) (*deskMark, bool) {
	if raw == nil {
		return nil, false
	}
	b, _ := json.Marshal(raw)
	var said struct {
		Cancelled bool      `json:"cancelled"`
		Box       []float64 `json:"box"`
		UnderText string    `json:"underText"`
	}
	if json.Unmarshal(b, &said) != nil {
		return nil, false
	}
	if said.Cancelled || len(said.Box) != 4 {
		return nil, said.Cancelled
	}
	m := &deskMark{UnderText: clip(strings.TrimSpace(said.UnderText), markUnderMax)}
	for i, v := range said.Box {
		m.Box[i] = min(1, max(0, v))
	}
	return m, false
}

// deskMarkStart puts the marking layer in the card's page and waits for the person's box.
func (s *Store) deskMarkStart(card Card) {
	d := &s.artDesk
	d.init()
	native := s.Native
	if native == nil {
		return
	}
	id := card.ID
	d.marking[id] = true
	d.mark[id], d.quote[id], d.replyTo[id] = nil, nil, ""
	d.said[id] = "Drag a box over the page; Esc to stop."
	ctx := s.deskCtx()
	go func() {
		c, cancel := context.WithTimeout(ctx, 3*time.Second)
		_, err := native.Run(c, id, NativeOp{Op: "read", Expr: markStartScript})
		cancel()
		if err != nil {
			s.update(func() { d.marking[id], d.said[id] = false, "This page cannot be marked here." })
			return
		}
		giveUp := time.Now().Add(markWaitMost)
		for time.Now().Before(giveUp) && ctx.Err() == nil {
			time.Sleep(markPollEvery)
			c, cancel := context.WithTimeout(ctx, 3*time.Second)
			raw, err := native.Run(c, id, NativeOp{Op: "read", Expr: markReadScript})
			cancel()
			if err != nil {
				break
			}
			if m, stopped := markOf(raw); m != nil || stopped {
				s.update(func() {
					d.marking[id] = false
					if m != nil {
						d.mark[id], d.open[id], d.said[id] = m, true, "Write what to change in the marked area."
					} else {
						d.said[id] = ""
					}
				})
				return
			}
		}
		s.update(func() { d.marking[id] = false })
	}()
}

// deskMarkClear takes the box off the page and out of the comment.
func (s *Store) deskMarkClear(card Card) {
	d := &s.artDesk
	d.mark[card.ID] = nil
	if native := s.Native; native != nil {
		ctx := s.deskCtx()
		go func() {
			c, cancel := context.WithTimeout(ctx, 3*time.Second)
			defer cancel()
			_, _ = native.Run(c, card.ID, NativeOp{Op: "read", Expr: markClearScript})
		}()
	}
}

// markAnchor is the comment's anchor for a mark: the words of the comment describe the box.
func markAnchor(m *deskMark, body string) map[string]any {
	return map[string]any{"kind": "mark", "box": m.Box[:], "description": clip(strings.TrimSpace(body), 300), "underText": m.UnderText}
}
