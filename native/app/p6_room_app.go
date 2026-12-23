package app

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"time"

	"github.com/cookrew/cookrew-app/native/core/api"
	"github.com/cookrew/cookrew-app/native/core/source"
	"github.com/egoist/mygo/ui"
)

// A MEMBER IN ANOTHER ACCOUNT'S ROOM SEES IT AS THE OWNER'S APP DRAWS IT
// (owner 2026-12-10: 「把沙箱的UIUX做成和本地版本一致……大家都是在同一个聊天室，
// 可以操作同一段对话，只限制agent view视图中直接与LIVE terminal沟通」).
//
// The room's workspace stands up as a whole app in this window, as another
// machine of the account does (p6_machine_guest.go): a Store of its own on a
// Remote source whose calls go through main's room door (source.RoomTransport,
// main/room/room-guest-door.ts), which adds this member's guest pass and device
// proof and carries the member's routes only. So the Agents view, the full
// view, the artifacts and the cards are the very code the owner's window runs.
//
// The one limit, kept on both sides: nothing is typed into a terminal. Here no
// key leaves the member's app (typeKeysThen), and the sandbox's door carries no
// route that takes one. The prompt box says its words to the room instead
// (memberSubmit): the room's agent answers them in the same conversation every
// member and the owner read.

// errMemberKeys is why a member's key went nowhere: a room's LIVE terminal is the owner's to type into.
var errMemberKeys = errors.New("the room’s terminal is read-only here: say it in the box instead")

// roomDoorSource is a source that reaches main's room door (the desktop's, over the owner link).
type roomDoorSource interface {
	RoomDoor() http.RoundTripper
}

// p6RoomApp is one member's open room: the sandbox and the app standing for its workspace.
type p6RoomApp struct {
	deviceID string
	// state: probing (the room's canvas asked once), open (the app stands), or refused: a
	// relay, registry or sandbox from before members read the canvas — P6's own page then,
	// asked again after p6RoomProbeAgain.
	state string
	at    time.Time
	st    *Store
	stop  context.CancelFunc
}

// p6RoomProbeAgain is how long a room whose canvas was refused keeps P6's own page before it is asked again.
const p6RoomProbeAgain = time.Minute

// roomMember is what makes a Store a room member's app: whose room, and how its words are said.
type roomMember struct {
	owner string
	// say says the words in the room (an ask of its agent); done hears the refusal, "" when said.
	say func(words string, done func(said string))
	// reads are this member's own reads in the room (member_reads.go); nil keeps none.
	reads *memberReads
	// me is this member's user id, as the room's door names them (the app around the room is signed in, not the room's Store).
	me func() string
	// makeKey and makeID are the make on its way (member_make.go · memberMakeID): its words and request id.
	makeKey, makeID string
}

// p6RoomAppFor is the app for the member's open room, once its canvas answered;
// nil meanwhile, and where this window has no room door or the room's canvas
// was refused (P6's own member page is drawn then).
func (s *Store) p6RoomAppFor(row *source.RoomRow) *Store {
	a := s.p6.roomApp
	if a != nil && a.deviceID == row.DeviceID {
		if a.state == "refused" && time.Since(a.at) > p6RoomProbeAgain {
			s.p6RoomProbe(row)
		}
		return a.st
	}
	s.p6RoomAppClose()
	s.p6RoomProbe(row)
	return nil
}

// roomClient is an API client on main's room door for one room.
func roomClient(door roomDoorSource, owner, deviceID string) *api.Client {
	client := api.NewConsole(func() string { return "" })
	client.HTTP = &http.Client{Transport: door.RoomDoor()}
	client.Enter(api.Scope{Base: source.RoomBase(owner, deviceID)})
	return client
}

// p6RoomProbe asks the room's canvas once: answered, the app stands up; refused, P6's page stays.
func (s *Store) p6RoomProbe(row *source.RoomRow) {
	door, ok := s.src.(roomDoorSource)
	if !ok || s.ctx == nil || s.update == nil {
		return
	}
	a := &p6RoomApp{deviceID: row.DeviceID, state: "probing", at: time.Now()}
	if old := s.p6.roomApp; old != nil && old.deviceID == row.DeviceID {
		old.state, old.at = "probing", time.Now()
		a = old
	}
	s.p6.roomApp = a
	room := *row
	client := roomClient(door, room.Owner, room.DeviceID)
	later(s, 20*time.Second, func(ctx context.Context) (json.RawMessage, error) {
		var canvas json.RawMessage
		if err := client.Get(ctx, "/api/workspace", &canvas); err != nil {
			return nil, err
		}
		var shape struct {
			Nodes []json.RawMessage `json:"nodes"`
		}
		return canvas, json.Unmarshal(canvas, &shape)
	}, func(canvas json.RawMessage, err error) {
		if s.p6.roomApp != a || a.state != "probing" {
			return
		}
		if err != nil {
			a.state, a.at = "refused", time.Now()
			return
		}
		s.p6RoomAppOpen(a, &room, door, canvas)
	})
}

