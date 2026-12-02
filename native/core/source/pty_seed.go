package source

import (
	"context"
	"net/http"
	"net/url"
)

// THE LIVE VIEW'S HISTORY (main/index.ts · pty:seed, pty.ts · seedFrame,
// live-scroll.ts): herdr repaints its screen in place, so nothing a viewer is
// sent scrolls into its own scrollback. A viewer asks for a seed: the pane's
// history laid above the screen, as one ANSI frame sent down this viewer's own
// data stream (so it lands in order with the deltas around it, to no other
// viewer), ending with the seed marker — OSC 777 'cookrew-seed;<nonce>;<cols>'.

// Seeds is a source that can seed a viewer's history.
type Seeds interface {
	// Seed asks for a seeded frame of at most lines of history, ending in the
	// marker for nonce; stream is the viewer's stream as its hello named it (the
	// phone's), "" on the desktop. False: this pane has no history to give.
	Seed(ctx context.Context, id, stream, nonce string, lines int) (bool, error)
}

func (o *Owner) Seed(ctx context.Context, id, _, nonce string, lines int) (bool, error) {
	v, err := o.Link.Invoke(ctx, "pty:seed", id, nonce, lines)
	ok, _ := v.(bool)
	return ok && err == nil, err
}

// Seed is remote-api.ts · ptySeed: POST /api/terminal/:id/seed with the
// stream its hello named; without one there is nothing to send it down.
func (r *Remote) Seed(ctx context.Context, id, stream, nonce string, lines int) (bool, error) {
	if stream == "" {
		return false, nil
	}
	var answer struct {
		OK bool `json:"ok"`
	}
	err := r.API.Do(ctx, http.MethodPost, "/api/terminal/"+url.PathEscape(id)+"/seed", map[string]any{"nonce": nonce, "lines": lines, "stream": stream}, &answer)
	return answer.OK && err == nil, err
}
