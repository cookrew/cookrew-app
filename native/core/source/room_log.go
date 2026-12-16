package source

import (
	"context"
	"encoding/json"
	"errors"
)

// The room's chat (main/room-log.ts, shared/room-log.ts): people and agents
// write to one room per workspace; an @ reaches one agent with what it has
// not seen since its last @. The desktop asks its shell (room-log:*); a page
// on another machine has no such route yet, so a Remote is not a RoomLogBook.

// RoomLogPerson is who wrote: a person (no terminalId) or an agent's card.
type RoomLogPerson struct {
	Name       string `json:"name"`
	TerminalID string `json:"terminalId,omitempty"`
}

// RoomLogEntry is one message: say (to the room), mention (to an agent), reply (an agent's turn).
type RoomLogEntry struct {
	ID   int64           `json:"id"`
	At   float64         `json:"at"`
	Kind string          `json:"kind"`
	From RoomLogPerson   `json:"from"`
	To   []RoomLogPerson `json:"to,omitempty"`
	Text string          `json:"text"`
}

// RoomGivenSent is one named agent's share of an @: its dispatch, and how much unread chat went with it.
type RoomGivenSent struct {
	TerminalID string `json:"terminalId"`
	DispatchID string `json:"dispatchId"`
	Queued     bool   `json:"queued"`
	Unread     int    `json:"unread"`
	Older      int    `json:"older"`
	// Error says why this one did not take it ("" when it did).
	Error string `json:"error,omitempty"`
}

// RoomMentionSent is an @ on its way: the one logged entry, and each named agent's share.
type RoomMentionSent struct {
	Entry RoomLogEntry    `json:"entry"`
	Sent  []RoomGivenSent `json:"sent"`
}

// RoomLogBook is what the chat page asks of its machine about the room's chat.
type RoomLogBook interface {
	RoomLogList(ctx context.Context, workspaceID string, limit int) ([]RoomLogEntry, error)
	RoomLogSay(ctx context.Context, workspaceID, text string) (RoomLogEntry, error)
	RoomLogMention(ctx context.Context, terminalIDs []string, words string) (RoomMentionSent, error)
}

var errNoShell = errors.New("no shell")

func (o *Owner) RoomLogList(ctx context.Context, workspaceID string, limit int) ([]RoomLogEntry, error) {
	if o.Link == nil {
		return nil, errNoShell
	}
	raw, err := o.invoke(ctx, "room-log:list", workspaceID, limit)
	if err != nil {
		return nil, err
	}
	var out []RoomLogEntry
	return out, json.Unmarshal(raw, &out)
}

func (o *Owner) RoomLogSay(ctx context.Context, workspaceID, text string) (RoomLogEntry, error) {
	var out RoomLogEntry
	if o.Link == nil {
		return out, errNoShell
	}
	raw, err := o.invoke(ctx, "room-log:say", workspaceID, text)
	if err != nil {
		return out, err
	}
	return out, json.Unmarshal(raw, &out)
}

func (o *Owner) RoomLogMention(ctx context.Context, terminalIDs []string, words string) (RoomMentionSent, error) {
	var out RoomMentionSent
	if o.Link == nil {
		return out, errNoShell
	}
	raw, err := o.invoke(ctx, "room-log:mention", terminalIDs, words)
	if err != nil {
		return out, err
	}
	return out, json.Unmarshal(raw, &out)
}
