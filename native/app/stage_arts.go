package app

import (
	"crypto/rand"
	"encoding/json"
	"fmt"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
)

// The agent's artifacts. Owner 12-15: the full view draws no column of them; they stand
// in the Shelf, the agent's own first after the pinned (agents_chat_side.go · shelfOrdered),
// and a press on one there opens it under the transcript (p2_attach.go). The makers live in
// the Shelf's button group (chat_shelf_tools.go).

type artsState struct {
	making     string
	err        string
	errAgent   string
	secretOpen bool
	secretRaw  string
	// secretRoom is the Shelf's 🔒+ (not an agent's): its box makes a secret for the room,
	// and the full view's own box stays shut. roomErr is that maker's failure, said in the
	// Shelf (owner 12-15: the makers moved into the Shelf's button group).
	secretRoom bool
	roomErr    string
	// open is the artifact shown under openFor's transcript (attach-view.ts · AttachPanel); cut is the
	// transcript's height while it shows (P2).
	open, openFor string
	cut           float32
	// fl is the cards floating over the transcript (arts_float.go).
	fl artFloats
	// railFront is the pinned browser tapped live in the Agents view's rail (pin.go · railSections), "" for the first.
	railFront string
	// pinErr is why the Mac refused pinErrFor's pin, for its own full view to say (item.go).
	pinErr, pinErrFor string
	// opening is a browser card made for a file (media_open.go), opened once the workspace has it.
	opening   string
	openingAt time.Time
	// openingFull: the card waited on opens in full, never floated over a transcript (a Shelf +
	// made it, owner 12-16: 「点击创建后打开对应视图」). openingAgent is an agent a Bench + made,
	// opened in full once the fleet has it.
	openingFull bool
	// openingPoll: a wake-up is on its way to look for the card again (media_open.go · openMadeCard).
	openingPoll  bool
	openingAgent string
}

// artsOf is the agent's own browsers and notes, as the thumbs draw them, with who else holds each.
func (s *Store) artsOf(a *FleetAgent) []thing {
	ws := s.openWorkspace()
	if ws == nil {
		return nil
	}
	_, things := itemsOf(ws, s.canvasOrder(ws))
	// Newest wire first (terminal-attachments.ts walks the connections from the end);
	// the fleet lists them in connection order.
	var out []thing
	for i := len(a.Attachments) - 1; i >= 0; i-- {
		if got, ok := things[a.Attachments[i].ID]; ok {
			out = append(out, got)
		}
	}
	return out
}

func newUUID() string {
	var b [16]byte
	rand.Read(b[:])
	b[6] = b[6]&0x0f | 0x40
	b[8] = b[8]&0x3f | 0x80
	return fmt.Sprintf("%x-%x-%x-%x-%x", b[0:4], b[4:6], b[6:8], b[8:10], b[10:16])
}

func (s *Store) nodesOf(kind string) ([]Card, []string) {
	if s.Workspace == nil {
		return nil, nil
	}
	var names []string
	for _, n := range s.Workspace.Nodes {
		if n.Kind == kind {
			names = append(names, n.Name)
		}
	}
	return s.Workspace.Nodes, names
}

// storeAndWire is the card stored, then given to the agent; done hears whether it was.
func (s *Store) storeAndWire(a *FleetAgent, node map[string]any, what string, done func(bool)) {
	st := &s.deep.arts
	makers, ok1 := s.src.(source.Makers)
	wire, ok2 := s.src.(source.Wiring)
	st.errAgent = a.ID
	if !ok1 || !ok2 {
		st.err = "This build cannot create a " + what + "."
		if done != nil {
			done(false)
		}
		return
	}
	st.making, st.err = what, ""
	agentID, agentName, ctx := a.ID, a.Name, s.ctx
	go func() {
		id, _ := node["id"].(string)
		raw, err := makers.AddNode(ctx, node)
		msg := ""
		if err != nil {
			msg = "That " + what + " could not be made: Error: " + err.Error()
		} else {
			var made struct{ ID string }
			if json.Unmarshal(raw, &made) == nil && made.ID != "" {
				id = made.ID
			}
			if err := wire.ConnectNodes(ctx, agentID, id); err != nil {
				msg = "The " + what + " was made but could not be given to " + agentName + ": Error: " + err.Error()
			}
		}
		s.update(func() {
			st.making = ""
			st.err = msg
			if done != nil {
				done(msg == "")
			}
		})
	}()
}
