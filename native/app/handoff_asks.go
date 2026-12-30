package app

import (
	"context"
	"log"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// A CARD THAT NEEDS YOU (owner 12-20). An agent that reaches a page only the
// person should act on (a sign-in, a code, a CAPTCHA, a payment) leaves the
// card there and hands it over (`cookrew browser handoff`). The artifacts say
// so the way the agents do:
//
//   - the capsule's artifacts count turns to the wait's colour;
//   - the card leads the artifacts list, "needs you", with the agent's words;
//   - the card's page wears a strip over it: who asks, for what, and the way
//     to hand it back. The person does the step in the page; the agent never does.
//
// Handed back, the row and the strip go and the agent's command returns.

// handoff is one such card as the machine lists it (shared/browser-handoff.ts).
type handoff struct {
	CardID      string `json:"cardId"`
	CardName    string `json:"cardName"`
	WorkspaceID string `json:"workspaceId"`
	AgentName   string `json:"agentName"`
	Reason      string `json:"reason"`
}

const (
	handBackDone     = "done"
	handBackDecline  = "declined"
	handoffReadTries = 6
	handoffStripWide = 560
)

// readHandoffs asks the machine for its open handoffs once: a desktop hears
// only changes after it (the stream of a phone starts with the list). A room
// member's app has no such stream: it asks the room's door again every while.
// member is whether the store is a room member's, as whoever starts this read it.
func (s *Store) readHandoffs(ctx context.Context, member bool) {
	src, ok := s.src.(source.Handoffs)
	if !ok || s.update == nil {
		return
	}
	if member {
		s.pollMemberHandoffs(ctx, src)
		return
	}
	s.askHandoffs(ctx, src)
}

// askHandoffs reads the open handoffs once, trying again while nobody answers.
func (s *Store) askHandoffs(ctx context.Context, src source.Handoffs) {
	if s.update == nil {
		return
	}
	for try := 0; try < handoffReadTries && ctx.Err() == nil; try++ {
		c, cancel := context.WithTimeout(ctx, 10*time.Second)
		raw, err := src.Handoffs(c)
		cancel()
		if err == nil {
			s.update(func() {
				if ctx.Err() == nil {
					s.applyHandoffs(raw)
				}
			})
			return
		}
		// The app can open before the machine answers (source.go · Workspace).
		select {
		case <-ctx.Done():
		case <-time.After(500 * time.Millisecond):
		}
	}
}

// memberHandoffEvery is how often a room member's app asks for the artifacts handed to them.
const memberHandoffEvery = 10 * time.Second

// pollMemberHandoffs keeps a room member's list of what was handed to them, until the room's app closes.
func (s *Store) pollMemberHandoffs(ctx context.Context, src source.Handoffs) {
	for ctx.Err() == nil {
		c, cancel := context.WithTimeout(ctx, 10*time.Second)
		raw, err := src.Handoffs(c)
		cancel()
		if err == nil {
			s.update(func() {
				if ctx.Err() == nil {
					s.applyHandoffs(raw)
				}
			})
		}
		select {
		case <-ctx.Done():
		case <-time.After(memberHandoffEvery):
		}
	}
}

// handoffOf is the card's open handoff, or nil.
func (s *Store) handoffOf(id string) *handoff {
	for i := range s.handoffs {
		if s.handoffs[i].CardID == id {
			return &s.handoffs[i]
		}
	}
	return nil
}

// handBack hands the card back to its agent (UI thread): gone from the list at
// once, and read again when the machine did not take it.
func (s *Store) handBack(id, outcome string) {
	src, ok := s.src.(source.Handoffs)
	if !ok {
		return
	}
	kept := make([]handoff, 0, len(s.handoffs))
	over := make(map[string]bool, len(s.handedOver))
	for _, h := range s.handoffs {
		if h.CardID != id {
			kept = append(kept, h)
			over[h.CardID] = true
		}
	}
	s.handoffs, s.handedOver = kept, over
	ctx := s.ctx
	if ctx == nil {
		ctx = context.Background()
	}
	signedIn, _ := s.Native.(NativeHandOver)
	go func() {
		if signedIn != nil && outcome == handBackDone {
			signedIn.HandOver(ctx, id)
		}
		c, cancel := context.WithTimeout(ctx, 10*time.Second)
		defer cancel()
		if err := src.HandBack(c, id, outcome); err != nil && ctx.Err() == nil {
			log.Printf("cookrew: the card was not handed back: %v", err)
			// One read, in a room member's app too: it asks the door every while as it is, and
			// each hand-back not taken started one more such asking, for as long as the room stood.
			s.askHandoffs(ctx, src)
		}
	}()
}

// dockWithoutAsked is the changed artifacts less the cards that need the person: those lead the list.
func dockWithoutAsked(items []m17Artifact, asked map[string]bool) []m17Artifact {
	if len(asked) == 0 {
		return items
	}
	out := make([]m17Artifact, 0, len(items))
	for _, a := range items {
		if !asked[a.ID] {
			out = append(out, a)
		}
	}
	return out
}

// dockArtifactWords is the artifacts list's count: "1 needs you · 12 changed".
func dockArtifactWords(asks, changed int) string {
	if asks == 0 {
		return itoa(changed) + " changed"
	}
	words := itoa(asks) + " need you"
	if asks == 1 {
		words = "1 needs you"
	}
	if changed > 0 {
		words += " · " + itoa(changed) + " changed"
	}
	return words
}

// dockArtifactsLabel is the capsule's artifacts icon in words.
func dockArtifactsLabel(d dockPendingData) string {
	label := dockCountLabel("Artifacts", len(d.items)+len(d.ritems), "changed")
	if n := len(d.asks); n > 0 {
		label += ", " + dockArtifactWords(n, 0)
	}
	return label
}

// dockAskRow is a card that needs the person, in the artifacts list: the agent's words, then its name.
func (s *Store) dockAskRow(c *ui.Context, k Ink, h handoff) {
	label := "Browser: " + h.CardName + ", needs you, " + h.Reason + ", from " + h.AgentName
	sub := "needs you · " + h.Reason + " · " + h.AgentName
	s.dockRow(c, k, "dock-ask-"+h.CardID, label, h.CardName, sub, "", true, func() {
		ui.Box(c).Size(36, 24).Children(func() {
			ui.Box(c).Absolute().Left(0).Top(0).Right(0).Bottom(0).Radius(k.R(4)).Clip().Children(func() { p6ItemPage(c, k, h.CardID, "browser") })
			p6Dot(c, k)
		})
	}, func() { s.openHandoff(h) })
}

// openHandoff goes to the card, in its workspace.
func (s *Store) openHandoff(h handoff) {
	front := s.frontWorkspace()
	if h.WorkspaceID == "" || (front != nil && front.ID == h.WorkspaceID) || s.m17OnCanvas(front)[h.CardID] {
		s.openItem(h.CardID)
		// Another machine's screen handed over: straight into it, the card left open to hand back at.
		if machine, far, ok := machineScreenCard(s.itemCard(h.CardID)); ok && s.accountMachine(machine) != nil {
			s.openMachineScreen(machine, far)
		}
		return
	}
	s.p6OpenItems(h.WorkspaceID, h.CardID, true)
}
