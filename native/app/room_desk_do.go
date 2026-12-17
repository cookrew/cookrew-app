package app

import (
	"context"
	"encoding/json"
	"net/http"
	"strings"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
)

// What the room desk says to its room (source.RoomWriter, the page's own room):
//
//	record  a line (Enter): never starts anything
//	start   chosen lines handed to an agent, under a request id that a retry keeps
//	decide  a person's answer to a waiting task, on the revision it answers
//
// Every action is kept whole while it is on its way and after it fails, so a
// retry sends the very same request (the room takes a request id once). An
// action that failed because the room could not be reached goes again by
// itself once the room reads again (roomDeskRetry).

// roomDeskRetryEvery is how often an action that found the room offline is sent again.
const roomDeskRetryEvery = 4 * time.Second

// roomDeskAct sends p's action; then hears the room's message, fail the refusal's word.
func (s *Store) roomDeskAct(key string, p *roomPending, then func(source.RoomMessage), fail func(string)) {
	w, ok := s.src.(source.RoomWriter)
	if !ok || s.ctx == nil || s.update == nil {
		p.err = "no_writer"
		fail(p.err)
		return
	}
	if p.busy {
		return
	}
	p.busy, p.err, p.at = true, "", time.Now()
	action := p.action
	later(s, 30*time.Second, func(ctx context.Context) (source.ChatAnswer[source.RoomMessage], error) {
		return w.ChatAction(ctx, "", action)
	}, func(a source.ChatAnswer[source.RoomMessage], err error) {
		p.busy, p.at = false, time.Now()
		switch {
		case err != nil:
			p.err = "offline"
		case !a.OK:
			p.err = shownOr(a.Error, "failed")
		default:
			s.roomHeard(key, a.Value)
			then(a.Value)
			return
		}
		fail(p.err)
	})
}

// roomDeskRecord is Enter in the desk's box: the line said in the room, never a task.
// Refused, the words stay in the box with why; the same request goes on a retry.
func (s *Store) roomDeskRecord(key string) {
	d := &s.rdesk
	text := strings.TrimSpace(d.draft)
	if text == "" || (d.record != nil && d.record.busy) {
		return
	}
	if d.record == nil || d.record.action.Text != text || d.record.action.ReplyTo != d.replyTo {
		d.record = &roomPending{action: source.RoomAction{Kind: "record", RequestID: newRequestID(), Text: text, ReplyTo: d.replyTo}}
	}
	p := d.record
	s.roomDeskAct(key, p, func(source.RoomMessage) {
		if strings.TrimSpace(d.draft) == text {
			d.draft = ""
		}
		d.replyTo = 0
		if d.record == p {
			d.record = nil
		}
		d.scrollOf(deskChat).Y = 1e9 // to the foot, where the line now is
	}, func(word string) {
		if word == "bad_text" || word == "bad_action" {
			// A room from before tasks: its own line route, once.
			s.roomDeskRecordLegacy(key, p, text)
		}
	})
}

// roomDeskRecordLegacy says a line through api/room/messages' plain text, for a room that takes no actions.
func (s *Store) roomDeskRecordLegacy(key string, p *roomPending, text string) {
	page, ok := s.src.(source.RoomPage)
	if !ok {
		return
	}
	p.busy = true
	d := &s.rdesk
	later(s, 30*time.Second, func(ctx context.Context) (source.RoomMessage, error) {
		status, body := page.RoomCall(ctx, http.MethodPost, "/api/room/messages", map[string]string{"text": text})
		var b any
		json.Unmarshal(body, &b)
		if status != 200 && status != 201 {
			return source.RoomMessage{}, roomDeskErr(p7ChatErrorOf(status, b))
		}
		m, _ := p7SentMessageOf(b)
		return m, nil
	}, func(m source.RoomMessage, err error) {
		p.busy, p.at = false, time.Now()
		if err != nil {
			p.err = err.Error()
			return
		}
		p.err = ""
		if m.ID > 0 {
			s.roomHeard(key, m)
		}
		if strings.TrimSpace(d.draft) == text {
			d.draft = ""
		}
		d.replyTo = 0
		if d.record == p {
			d.record = nil
		}
	})
}

// roomDeskErr is a refusal's word as an error.
type roomDeskErr string

func (e roomDeskErr) Error() string { return string(e) }

// roomDeskOpenSend opens the hand-off preview on the chosen lines (and the one pressed, if any).
func (s *Store) roomDeskOpenSend(room source.ChatRoomNow, f roomDeskFacts, also int64) {
	d := &s.rdesk
	if also > 0 && !d.isSelected(also) {
		d.selected = append(d.selected, also)
	}
	var sources []int64
	for _, id := range d.selected {
		if m, ok := f.ByID[id]; ok && roomSelectable(m) {
			sources = append(sources, id)
		}
	}
	if len(sources) == 0 {
		return
	}
	if d.send != nil && !d.send.pending.busy {
		// The preview kept from a failed or closed hand-off keeps its request id and words.
		d.send.sources = sources
		return
	}
	if d.send != nil {
		return
	}
	agent := ""
	for _, a := range f.Agents {
		if a.ID != "" && a.Status != "offline" {
			agent = a.ID
			break
		}
	}
	if agent == "" && len(f.Agents) > 0 {
		agent = f.Agents[0].ID
	}
	d.send = &roomDispatch{pending: roomPending{action: source.RoomAction{Kind: "start", RequestID: newRequestID()}}, sources: sources, agentID: agent}
}

