package app

import (
	"context"
	"errors"
	"strconv"
	"strings"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// STOP ON A RUNNING AGENT'S BLOCK (source.Stopping), for the person's own agents and for a room's
// member; main/stop-turn.ts looks whether it stopped, and the answer is what is said.
//
// A ROOM MEMBER ANSWERS AN AGENT'S QUESTION AND STOPS ITS TURN, AND THE FEED SAYS WHO (L446, owner
// 12-20: 「一群人在同一个沙箱里面控制不同的agents聊天，大家可以共同观察、自己回复」). A member's menu
// answer goes through the room's door (source.Remote.AnswerMenu with RoomLoose); its Stop also
// goes through the door (RoomStop); both are
// checked there as an @ is. A member types no other key into a terminal (typeKeysThen). Under an agent's block the feed names the last person
// who answered or stopped it, from the sandbox's record (source.LoosePile.Acts).

// chatActFor is how long the feed keeps saying who acted on an agent.
const chatActFor = 15 * time.Minute

// stopButton is ■ Stop on a running agent's block: the person's own agent, or a room member's. An
// agent only watching a monitor has no turn to stop. A menu up is answered, not stopped.
func (s *Store) stopButton(c *ui.Context, k Ink, a FleetAgent) {
	if _, ok := s.src.(source.Stopping); !ok {
		return
	}
	if status, watching := s.chatBlockStatus(a); status != "working" || watching {
		return
	}
	if s.loose.stopping[a.ID] {
		// On its way: the agent is looked at after the key, and a room checks its member first
		// (QA 0.8.195: a press that showed nothing was pressed again).
		chatActionButton(c, k, "chat-stop-"+a.ID, "stop", "Stopping…", false, func() {}).Label("Stopping " + a.Name).Opacity(0.6)
		return
	}
	chatActionButton(c, k, "chat-stop-"+a.ID, "stop", "Stop", false, func() { s.stopTurn(a) }).Label("Stop " + a.Name)
}

// roomStillRunning is a Stop the agent did not take (main/stop-turn.ts · still_running).
const roomStillRunning = "Still running: it did not take the stop. Press Stop again."

// stopTurn sends the Stop for a's running turn and says what became of it; a room's refusal says
// the room's sentence.
func (s *Store) stopTurn(a FleetAgent) {
	src, ok := s.src.(source.Stopping)
	if !ok || s.loose.stopping[a.ID] {
		return
	}
	id := a.ID
	if s.loose.stopping == nil {
		s.loose.stopping = map[string]bool{}
	}
	s.loose.stopping[id] = true
	cardCall(s, func(ctx context.Context) (source.StopAnswer, error) {
		return src.StopTurn(ctx, id)
	}, func(answer source.StopAnswer, err error) {
		delete(s.loose.stopping, id)
		if errors.Is(err, context.DeadlineExceeded) {
			answer, err = source.StopUnknown, nil // the key went out; only its answer is late
		}
		if err != nil {
			s.promptError(s.looseRefusal("Not stopped: ", err))
			return
		}
		s.loose.at = time.Time{} // a room's record of who stopped it, read soon
		switch answer {
		case source.Stopped:
			s.leaveToast(a.Name, "stopped")
		case source.StillRunning:
			s.promptError(a.Name + ": " + roomStillRunning)
		case source.NotRunning:
			s.leaveToast(a.Name, "nothing was running to stop")
		default:
			s.leaveToast(a.Name, "stop sent · could not see whether it stopped")
		}
	})
}

// chatLastAct is the newest act on agent id that the feed still says, or nil.
func (s *Store) chatLastAct(id string) *source.LooseAct {
	for i := len(s.loose.acts) - 1; i >= 0; i-- {
		act := &s.loose.acts[i]
		if act.TerminalID != id {
			continue
		}
		if time.Since(time.UnixMilli(int64(act.At))) > chatActFor {
			return nil
		}
		return act
	}
	return nil
}

// chatActWords is an act as the feed says it: "tutu365 answered “Yes”", "anvztor stopped it".
func chatActWords(act source.LooseAct) string {
	switch act.Act {
	case "stopped":
		return act.Who + " stopped it"
	case "answered":
		if act.Words != "" {
			return act.Who + " answered “" + act.Words + "”"
		}
		return act.Who + " answered"
	}
	return act.Who + " " + act.Act
}

// chatActLine is the muted line under a block naming who last answered or stopped the agent.
func (s *Store) chatActLine(c *ui.Context, k Ink, a FleetAgent, width float32) {
	act := s.chatLastAct(a.ID)
	if act == nil {
		return
	}
	ui.Text(c.Key("chat-act-"+a.ID), chatActWords(*act)).Font(k.metaFace()).FontSize(11).TextColor(k.Muted).
		Wrap().MaxWidth(width)
}

// menuActLabel is a menu answer as its giver saw it: the row's words, the words typed, or Esc.
func menuActLabel(menu *WaitChoice, act map[string]any) string {
	switch act["kind"] {
	case "row":
		i, _ := act["index"].(int)
		if o := menu.option(i); o != nil {
			if label := strings.TrimSpace(o.Label); label != "" {
				return label
			}
			return "option " + strconv.Itoa(i+1)
		}
	case "words":
		text, _ := act["text"].(string)
		return strings.TrimSpace(text)
	case "esc":
		return "Esc"
	}
	return ""
}