// p6RoomAppOpen stands the member's app up for a room whose canvas answered. That
// answer is its first canvas: the app does not ask the sandbox for it a second time.
func (s *Store) p6RoomAppOpen(a *p6RoomApp, row *source.RoomRow, door roomDoorSource, canvas json.RawMessage) {
	deviceID, owner := row.DeviceID, row.Owner
	// It opens on the room's crew, as a room is entered for its agent (its workspaces stop holds the one).
	st := &Store{dockHost: s, stop: StopAgents}
	st.p6.guestIn = true
	st.PathRelayed, st.PathMachines, st.PathDesktop = true, true, "@"+owner+"’s sandbox"
	st.member = &roomMember{owner: owner, say: func(words string, done func(string)) { s.p6RoomSay(deviceID, words, done) },
		reads: newMemberReads(s.Kept, owner, deviceID), me: s.looseWho}
	st.firstCanvas = canvas
	ctx, cancel := context.WithCancel(s.ctx)
	a.state, a.st, a.stop = "open", st, cancel
	st.Run(ctx, &source.Remote{API: roomClient(door, owner, deviceID), RoomLoose: true}, s.update)
}

// p6RoomAppClose lets go of the open room's app.
func (s *Store) p6RoomAppClose() {
	if a := s.p6.roomApp; a != nil && a.stop != nil {
		a.stop()
	}
	s.p6.roomApp = nil
}

// p6RoomSay says a member's words in the room, as the room's own box does
// (p6MemberSend): with @agent an ask of its agent, else a line for the room.
func (s *Store) p6RoomSay(deviceID, words string, done func(said string)) {
	chat, ok := s.roomChat()
	if !ok {
		done("offline")
		return
	}
	ask := p7ComposerRoute("member", words) == "ask"
	key, _ := s.p7MemberRoom(deviceID)
	later(s, 30*time.Second, func(ctx context.Context) (source.ChatAnswer[source.RoomMessage], error) {
		if ask {
			return chat.ChatSend(ctx, deviceID, words)
		}
		return chat.ChatPost(ctx, deviceID, words)
	}, func(a source.ChatAnswer[source.RoomMessage], err error) {
		switch {
		case err != nil:
			done("offline")
		case !a.OK:
			done(a.Error)
		default:
			s.roomHeard(key, a.Value)
			done("")
		}
	})
}

// memberAsk is the words a member's box sends: an ask of the room's agent, as
// the owner's box speaks to it. Words that already name @agent go as they are.
func memberAsk(words string) string {
	if p7MentionsAgent(words) {
		return words
	}
	return "@agent " + words
}

// memberAskAbout is memberAsk with the sentence the words answer: whether they name the agent is
// read from the words alone, not from the quote.
func memberAskAbout(words, said string) string {
	if p7MentionsAgent(words) {
		return said
	}
	return "@agent " + said
}

// memberSubmit is Enter or Send in a member's app: the box's words to the
// room's agent through the room, never typed into its terminal. Refused, the
// words come back into the box with the room's sentence for why.
func (s *Store) memberSubmit(to string, rows []whoRow) {
	d := s.promptDraft(to)
	text := *d
	words := strings.TrimSpace(text)
	if words == "" || s.member == nil {
		return
	}
	*d = ""
	owner := s.member.owner
	said, unquote := s.takeQuote(to, words)
	s.member.say(memberAskAbout(words, said), func(said string) {
		if said == "" {
			s.chatReadOnSend(to, words) // a reply reads what it answers, for this member alone
			return
		}
		unquote()
		if *s.promptDraft(to) == "" {
			*s.promptDraft(to) = text
		}
		s.promptError(p7ChatErrorSentence(said, owner))
	})
	s.leaveToast(s.agentName(to, rows), shownWords(words))
}

// p6RoomCommand is the window's title line stepping through the member's app
// (as guestCommand): the room has one workspace, so its outermost step is out.
func (s *Store) p6RoomCommand(st *Store, kind string) {
	switch kind {
	case "device":
		s.p6LeaveRoom()
	case "workspace":
		st.openFull("")
		st.openItem("")
		st.card, st.focus = "", ""
		st.goStop(StopAgents)
	case "back":
		switch {
		case st.full != "":
			st.openFull("")
		case st.item != "":
			st.openItem("")
		case st.card != "":
			st.card, st.focus = "", ""
		case st.stop == StopArtifacts:
			st.goStop(StopAgents)
		default:
			s.p6LeaveRoom()
		}
	}
}

// p6RoomAppView draws the member's app over the stage (z 46, as another
// machine's), with the window's title line naming the room. True when drawn.
func (s *Store) p6RoomAppView(c *ui.Context, row *source.RoomRow, w, h float64) bool {
	st := s.p6RoomAppFor(row)
	if st == nil {
		return false
	}
	// Its devices stop is this window's, not the room's: arriving there is leaving the room (as guestRouter).
	if st.stop == StopDevices {
		s.p6LeaveRoom()
		steadyGap(c)
		return true
	}
	if !s.p7RoomUI.Open && st.full == "" && st.item == "" && st.card == "" && c.Shortcut(0, ui.KeyEscape) {
		s.p6LeaveRoom()
		steadyGap(c)
		return true
	}
	fw, fh := float32(w), float32(h)
	ui.Box(c).Absolute().Left(0).Top(0).Size(fw, fh).ZIndex(46).Clip().OnClick(func() {}).
		Label(row.Workspace + ", @" + row.Owner + "’s room").Children(func() { st.viewSized(c, fw, fh) })
	in := p6GuestCrumbs("@"+row.Owner+"’s sandbox", st)
	if in.workspace == "" {
		in.workspace = row.Workspace
	}
	s.p7Inside = in
	s.p7GuestCommand = func(kind string) { s.p6RoomCommand(st, kind) }
	return true
}
