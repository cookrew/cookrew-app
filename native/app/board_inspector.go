package app

import (
	"context"
	"fmt"
	"strings"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

type detailPanel struct {
	title, err string
	busy       bool
	cancel     context.CancelFunc
	body       func(*ui.Context, Ink)
	// view, when set, draws the whole panel in its own frame (the Activity
	// panel is a .tf-panel, not this box); Esc and closing stay here.
	view func(c *ui.Context, k Ink, w, h float32)
}

func (s *Store) openDetails(title string) *detailPanel {
	s.closeDetails()
	s.moreOpen = false
	p := &detailPanel{title: title}
	s.inspector = p
	return p
}

func (s *Store) closeDetails() {
	if p := s.inspector; p != nil && !p.busy {
		if p.cancel != nil {
			p.cancel()
		}
		s.inspector, s.metrics = nil, nil
	}
}

func (s *Store) detailView(c *ui.Context, k Ink, w, h float32) {
	p := s.inspector
	if c.Shortcut(0, ui.KeyEscape) && !p.busy {
		s.closeDetails()
		return
	}
	if p.view != nil {
		p.view(c, k, w, h)
		return
	}
	ui.Box(c).Absolute().Size(w, h).Background(k.Scrim).ZIndex(120).OnClick(s.closeDetails).Children(func() {
		ui.Column(c).Width(min(640, w-20)).MaxHeight(h-16).Padding(12).Gap(8).Background(k.Card).Radius(8).Border(1, k.Rule).
			Attach(ui.AnchorCenter, ui.AnchorCenter).OnClick(func() {}).Children(func() {
			ui.Row(c).FillWidth().AlignItems(ui.Center).Children(func() {
				ui.Text(c, p.title).Font(Serif).FontSize(19).FontWeight(700).TextColor(k.Ink).Grow(1)
				workspaceSheetButton(c, k, "Close", false, p.busy, s.closeDetails)
			})
			if p.err != "" {
				ui.Text(c, p.err).Font(Mono).FontSize(12).TextColor(k.Wait)
			}
			if p.body != nil {
				p.body(c, k)
			}
		})
	})
}

// Read results are discarded once the panel closes or a newer read replaces them.
func detailRead[T any](s *Store, p *detailPanel, load func(context.Context) (T, error), apply func(T)) {
	if p.cancel != nil {
		p.cancel()
	}
	ctx, cancel := context.WithTimeout(s.ctx, 15*time.Second)
	p.cancel = cancel
	go func() {
		result, err := load(ctx)
		s.update(func() {
			if s.inspector != p || ctx.Err() == context.Canceled {
				return
			}
			cancel()
			if err != nil {
				p.err = err.Error()
			}
			apply(result)
		})
	}()
}

func detailAction[T any](s *Store, p *detailPanel, run func(context.Context) (T, error), apply func(T)) {
	if p.busy {
		return
	}
	p.busy, p.err = true, ""
	go func() {
		ctx, cancel := context.WithTimeout(s.ctx, 2*time.Minute)
		defer cancel()
		value, err := run(ctx)
		s.update(func() {
			if s.inspector != p || s.ctx.Err() != nil {
				return
			}
			p.busy = false
			if err != nil {
				p.err = err.Error()
				return
			}
			apply(value)
		})
	}()
}

func detailScroll(c *ui.Context, render func()) {
	_, h := c.Size()
	ui.Scroll(c).FillWidth().MaxHeight(max(80, h-135)).Children(func() { ui.Column(c).FillWidth().Gap(6).Children(render) })
}

func (s *Store) openCheckpoint(match *source.BoardTurn) {
	p := s.openDetails(fmt.Sprintf("Checkpoint T%d", match.TurnIndex))
	history, ok := s.src.(source.History)
	var checkpoint *source.Checkpoint
	loading := ok
	p.body = func(c *ui.Context, k Ink) {
		detailScroll(c, func() {
			if checkpoint != nil {
				if checkpoint.Title != "" {
					boardLine(c, k, checkpoint.Title, "", nil)
				}
				if checkpoint.Prompt != "" {
					detailText(c, k, "You", checkpoint.Prompt)
				}
				if checkpoint.Reply != "" {
					detailText(c, k, "Agent", checkpoint.Reply)
				}
				return
			}
			matchLine(c, k, *match)
			if loading {
				boardLine(c, k, "Reading checkpoint…", "", nil)
			} else if p.err == "" {
				boardLine(c, k, "Checkpoint unavailable", "", nil)
			}
		})
	}
	if ok {
		detailRead(s, p, func(ctx context.Context) ([]source.Checkpoint, error) {
			return history.TurnHistory(ctx, match.TerminalID)
		}, func(turns []source.Checkpoint) {
			loading = false
			for _, turn := range turns {
				if turn.Index == match.TurnIndex {
					checkpoint = &turn
					break
				}
			}
		})
	}
}

func detailText(c *ui.Context, k Ink, title, text string) {
	ui.Text(c, title).Font(Mono).FontSize(11).TextColor(k.Muted)
	ui.Text(c, text).Font(Serif).FontSize(14).TextColor(k.Ink).FillWidth()
}

func (s *Store) openLineage(id string) {
	src, ok := s.src.(source.Lineage)
	if !ok {
		return
	}
	p := s.openDetails("Earlier sessions")
	var segments []source.LineageSegment
	var open, armed string
	var expires time.Time
	loading := true
	p.body = func(c *ui.Context, k Ink) {
		if loading {
			boardLine(c, k, "Reading earlier sessions…", "", nil)
			return
		}
		if len(segments) == 0 && p.err == "" {
			boardLine(c, k, "No earlier sessions", "", nil)
			return
		}
		if armed != "" {
			if remaining := time.Until(expires); remaining > 0 {
				c.After(remaining)
			} else {
				armed = ""
			}
		}
		detailScroll(c, func() {
			for i := len(segments) - 1; i >= 0; i-- {
				seg := segments[i]
				boardLine(c, k, seg.SessionID, fmt.Sprintf("%d checkpoints", seg.Count), func() {
					if open == seg.SessionID {
						open = ""
					} else {
						open = seg.SessionID
					}
				})
				if open != seg.SessionID {
					continue
				}
				for _, entry := range seg.Entries {
					key := fmt.Sprintf("%s:%d", seg.SessionID, entry.Index)
					ui.Row(c).FillWidth().Gap(8).AlignItems(ui.Center).Children(func() {
						title := strings.TrimSpace(entry.Title)
						if title == "" {
							title = "Checkpoint"
						}
						ui.Text(c, fmt.Sprintf("T%d · %s", entry.Index, title)).Grow(1).MinWidth(0).Font(Serif).FontSize(14).TextColor(k.Ink).SingleLine()
						label := "Rewind"
						if key == armed {
							label = "Confirm rewind"
						}
						workspaceSheetButton(c, k, label, key == armed, p.busy, func() {
							if armed != key || time.Now().After(expires) {
								armed, expires = key, time.Now().Add(8*time.Second)
								return
							}
							armed = ""
							detailAction(s, p, func(ctx context.Context) (source.ActionResult, error) {
								return src.RestoreSegment(ctx, id, entry.Index, seg.SessionID)
							}, func(result source.ActionResult) {
								if result.OK {
									s.closeDetails()
									return
								}
								p.err = result.Reason
								if p.err == "" {
									p.err = "Rewind refused"
								}
							})
						})
					})
				}
			}
		})
	}
	detailRead(s, p, func(ctx context.Context) ([]source.LineageSegment, error) { return src.LineageSegments(ctx, id) }, func(value []source.LineageSegment) {
		segments, loading = value, false
		if len(value) > 0 {
			open = value[len(value)-1].SessionID
		}
	})
}
