package source

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/url"
	"strconv"
)

// Loose words (main/loose-words.ts): words said on the Agents chat page with no @ wait at the
// feed's foot, and the next @ takes them into that agent's prompt. The desktop asks its shell
// (loose:*); a phone asks the Mac's API (/api/loose, main/loose-route.ts): one pile, one way
// (owner 12-18). Each word keeps who said it, and the prompt says it as "who: words".

// LooseWord is one message waiting for an @.
type LooseWord struct {
	ID   int64   `json:"id"`
	At   float64 `json:"at"`
	Text string  `json:"text"`
	// Who said it: the account's user id, or an agent's name ("" when not known).
	Who string `json:"who,omitempty"`
}

// LooseTake is one handover: the words one agent took in, the @'s last.
type LooseTake struct {
	TerminalID string   `json:"terminalId"`
	At         float64  `json:"at"`
	Texts      []string `json:"texts"`
	// Who said each of Texts, in step with it (nil on handovers from before 12-18).
	Who []string `json:"who,omitempty"`
	// Queued: the agent was busy (or its box held someone's words), so the handover waits and goes
	// in when it is free. Read from the take's answer, not the pile.
	Queued bool `json:"-"`
}

// Line is the i-th message as the agent read it: "who: words", or the words alone.
func (t LooseTake) Line(i int) string {
	if i < len(t.Who) && t.Who[i] != "" {
		return t.Who[i] + ": " + t.Texts[i]
	}
	return t.Texts[i]
}

// LooseAct is who answered an agent's question or stopped its turn, in a sandbox (L446).
type LooseAct struct {
	TerminalID string  `json:"terminalId"`
	At         float64 `json:"at"`
	Who        string  `json:"who"`
	Act        string  `json:"act"` // answered | stopped
	Words      string  `json:"words,omitempty"`
}

// LoosePile is a workspace's waiting words, its recent handovers, and who acted on its agents.
type LoosePile struct {
	Loose []LooseWord `json:"loose"`
	Taken []LooseTake `json:"taken"`
	Acts  []LooseAct  `json:"acts,omitempty"`
}

// LooseBook is what the chat page asks of its machine about loose words.
type LooseBook interface {
	LooseList(ctx context.Context, workspaceID string) (LoosePile, error)
	LooseAdd(ctx context.Context, workspaceID, text, who string) (LooseWord, error)
	LooseDrop(ctx context.Context, workspaceID string, id int64) error
	LooseTake(ctx context.Context, terminalID, words, who string) (LooseTake, error)
}

var errNoLooseShell = errors.New("no shell")

func (o *Owner) LooseList(ctx context.Context, workspaceID string) (LoosePile, error) {
	var out LoosePile
	if o.Link == nil {
		return out, errNoLooseShell
	}
	raw, err := o.invoke(ctx, "loose:list", workspaceID)
	if err != nil {
		return out, err
	}
	return out, json.Unmarshal(raw, &out)
}

func (o *Owner) LooseAdd(ctx context.Context, workspaceID, text, who string) (LooseWord, error) {
	var out LooseWord
	if o.Link == nil {
		return out, errNoLooseShell
	}
	raw, err := o.invoke(ctx, "loose:add", workspaceID, text, who)
	if err != nil {
		return out, err
	}
	return out, json.Unmarshal(raw, &out)
}

func (o *Owner) LooseDrop(ctx context.Context, workspaceID string, id int64) error {
	if o.Link == nil {
		return errNoLooseShell
	}
	_, err := o.Link.Invoke(ctx, "loose:drop", workspaceID, id)
	return err
}

func (o *Owner) LooseTake(ctx context.Context, terminalID, words, who string) (LooseTake, error) {
	if o.Link == nil {
		return LooseTake{}, errNoLooseShell
	}
	raw, err := o.invoke(ctx, "loose:take", terminalID, words, who)
	if err != nil {
		return LooseTake{}, err
	}
	return takeAnswer(raw)
}

// takeAnswer is a take's answer, { take, dispatchId, queued }, with queued on the take.
func takeAnswer(raw []byte) (LooseTake, error) {
	var out struct {
		Take   LooseTake `json:"take"`
		Queued bool      `json:"queued"`
	}
	err := json.Unmarshal(raw, &out)
	out.Take.Queued = out.Queued
	return out.Take, err
}

// ---- a phone, through the Mac's API (main/loose-route.ts)

// RoomStop is a room member's Stop on a running turn, through the room's door, checked there as an
// @ is (main/room/room-loose.ts · turnAct). Sure is false when the keys went in and the machine
// could not tell whether the turn stopped (main/stop-turn.ts · unknown).
func (r *Remote) RoomStop(ctx context.Context, terminalID string) (sure bool, err error) {
	if !r.RoomLoose {
		return false, errors.New("not a room member's source")
	}
	raw, err := r.call(ctx, http.MethodPost, roomLoosePath, map[string]string{"loose": "stop", "terminalId": terminalID})
	if err != nil {
		return false, err
	}
	var said struct {
		Stop string `json:"stop"`
	}
	_ = json.Unmarshal(raw, &said) // a sandbox from before the answer says only ok
	return said.Stop != "unknown", nil
}

// roomLoosePath: a room member reaches the sandbox's pile through the room's message route
// (main/room/room-loose.ts), which the guest route table already opens; the room's door says
// who spoke, so no speaker is sent.
const roomLoosePath = "/api/room/messages"

func loosePath(workspaceID string) string {
	return "/api/loose?workspace=" + url.QueryEscape(workspaceID)
}

func (r *Remote) LooseList(ctx context.Context, workspaceID string) (LoosePile, error) {
	var out LoosePile
	path := loosePath(workspaceID)
	if r.RoomLoose {
		path = roomLoosePath + "?loose=1"
	}
	raw, err := r.call(ctx, http.MethodGet, path, nil)
	if err != nil {
		return out, err
	}
	return out, json.Unmarshal(raw, &out)
}

func (r *Remote) LooseAdd(ctx context.Context, workspaceID, text, who string) (LooseWord, error) {
	var out LooseWord
	if r.RoomLoose {
		var said struct {
			Word LooseWord `json:"word"`
		}
		raw, err := r.call(ctx, http.MethodPost, roomLoosePath, map[string]string{"loose": "add", "text": text})
		if err != nil {
			return out, err
		}
		err = json.Unmarshal(raw, &said)
		return said.Word, err
	}
	raw, err := r.call(ctx, http.MethodPost, "/api/loose", map[string]string{"workspace": workspaceID, "text": text, "who": who})
	if err != nil {
		return out, err
	}
	return out, json.Unmarshal(raw, &out)
}

func (r *Remote) LooseDrop(ctx context.Context, workspaceID string, id int64) error {
	if r.RoomLoose {
		_, err := r.call(ctx, http.MethodPost, roomLoosePath, map[string]any{"loose": "drop", "id": id})
		return err
	}
	_, err := r.call(ctx, http.MethodDelete, "/api/loose/"+strconv.FormatInt(id, 10)+"?workspace="+url.QueryEscape(workspaceID), nil)
	return err
}

func (r *Remote) LooseTake(ctx context.Context, terminalID, words, who string) (LooseTake, error) {
	path, body := "/api/loose/take", map[string]string{"terminalId": terminalID, "words": words, "who": who}
	if r.RoomLoose {
		path, body = roomLoosePath, map[string]string{"loose": "take", "terminalId": terminalID, "text": words}
	}
	raw, err := r.call(ctx, http.MethodPost, path, body)
	if err != nil {
		return LooseTake{}, err
	}
	return takeAnswer(raw)
}
