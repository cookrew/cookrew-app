package source

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/url"

	"github.com/cookrew/cookrew-app/native/core/api"
)

// An agent card's controls (M10): its dials (terminal:tuning, terminal:tune),
// its route (terminal:route, terminal:route-set; card-route), its name
// (node:rename), its checkpoints (turn:history, terminal:fork, role:save),
// its directory (terminal:setCwd) and the sealed slots (secret:list,
// secret:put). The console asks the same over /api (remote-api.ts).

const (
	// CardRouteChanged is one card's route moving (card-route; SSE card-route): {terminalId, ...CardRouteState}.
	CardRouteChanged Kind = "card-route"
	// TuningChanged is one card's dials being re-read (terminal:tuning; SSE tuning): {terminalId, tuning}.
	TuningChanged Kind = "tuning"
)

// TuneAnswer is terminal:tune's answer: ok, or the reason it was refused.
type TuneAnswer struct {
	OK     bool   `json:"ok"`
	Reason string `json:"reason"`
}

// RenameOutcome is node:rename's answer (shared/rename-plan.ts).
type RenameOutcome struct {
	OK      bool   `json:"ok"`
	Name    string `json:"name"`
	Changed bool   `json:"changed"`
	Error   string `json:"error"`
}

// TurnFailure is shared/claude-failure.ts · TurnFailure.
type TurnFailure struct {
	Kind     string  `json:"kind"` // too-long signed-out refused limit busy service connection unknown
	ResetsAt float64 `json:"resetsAt,omitempty"`
}

// TurnRecord is one checkpoint (shared/turn.ts).
type TurnRecord struct {
	Index     int     `json:"index"`
	Prompt    string  `json:"prompt"`
	Reply     string  `json:"reply"`
	Title     string  `json:"title,omitempty"`
	UUID      string  `json:"uuid,omitempty"`
	StartedAt float64 `json:"startedAt"`
	EndedAt   float64 `json:"endedAt"`
	Final     bool    `json:"final,omitempty"`
	// Outcome is how a final turn ended when it did not end well (shared/turn.ts · outcome):
	// "interrupted" (stopped: Esc, a room's Stop), "failed"; "" for done.
	Outcome string `json:"outcome,omitempty"`
	// Failure is why it failed, when the harness's own record says (shared/claude-failure.ts).
	Failure *TurnFailure `json:"failure,omitempty"`
	// SeenAt is when its reply was read (shared/turn.ts · seenAt); unset while unread.
	SeenAt *float64 `json:"seenAt,omitempty"`
}

// SecretListing is what anyone but the reader may know about a sealed secret.
type SecretListing struct {
	Name      string  `json:"name"`
	Served    bool    `json:"served"`
	UpdatedAt float64 `json:"updatedAt"`
}

// RoleSave is role:save's input (api.ts · saveRole).
type RoleSave struct {
	NodeID     string `json:"nodeId"`
	Name       string `json:"name"`
	RolePrompt string `json:"rolePrompt"`
}

type Tuning interface {
	// ListTuning is every card's recorded dials, by terminal id (tuning:list; /api/tuning).
	ListTuning(ctx context.Context) (json.RawMessage, error)
	TerminalTuning(ctx context.Context, id string) (json.RawMessage, error)
	TuneTerminal(ctx context.Context, id, knob, value string) (TuneAnswer, error)
}

type CardRoutes interface {
	TerminalRoute(ctx context.Context, id string) (json.RawMessage, error)
	// TerminalRouteSet answers the card's route, or a refusal as {error}.
	TerminalRouteSet(ctx context.Context, id, route string) (json.RawMessage, error)
}

type Renamer interface {
	RenameNode(ctx context.Context, id, name string) (RenameOutcome, error)
}

type Turns interface {
	ListTurns(ctx context.Context, id string) ([]TurnRecord, error)
	// ForkTerminal forks from a checkpoint (nil: the latest).
	ForkTerminal(ctx context.Context, id string, index *int) error
}

type Roles interface {
	SaveRole(ctx context.Context, in RoleSave) error
}

type Workdirs interface {
	SetTerminalCwd(ctx context.Context, id, dir string) error
}

type Secrets interface {
	SecretList(ctx context.Context) ([]SecretListing, error)
	SecretPut(ctx context.Context, name, value string, served bool) (SecretListing, error)
}

