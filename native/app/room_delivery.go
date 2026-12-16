package app

import (
	"fmt"
	"strings"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// A PERSON'S @ SAYS HOW IT FARES (owner 12-16, L250, measured: 46 of 185 dispatches to agents
// ended interrupted — the app quit, no sign after 10 minutes, typing took their place — and the
// chat said nothing; a 1.8 s toast said "Sent" before anything was). The room's list carries each
// recent @'s delivery per agent (main/room-log.ts · deliveryOf); while an agent has not taken it,
// the @ stands in the chat as the person's own bubble: sending, queued, or not delivered with Retry.
// Once the agent's turn has it, the bubble steps aside and the agent's message carries the words.

// roomPending is the person's @'s an agent has yet to take, or that never got there and were not let go.
func (s *Store) roomPending(wsID string) []source.RoomLogEntry {
	if s.room.ws != wsID {
		return nil
	}
	var out []source.RoomLogEntry
	for _, e := range s.room.entries {
		if e.Kind == "mention" && e.From.TerminalID == "" && len(s.deliveryShown(e)) > 0 {
			out = append(out, e)
		}
	}
	return out
}

// deliveryShown is the agents an @ is still on its way to, or failed to reach.
func (s *Store) deliveryShown(e source.RoomLogEntry) []source.RoomDelivery {
	var out []source.RoomDelivery
	for _, d := range e.Delivery {
		if deliveryPending(d.State) || deliveryFailed(d.State) && !s.room.gone[deliveryKey(e, d)] {
			out = append(out, d)
		}
	}
	return out
}

func deliveryPending(state string) bool {
	return state == "sending" || state == "queued" || state == "submitted"
}

func deliveryFailed(state string) bool { return state == "failed" || state == "interrupted" }

func deliveryKey(e source.RoomLogEntry, d source.RoomDelivery) string {
	return fmt.Sprintf("%d:%s", e.ID, d.TerminalID)
}

// withDelivery is a just-sent @'s entry with what the send answered, until the room's list says more.
func withDelivery(sent source.RoomMentionSent) source.RoomLogEntry {
	e := sent.Entry
	e.Delivery = nil
	for _, g := range sent.Sent {
		d := source.RoomDelivery{TerminalID: g.TerminalID, State: "submitted"}
		switch {
		case g.Error != "":
			d.State, d.Error = "failed", g.Error
		case g.Queued:
			d.State = "queued"
		}
		e.Delivery = append(e.Delivery, d)
	}
	return e
}

// deliveryWhy is why an @ did not get there, in the person's words.
func deliveryWhy(err string) string {
	switch {
	case strings.Contains(err, "app quit"):
		return "the app quit before it got there"
	case strings.Contains(err, "restarted"):
		return "the app restarted before it got there"
	case strings.Contains(err, "no outcome within"):
		return "no sign of it after 10 minutes"
	case strings.Contains(err, "preempted"):
		return "your typing in its terminal took its place"
	case err == "":
		return "it did not get there"
	}
	return err
}

// chatRoomMention is a person's @ on its way: the words on the right, as a prompt sits, and under
// them a line per agent it has not reached yet, Retry and ✕ on one it never reached.
func (s *Store) chatRoomMention(c *ui.Context, k Ink, ws *FleetWorkspace, e source.RoomLogEntry, width float32) ui.Element {
	names := map[string]string{}
	for _, p := range e.To {
		names[p.TerminalID] = p.Name
	}
	shown := s.deliveryShown(e)
	failed := false
	for _, d := range shown {
		failed = failed || deliveryFailed(d.State)
	}
	row := ui.Row(c.Key(fmt.Sprintf("room-at-%d", e.ID))).Width(width).Gap(7).AlignItems(ui.End).Justify(ui.End).Transition(slipIn)
	row.Children(func() {
		ui.Column(c).Shrink(1).MinWidth(0).Gap(3).AlignItems(ui.End).Children(func() {
			when := time.UnixMilli(int64(e.At)).Format("15:04")
			ui.Text(c, e.From.Name+" · "+when).Font(Mono).FontSize(10.5).TextColor(k.Muted).NoWrap()
			bubble := ui.Row(c).MaxWidth(max(1, width*0.78)).Padding(6, 11).Radius(k.R(14)).Background(k.Paper2)
			if failed {
				bubble.InsetShadow(0, 0, 0, 1, k.Wait)
			} else {
				bubble.Opacity(0.7) // not yet taken
			}
			bubble.Children(func() {
				ui.Text(c, jsTrim(shownWords(e.Text))).FontSize(chatBubbleFontSize).TextColor(k.Ink).Wrap().MaxLines(12).Shrink(1)
			})
			for _, d := range shown {
				s.deliveryLine(c, k, e, d, names[d.TerminalID])
			}
		})
		s.slipFace(c, k, nil, 24)
	})
	return row
}

// deliveryLine is one agent's share of an @: where it stands, and what can be done when it failed.
func (s *Store) deliveryLine(c *ui.Context, k Ink, e source.RoomLogEntry, d source.RoomDelivery, name string) {
	key := deliveryKey(e, d)
	ui.Row(c.Key("delivery-" + key)).Gap(6).AlignItems(ui.Center).Label(deliveryWords(d, name)).Children(func() {
		col := k.Muted
		if deliveryFailed(d.State) {
			col = k.Wait
		}
		ui.Text(c, deliveryWords(d, name)).Font(Mono).FontSize(10.5).TextColor(col).Wrap().Shrink(1)
		if !deliveryFailed(d.State) {
			return
		}
		chatButtonAt(c, "retry-"+key, k, "Retry", func() { s.deliveryRetry(e, d) }).Tooltip("Send it to " + name + " again")
		x := ui.Box(c.Key("let-go-"+key)).Padding(4, 7).Radius(k.R(8)).Label("Dismiss").Tooltip("Dismiss").Children(func() {
			ui.Text(c, "✕").FontSize(11).TextColor(k.Muted)
		})
		tapButton(x, k.Ink, k.R(8), false, func() { s.deliveryLetGo(key) })
	})
}

// deliveryWords is an agent's share of an @, said.
func deliveryWords(d source.RoomDelivery, name string) string {
	switch d.State {
	case "sending":
		return "Sending to " + name + "…"
	case "queued":
		return "Queued · " + name + " takes it when it is free"
	case "submitted":
		return "Delivered to " + name + " · not started yet"
	}
	return "Not delivered to " + name + " · " + deliveryWhy(d.Error)
}

// deliveryRetry sends an @ that did not get there to its agent again, with what it has not read.
func (s *Store) deliveryRetry(e source.RoomLogEntry, d source.RoomDelivery) {
	key := deliveryKey(e, d)
	s.deliveryLetGo(key)
	s.roomMention([]string{d.TerminalID}, e.Text, func() { delete(s.room.gone, key) })
}

// deliveryLetGo stops showing a failed delivery.
func (s *Store) deliveryLetGo(key string) {
	if s.room.gone == nil {
		s.room.gone = map[string]bool{}
	}
	s.room.gone[key] = true
}
