package app

import (
	"fmt"
	"strings"
	"time"

	"github.com/egoist/mygo/ui"
)

// The event feed's toasts (EventToast.tsx): one tag per lifecycle event at
// the top right, gone after five seconds; a burst of one type in one
// workspace within two seconds is one grouped toast ("11 agents recruited");
// an event of another workspace says "in <workspace>". At most five.

const (
	toastDismissMS = 5000
	toastExitMS    = 240
	toastMax       = 5
)

// cookrewEvent is event-log.ts · CookrewEvent, as event:new carries it.
type cookrewEvent struct {
	Type          string  `json:"type"`
	EntityID      string  `json:"entityId"`
	EntityName    string  `json:"entityName"`
	WorkspaceID   string  `json:"workspaceId"`
	WorkspaceName string  `json:"workspaceName"`
	Details       *string `json:"details"`
}

type eventToast struct {
	key           int
	typ           string
	workspaceID   string
	workspaceName string
	entityName    string
	details       *string
	count         int
	lastAt        int64
	leaving       bool
}

// addEventToast is the layer's onEvent: a timed observability event is not a toast.
func (s *Store) addEventToast(e cookrewEvent, now int64) {
	if m := eventMeta(e.Type); m.Toast != nil && !*m.Toast {
		return
	}
	sh := &s.shell
	if i := coalesceIndex(sh.toasts, e.Type, e.WorkspaceID, now); i >= 0 {
		sh.toasts[i].count++
		sh.toasts[i].lastAt = now
		return
	}
	sh.toastSeq++
	t := &eventToast{key: sh.toastSeq, typ: e.Type, workspaceID: e.WorkspaceID, workspaceName: e.WorkspaceName,
		entityName: e.EntityName, details: eventDetail(e.Type, e.Details), count: 1, lastAt: now}
	sh.toasts = append([]*eventToast{t}, sh.toasts...)
	if len(sh.toasts) > toastMax {
		sh.toasts = sh.toasts[:toastMax]
	}
}

// ageToasts marks the toasts near their end leaving and drops the ones past it.
func (s *Store) ageToasts(now int64) {
	kept := s.shell.toasts[:0]
	for _, t := range s.shell.toasts {
		if !t.leaving && now-t.lastAt >= toastDismissMS-toastExitMS {
			t.leaving = true
		}
		if t.leaving && now-t.lastAt >= toastDismissMS {
			continue
		}
		kept = append(kept, t)
	}
	s.shell.toasts = kept
}

func (s *Store) dismissToast(key int) {
	kept := s.shell.toasts[:0]
	for _, t := range s.shell.toasts {
		if t.key != key {
			kept = append(kept, t)
		}
	}
	s.shell.toasts = kept
}

// toastLine is a toast's name line: "<name> <verb>", or the grouped line.
func toastLine(t *eventToast) string {
	if t.count == 1 {
		return t.entityName + " " + eventMeta(t.typ).Verb
	}
	return groupedLine(t.typ, t.count)
}

// eventToasts draws the layer (agent-roster.css · .spawn-toasts) and ages it.
func (s *Store) eventToasts(c *ui.Context, k Ink, w float32) {
	s.ageToasts(time.Now().UnixMilli())
	if len(s.shell.toasts) == 0 {
		steadyGap(c)
		return
	}
	active := ""
	if s.Workspace != nil {
		active = s.Workspace.Name
	}
	width := min(300, w-32)
	ui.Column(c).Absolute().Top(60).Right(16).Width(width).Gap(8).ZIndex(120).Draw(func(p *ui.Painter, _ ui.Rect) {
		p.After(250 * time.Millisecond) // the layer's 250 ms ageing tick
	}).Children(func() {
		for _, t := range s.shell.toasts {
			s.eventToastCard(c, k, t, active != "" && t.workspaceName != active, width)
		}
	})
}

func (s *Store) eventToastCard(c *ui.Context, k Ink, t *eventToast, showWs bool, width float32) {
	meta := eventMeta(t.typ)
	card := ui.Row(c).Width(width).Padding(10, 12).Gap(10).AlignItems(ui.Start).Background(k.Card).Border(2, k.Rule).
		Shadow(4, 4, 0, 0, k.Gold).Key(fmt.Sprint("toast-", t.key)).Label("Dismiss").OnClick(func() { s.dismissToast(t.key) })
	if t.leaving {
		card.Opacity(0.4)
	}
	card.Children(func() {
		if meta.Hatch && t.count == 1 {
			ui.Box(c).Size(26, 26).Radius(13).Border(2, k.Gold).AlignItems(ui.Center).Justify(ui.Center).Children(func() {
				RoleAvatar(c, k, t.entityName, 22)
			})
		} else {
			fg, bg := k.InkSoft, k.Paper2
			switch kindFor(t.typ) {
			case "create":
				fg, bg = k.Moss, ui.RGB(0xee, 0xf7, 0xea)
			case "remove":
				fg, bg = k.Wait, ui.RGB(0xfb, 0xec, 0xec)
			case "fork":
				fg, bg = k.Violet, ui.RGB(0xf2, 0xef, 0xf8)
			case "switch":
				fg, bg = k.Gold, k.GoldSoft
			}
			border := k.Rule
			if kindFor(t.typ) != "" {
				border = fg
			}
			ui.Box(c).Size(26, 26).Radius(13).Border(1.5, border).Background(bg).AlignItems(ui.Center).Justify(ui.Center).Children(func() {
				CrGlyph(c, meta.Icon, fg, 13)
			})
		}
		ui.Column(c).Grow(1).MinWidth(0).Gap(2).Children(func() {
			ui.Row(c).FillWidth().Gap(6).AlignItems(ui.Center).Children(func() {
				ui.Text(c, strings.ToUpper(meta.Label)).Font(Mono).FontSize(8).LetterSpacing(0.8).TextColor(k.Gold).NoWrap()
				ui.Text(c, toastLine(t)).Font(Mono).FontSize(13).FontWeight(600).TextColor(k.Ink).SingleLine().Grow(1).MinWidth(0)
				if t.count > 1 {
					ui.Text(c, fmt.Sprint(t.count)).Font(Mono).FontSize(9).TextColor(k.Ink).Padding(1, 7).Background(k.Gold).Radius(9).Border(1.5, k.Rule)
				}
			})
			if t.details != nil || showWs {
				ui.Row(c).FillWidth().Gap(4).Children(func() {
					if t.details != nil && *t.details != "" {
						ui.Text(c, *t.details).Font(Mono).FontSize(11).TextColor(k.Muted).Wrap()
					}
					if showWs {
						ui.Text(c, "in "+t.workspaceName).Font(Mono).FontSize(11).FontWeight(600).TextColor(k.Gold).NoWrap()
					}
				})
			}
		})
	})
}