func (o *Owner) ListTuning(ctx context.Context) (json.RawMessage, error) {
	return o.invoke(ctx, "tuning:list")
}
func (r *Remote) ListTuning(ctx context.Context) (json.RawMessage, error) {
	return r.get(ctx, "/api/tuning")
}
func (o *Owner) TerminalTuning(ctx context.Context, id string) (json.RawMessage, error) {
	return o.invoke(ctx, "terminal:tuning", id)
}
func (o *Owner) TuneTerminal(ctx context.Context, id, knob, value string) (TuneAnswer, error) {
	return ownerResult[TuneAnswer](ctx, o, "terminal:tune", id, knob, value)
}
func (o *Owner) TerminalRoute(ctx context.Context, id string) (json.RawMessage, error) {
	return o.invoke(ctx, "terminal:route", id)
}
func (o *Owner) TerminalRouteSet(ctx context.Context, id, route string) (json.RawMessage, error) {
	return o.invoke(ctx, "terminal:route-set", id, route)
}
func (o *Owner) RenameNode(ctx context.Context, id, name string) (RenameOutcome, error) {
	return ownerResult[RenameOutcome](ctx, o, "node:rename", id, name)
}
func (o *Owner) ListTurns(ctx context.Context, id string) ([]TurnRecord, error) {
	return ownerResult[[]TurnRecord](ctx, o, "turn:history", id)
}
func (o *Owner) ForkTerminal(ctx context.Context, id string, index *int) error {
	_, err := o.invoke(ctx, "terminal:fork", id, index)
	return err
}
func (o *Owner) SaveRole(ctx context.Context, in RoleSave) error {
	_, err := o.invoke(ctx, "role:save", in)
	return err
}
func (o *Owner) SetTerminalCwd(ctx context.Context, id, dir string) error {
	_, err := o.invoke(ctx, "terminal:setCwd", id, dir)
	return err
}
func (o *Owner) SecretList(ctx context.Context) ([]SecretListing, error) {
	return ownerResult[[]SecretListing](ctx, o, "secret:list")
}
func (o *Owner) SecretPut(ctx context.Context, name, value string, served bool) (SecretListing, error) {
	return ownerResult[SecretListing](ctx, o, "secret:put", name, value, served)
}

func terminalPath(id, rest string) string { return "/api/terminal/" + url.PathEscape(id) + rest }

func (r *Remote) TerminalTuning(ctx context.Context, id string) (json.RawMessage, error) {
	return r.get(ctx, terminalPath(id, "/tuning"))
}
func (r *Remote) TuneTerminal(ctx context.Context, id, knob, value string) (TuneAnswer, error) {
	return remotePost[TuneAnswer](ctx, r, terminalPath(id, "/tune"), map[string]any{"knob": knob, "value": value})
}
func (r *Remote) TerminalRoute(ctx context.Context, id string) (json.RawMessage, error) {
	return r.get(ctx, terminalPath(id, "/route"))
}
func (r *Remote) TerminalRouteSet(ctx context.Context, id, route string) (json.RawMessage, error) {
	var out json.RawMessage
	err := r.API.Do(ctx, http.MethodPut, terminalPath(id, "/route"), map[string]any{"route": route}, &out)
	return out, err
}

// RenameNode: a refusal is a 400 carrying the outcome's words, answered as an outcome (remote-api.ts).
func (r *Remote) RenameNode(ctx context.Context, id, name string) (RenameOutcome, error) {
	out, err := remotePost[RenameOutcome](ctx, r, "/api/nodes/"+url.PathEscape(id)+"/rename", map[string]any{"name": name})
	if err != nil {
		return RenameOutcome{Error: wireWords(err)}, nil
	}
	return out, nil
}
func (r *Remote) ListTurns(ctx context.Context, id string) ([]TurnRecord, error) {
	var out []TurnRecord
	err := r.API.Get(ctx, terminalPath(id, "/turns"), &out)
	return out, err
}
func (r *Remote) ForkTerminal(ctx context.Context, id string, index *int) error {
	return r.API.Do(ctx, http.MethodPost, terminalPath(id, "/fork"), map[string]any{"turnIndex": index}, nil)
}
func (r *Remote) SaveRole(ctx context.Context, in RoleSave) error {
	return r.API.Do(ctx, http.MethodPost, "/api/role/save", in, nil)
}
func (r *Remote) SetTerminalCwd(ctx context.Context, id, dir string) error {
	return r.API.Do(ctx, http.MethodPost, terminalPath(id, "/cwd"), map[string]any{"dir": dir}, nil)
}
func (r *Remote) SecretList(ctx context.Context) ([]SecretListing, error) {
	var out []SecretListing
	err := r.API.Get(ctx, "/api/secrets", &out)
	return out, err
}
func (r *Remote) SecretPut(ctx context.Context, name, value string, served bool) (SecretListing, error) {
	var out SecretListing
	err := r.API.Do(ctx, http.MethodPut, "/api/secrets/"+url.PathEscape(name), map[string]any{"value": value, "served": served}, &out)
	return out, err
}

// wireWords is a refusal's own sentence: the body's {error}, else the error.
func wireWords(err error) string {
	var wire *api.HTTPError
	if errors.As(err, &wire) {
		var body struct {
			Error string `json:"error"`
		}
		if json.Unmarshal([]byte(wire.Body), &body) == nil && body.Error != "" {
			return body.Error
		}
	}
	return err.Error()
}
