package source

import (
	"context"
	"encoding/json"
	"net/http"
	"net/url"
	"strconv"
	"strings"
)

// M17: what a card asks of its machine when it is not running or was refused
// (zoom/AgentFailure.tsx, zoom/TurnRefused.tsx), and one call on another of the
// account's machines (zoom/use-remote-machine.ts · callRemote).

// CardLaunch is a card's launch check and its folder trust (agents:launch-check,
// agents:trust-folder; on a page GET …/launch-check and POST …/trust).
type CardLaunch interface {
	// LaunchCheck is the card's LaunchFailure, or null while it can start.
	LaunchCheck(ctx context.Context, id string) (json.RawMessage, error)
	// TrustFolder is {outcome, failure}.
	TrustFolder(ctx context.Context, id string) (json.RawMessage, error)
}

// SimpleMode is the refused turn's offer (access:simple-offer, access:simple).
// The desktop only: a page has no such call (remote-api.ts leaves it out).
type SimpleMode interface {
	SimpleOffer(ctx context.Context, id string) (bool, error)
	UseSimple(ctx context.Context, id string) (json.RawMessage, error)
}

// MachineAnswer is shared/remote-machine-calls.ts · RemoteMachineAnswer: status 0 is nothing.
type MachineAnswer struct {
	Status int             `json:"status"`
	Body   json.RawMessage `json:"body"`
}

// MachineCalls is one call on another machine of the account, through this
// machine's main (zoom-fleet:call) or the console's door on the relay.
type MachineCalls interface {
	CallMachine(ctx context.Context, machineID, method, route string, body map[string]any) MachineAnswer
}

// MachineCaller is what the console's reach (core/console · Reach) answers with.
type MachineCaller interface {
	CallMachine(ctx context.Context, machineID, method, route string, body map[string]any) (int, json.RawMessage)
}

func (o *Owner) LaunchCheck(ctx context.Context, id string) (json.RawMessage, error) {
	return o.invoke(ctx, "agents:launch-check", id)
}

func (o *Owner) TrustFolder(ctx context.Context, id string) (json.RawMessage, error) {
	return o.invoke(ctx, "agents:trust-folder", id)
}

func (o *Owner) SimpleOffer(ctx context.Context, id string) (bool, error) {
	raw, err := o.invoke(ctx, "access:simple-offer", id)
	if err != nil {
		return false, err
	}
	var yes bool
	_ = json.Unmarshal(raw, &yes)
	return yes, nil
}

func (o *Owner) UseSimple(ctx context.Context, id string) (json.RawMessage, error) {
	return o.invoke(ctx, "access:simple", map[string]any{"terminalId": id})
}

func (o *Owner) CallMachine(ctx context.Context, machineID, method, route string, body map[string]any) MachineAnswer {
	var args []any
	if body != nil {
		args = []any{machineID, method, route, body}
	} else {
		args = []any{machineID, method, route}
	}
	raw, err := o.invoke(ctx, "zoom-fleet:call", args...)
	if err != nil {
		return MachineAnswer{}
	}
	var a MachineAnswer
	if json.Unmarshal(raw, &a) != nil {
		return MachineAnswer{}
	}
	return a
}

func (r *Remote) LaunchCheck(ctx context.Context, id string) (json.RawMessage, error) {
	var out struct {
		Failure json.RawMessage `json:"failure"`
	}
	if err := r.API.Get(ctx, "/api/terminal/"+id+"/launch-check", &out); err != nil {
		return nil, err
	}
	if len(out.Failure) == 0 {
		return json.RawMessage("null"), nil
	}
	return out.Failure, nil
}

func (r *Remote) TrustFolder(ctx context.Context, id string) (json.RawMessage, error) {
	var out json.RawMessage
	err := r.API.Do(ctx, http.MethodPost, "/api/terminal/"+url.PathEscape(id)+"/trust", map[string]any{}, &out)
	return out, err
}

// CallMachine on a page goes through the account's reach, when it has one that calls.
func (r *Remote) CallMachine(ctx context.Context, machineID, method, route string, body map[string]any) MachineAnswer {
	c, ok := r.Account.(MachineCaller)
	if !ok || r.Account == nil {
		return MachineAnswer{}
	}
	status, raw := c.CallMachine(ctx, machineID, method, route, body)
	return MachineAnswer{Status: status, Body: raw}
}

// EventQuery is the activity log's typed read (events:query; on a page
// /api/events/query), the bar's ARTIFACTS boot (zoom/hitl-artifacts.ts).
type EventQuery interface {
	QueryEvents(ctx context.Context, query map[string]any) ([]json.RawMessage, error)
}

func (o *Owner) QueryEvents(ctx context.Context, query map[string]any) ([]json.RawMessage, error) {
	raw, err := o.invoke(ctx, "events:query", query)
	if err != nil {
		return nil, err
	}
	var rows []json.RawMessage
	err = json.Unmarshal(raw, &rows)
	return rows, err
}

func (r *Remote) QueryEvents(ctx context.Context, query map[string]any) ([]json.RawMessage, error) {
	params := url.Values{}
	for _, key := range []string{"workspaceId", "type", "since", "until", "limit", "limitPerType"} {
		if v, ok := query[key]; ok && v != nil {
			params.Set(key, jsString(v))
		}
	}
	if types, ok := query["types"].([]string); ok && len(types) > 0 {
		params.Set("types", strings.Join(types, ","))
	}
	if one, _ := query["latestPerEntity"].(bool); one {
		params.Set("latestPerEntity", "true")
	}
	var out struct {
		Events []json.RawMessage `json:"events"`
	}
	err := r.API.Get(ctx, "/api/events/query?"+params.Encode(), &out)
	return out.Events, err
}

// jsString is String(v) for the numbers and strings a query holds.
func jsString(v any) string {
	switch x := v.(type) {
	case string:
		return x
	case int:
		return strconv.Itoa(x)
	case int64:
		return strconv.FormatInt(x, 10)
	case float64:
		return strconv.FormatFloat(x, 'f', -1, 64)
	}
	b, _ := json.Marshal(v)
	return string(b)
}

// MachineTrust is this machine's one proof to the registry (zoom-fleet:trust-state,
// zoom-fleet:trust-prove): the desktop only.
type MachineTrust interface {
	// TrustState is {trusted} or null while the registry has not answered.
	TrustState(ctx context.Context) (json.RawMessage, error)
	ProveMachine(ctx context.Context) (bool, error)
}

func (o *Owner) TrustState(ctx context.Context) (json.RawMessage, error) {
	return o.invoke(ctx, "zoom-fleet:trust-state")
}

func (o *Owner) ProveMachine(ctx context.Context) (bool, error) {
	raw, err := o.invoke(ctx, "zoom-fleet:trust-prove")
	if err != nil {
		return false, err
	}
	var ok bool
	_ = json.Unmarshal(raw, &ok)
	return ok, nil
}
