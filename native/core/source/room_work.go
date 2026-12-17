package source

import (
	"context"
	"encoding/json"
	"net/http"
)

// RoomWriter is optional so an older source can still show and use the legacy room.
type RoomWriter interface {
	ChatAction(context.Context, string, RoomAction) (ChatAnswer[RoomMessage], error)
}

type RoomAction struct {
	Kind        string  `json:"kind"`
	RequestID   string  `json:"requestId,omitempty"`
	SourceIDs   []int64 `json:"sourceIds,omitempty"`
	AgentID     string  `json:"agentId,omitempty"`
	Instruction string  `json:"instruction"`
	Expected    string  `json:"expected,omitempty"`
	TaskID      string  `json:"taskId,omitempty"`
	Revision    int     `json:"revision,omitempty"`
	Decision    string  `json:"decision,omitempty"`
	Text        string  `json:"text,omitempty"`
	ReplyTo     int64   `json:"replyTo,omitempty"`
}

type RoomWorkAgent struct {
	ID     string `json:"id"`
	Name   string `json:"name"`
	Status string `json:"status"`
}

type RoomTask struct {
	ID          string              `json:"id"`
	Revision    int                 `json:"revision"`
	State       string              `json:"state"`
	SourceIDs   []int64             `json:"sourceIds"`
	AgentID     string              `json:"agentId"`
	AgentName   string              `json:"agentName"`
	RequestedBy string              `json:"requestedBy"`
	Instruction string              `json:"instruction"`
	Expected    string              `json:"expected"`
	Versions    []RoomTaskVersion   `json:"versions"`
	Question    *RoomTaskQuestion   `json:"question"`
	Resolution  *RoomTaskResolution `json:"resolution"`
	Error       string              `json:"error"`
}

type RoomTaskVersion struct {
	Number int     `json:"number"`
	Text   string  `json:"text"`
	At     float64 `json:"at"`
}

type RoomTaskQuestion struct {
	Text    string   `json:"text"`
	Options []string `json:"options"`
}

type RoomTaskResolution struct {
	By       string  `json:"by"`
	Decision string  `json:"decision"`
	At       float64 `json:"at"`
}

func (o *Owner) ChatAction(ctx context.Context, deviceID string, action RoomAction) (ChatAnswer[RoomMessage], error) {
	return roomAnswer[ChatAnswer[RoomMessage]](o, ctx, "chat:action", deviceID, action)
}

func (r *Remote) ChatAction(ctx context.Context, _ string, action RoomAction) (ChatAnswer[RoomMessage], error) {
	status, body := r.RoomCall(ctx, http.MethodPost, "/api/room/messages", map[string]RoomAction{"action": action})
	var data struct {
		Message RoomMessage `json:"message"`
		Error   string      `json:"error"`
	}
	if status == 0 {
		return ChatAnswer[RoomMessage]{Error: "offline"}, nil
	}
	if err := json.Unmarshal(body, &data); err != nil {
		return ChatAnswer[RoomMessage]{Error: "failed"}, err
	}
	if (status == http.StatusOK || status == http.StatusCreated) && data.Message.ID > 0 {
		return ChatAnswer[RoomMessage]{OK: true, Value: data.Message}, nil
	}
	return ChatAnswer[RoomMessage]{Error: roomActionError(status, data.Error)}, nil
}

func roomActionError(status int, code string) string {
	switch code {
	case "room_ended", "agent_owner_only", "not_granted":
		return code
	case "members_unknown", "room_state_unknown":
		return "unchecked"
	case "agent_unknown", "task_unknown":
		return "changed"
	}
	switch status {
	case http.StatusUnauthorized:
		return "removed"
	case http.StatusForbidden:
		return "not_granted"
	case http.StatusConflict:
		return "changed"
	case http.StatusTooManyRequests:
		return "busy"
	case http.StatusBadRequest, http.StatusRequestEntityTooLarge:
		return "bad_text"
	case http.StatusServiceUnavailable, http.StatusBadGateway, http.StatusGatewayTimeout:
		return "offline"
	default:
		return "failed"
	}
}
