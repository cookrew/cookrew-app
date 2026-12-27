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
// an event of another workspace says "in <workspace>". At most five. They
// stand under the head of a card that is there (notice_place.go).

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
	if s.heldForArrival(e.Type, now) { // the create's burst, said once (p7_arrival.go)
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
	if t.typ == announcedType {
		return t.entityName
	}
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
	ui.Column(c).Absolute().Top(s.noticeTop(w, width)).Right(noticeRight).Width(width).Gap(8).ZIndex(120).Draw(func(p *ui.Painter, _ ui.Rect) {
		p.After(250 * time.Millisecond) // the layer's 250 ms ageing tick
	}).Children(func() {
		for _, t := range s.shell.toasts {
			s.eventToastCard(c, k, t, t.typ != announcedType && active != "" && t.workspaceName != active, width)
		}
	})
}

func (s *Store) eventToastCard(c *ui.Context, k Ink, t *eventToast, showWs bool, width float32) {
	// An announcement wears the created workspace's tag (EventToastCard · said).
	metaOf := t.typ
	if metaOf == announcedType {
		metaOf = "workspace.created"
	}
	meta := eventMeta(metaOf)
	// .spawn-toast in the ink: the card on its hairline (inset, so 11/13 in), radius 12, the lift.
	card := k.Panel(ui.Row(c).Width(width).Padding(11, 13).Gap(10).AlignItems(ui.Start).Background(k.Card).Radius(k.R(12)).InsetShadow(0, 0, 0, 1, k.Hair2).
		Shadow(0, 1, 2, 0, k.shadow(ui.RGB(40, 30, 15).Alpha(.06))).Shadow(0, 10, 28, 0, k.shadow(ui.RGB(40, 30, 15).Alpha(.1))), "menu").
		Key(fmt.Sprint("toast-", t.key)).Label("Dismiss").OnClick(func() { s.dismissToast(t.key) })
	if t.leaving {
		card.Opacity(0.4)
	}
	card.Children(func() {
		if meta.Hatch && t.count == 1 {
			// .spawn-toast-hatch: the role's coin, 26 across, nothing round it.
			RoleAvatar(c, k, t.entityName, 26)
		} else {
			fg, bg := k.InkSoft, k.Paper2
			switch kindFor(t.typ) {
			case "create":
				fg, bg = k.Moss, k.tinted(ui.RGB(0xee, 0xf7, 0xea), routeOK)
			case "remove":
				fg, bg = k.Wait, k.tinted(ui.RGB(0xfb, 0xec, 0xec), routeRose)
			case "fork":
				fg, bg = k.Violet, k.tinted(ui.RGB(0xf2, 0xef, 0xf8), k.Violet)
			case "switch":
				fg, bg = k.Gold, k.GoldSoft
			}
			border := k.Rule
			if kindFor(t.typ) != "" {
				border = fg
			}
			ui.Box(c).Size(26, 26).Radius(k.R(13)).InsetShadow(0, 0, 0, 1, border).Background(bg).Shrink(0).AlignItems(ui.Center).Justify(ui.Center).Children(func() {
				k.CrGlyph(c, meta.Icon, fg, 13)
			})
		}
		body := width - 26 - 26 - 10
		// .spawn-toast-body: the line (17) and the meta under it, 2 apart; the meta row is there even empty.
		ui.Column(c).Width(body).Gap(2).Children(func() {
			ui.Row(c).Width(body).Height(17).Gap(6).AlignItems(ui.Center).Children(func() {
				ui.Text(c, strings.ToUpper(meta.Label)).Font(Mono).FontSize(8).LetterSpacing(0.8).TextColor(k.SealText).NoWrap().Margin(1, 0, 0, 0)
				ui.Text(c, toastLine(t)).Font(Mono).FontSize(13).FontWeight(600).TextColor(k.Ink).SingleLine().Shrink(1).MinWidth(0).Padding(0, 0, 2, 0) // the mono sits 1px low here
				if t.count > 1 {
					// .event-toast-count: the gold pill on the rule, 16 high.
					ui.Box(c).Height(16).Padding(0, 8).Radius(k.R(8)).Background(k.Gold).InsetShadow(0, 0, 0, 1, k.Rule).Justify(ui.Center).Shrink(0).Children(func() {
						ui.Text(c, fmt.Sprint(t.count)).Font(Mono).FontSize(9).LetterSpacing(.36).TextColor(k.OnGold).NoWrap()
					})
				}
			})
			meta := ui.Row(c).Width(body).Gap(4).AlignItems(ui.Start).Wrap()
			if (t.details == nil || *t.details == "") && !showWs {
				meta.Height(0)
			}
			meta.Children(func() {
				if t.details != nil && *t.details != "" {
					// The detail wraps (an announcement's runs to two lines).
					// 14 to a line, as the CSS's normal for 11px mono; the text here would take 14.5.
					// Counted as the words wrap: its width over the body's was a line short where a word
					// moved down whole, and the detail stood on the card's edge.
					lines := max(1, textLines(c, Mono, *t.details, 11, 0, body))
					ui.Text(c, *t.details).Font(Mono).FontSize(11).TextColor(k.Muted).Wrap().MaxWidth(body).Height(14 * lines)
				}
				if showWs {
					ui.Text(c, "in "+t.workspaceName).Font(Mono).FontSize(11).FontWeight(600).TextColor(k.SealText).NoWrap()
				}
			})
		})
	})
}