// roomDeskStart is Start making: the preview's lines, agent and words, sent once.
func (s *Store) roomDeskStart(key string, agents []source.RoomWorkAgent) {
	d := &s.rdesk
	send := d.send
	if send == nil || send.pending.busy || len(send.sources) == 0 {
		return
	}
	send.pending.action = source.RoomAction{Kind: "start", RequestID: send.pending.action.RequestID, SourceIDs: append([]int64(nil), send.sources...),
		AgentID: send.agentID, Instruction: strings.TrimSpace(send.instruction), Expected: strings.TrimSpace(send.expected)}
	name := roomAgentName(agents, send.agentID)
	n := len(send.sources)
	sent := map[int64]bool{}
	for _, id := range send.sources {
		sent[id] = true
	}
	s.roomDeskAct(key, &send.pending, func(source.RoomMessage) {
		if d.send == send {
			d.send = nil
		}
		var kept []int64
		for _, id := range d.selected {
			if !sent[id] {
				kept = append(kept, id)
			}
		}
		d.selected = kept
		d.handed, d.handedN, d.handedAt, d.handedSaid = name, n, time.Now(), false
		d.said = ""
	}, func(string) {})
}

// roomAgentName is an agent's name by id, else the id, else "the agent".
func roomAgentName(agents []source.RoomWorkAgent, id string) string {
	for _, a := range agents {
		if a.ID == id && a.Name != "" {
			return a.Name
		}
	}
	return shownOr(id, "agent")
}

// roomDecideKey is the pending decision's place: one per task.
func roomDecideKey(t *source.RoomTask) string { return t.ID }

// roomDeskDecide is a person's decision on a waiting task, on the revision they saw.
// A second press while one is on its way does nothing; a refusal because someone
// else already decided says so and reads the room again.
func (s *Store) roomDeskDecide(key string, t *source.RoomTask, decision, text string) {
	d := &s.rdesk
	if d.decide == nil {
		d.decide = map[string]*roomPending{}
	}
	k := roomDecideKey(t)
	p := d.decide[k]
	if p != nil && p.busy {
		return
	}
	text = strings.TrimSpace(text)
	same := p != nil && p.action.Revision == t.Revision && p.action.Decision == decision && p.action.Text == text
	if !same {
		p = &roomPending{action: source.RoomAction{Kind: "decide", RequestID: newRequestID(), TaskID: t.ID, Revision: t.Revision, Decision: decision, Text: text}}
		d.decide[k] = p
	}
	s.roomDeskAct(key, p, func(source.RoomMessage) {
		if d.decide[k] == p {
			delete(d.decide, k)
		}
		if d.typed != nil {
			delete(d.typed, t.ID)
			delete(d.typed, "rev:"+t.ID)
		}
	}, func(word string) {
		if word == "changed" || word == "stale" || word == "conflict" || word == "already_resolved" {
			if d.decide[k] == p {
				delete(d.decide, k)
			}
			d.said = "changed"
			s.p7RoomReload("")
		}
	})
}

// roomDeskRetry sends again, by itself, what found the room offline, once the room reads again.
func (s *Store) roomDeskRetry(key string, st p7RoomState) bool {
	if st.Kind != "ready" || st.Error != "" {
		return s.roomDeskOffline()
	}
	d := &s.rdesk
	due := func(p *roomPending) bool {
		return p != nil && !p.busy && p.err == "offline" && time.Since(p.at) >= roomDeskRetryEvery
	}
	if due(d.record) {
		p := d.record
		s.roomDeskAct(key, p, func(source.RoomMessage) {
			if strings.TrimSpace(d.draft) == p.action.Text {
				d.draft = ""
			}
			if d.record == p {
				d.record = nil
			}
		}, func(string) {})
	}
	if d.send != nil && due(&d.send.pending) {
		s.roomDeskStart(key, d.agents)
	}
	for k, p := range d.decide {
		if due(p) {
			k, p := k, p
			s.roomDeskAct(key, p, func(source.RoomMessage) {
				if d.decide[k] == p {
					delete(d.decide, k)
				}
			}, func(string) {})
		}
	}
	return s.roomDeskOffline()
}

// roomDeskOffline is whether anything waits for the room to come back.
func (s *Store) roomDeskOffline() bool {
	d := &s.rdesk
	if d.record != nil && d.record.err == "offline" {
		return true
	}
	if d.send != nil && d.send.pending.err == "offline" {
		return true
	}
	for _, p := range d.decide {
		if p.err == "offline" {
			return true
		}
	}
	return false
}

// roomDeskSentence is a refusal's word as the desk says it.
func roomDeskSentence(word, owner string, w *roomDeskWords) string {
	switch word {
	case "":
		return ""
	case "offline":
		return w.Offline
	case "changed", "stale", "conflict", "already_resolved":
		return w.Changed
	case "no_writer", "bad_action":
		return w.NoWriter
	case "agent_owner_only", "not_granted", "forbidden":
		return strings.Replace(w.NoPermission, "%s", owner, 1)
	}
	return p7ChatErrorSentence(word, owner)
}
