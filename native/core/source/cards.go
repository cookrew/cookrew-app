package source

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/url"
	"strconv"

	"github.com/cookrew/cookrew-app/native/core/api"
)

// An agent card's controls (M10): its dials, its route, its name, its checkpoints and
// their fork, its directory and the sealed slots. Each is a route of the machine's API
// (mobile-api.ts), asked by every door: the machine's own window, a phone and the console.

const (
	// CardRouteChanged is one card's route moving (card-route; SSE card-route): {terminalId, ...CardRouteState}.
	CardRouteChanged Kind = "card-route"
	// TuningChanged is one card's dials being re-read (terminal:tuning; SSE tuning): {terminalId, tuning}.
	TuningChanged Kind = "tuning"
)

// TuneAnswer is a dial turned: ok, or the reason it was refused.
type TuneAnswer struct {
	OK     bool   `json:"ok"`
	Reason string `json:"reason"`
}

// RenameOutcome is a rename by hand's answer (shared/rename-plan.ts).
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
	// PromptCut says Prompt is only the start of a longer one (turn_cut.go); nil when it is whole.
	PromptCut *TextCut `json:"promptCut,omitempty"`
}

// SecretListing is what anyone but the reader may know about a sealed secret.
type SecretListing struct {
	Name      string  `json:"name"`
	Served    bool    `json:"served"`
	UpdatedAt float64 `json:"updatedAt"`
}

// RoleSave is what POST /api/role/save takes (api.ts · saveRole).
type RoleSave struct {
	NodeID     string `json:"nodeId"`
	Name       string `json:"name"`
	RolePrompt string `json:"rolePrompt"`
}

type Tuning interface {
	// ListTuning is every card's recorded dials, by terminal id (/api/tuning).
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

// TurnTail is the newest turns of an agent's ledger, and how many turns the ledger holds.
type TurnTail struct {
	Turns  []TurnRecord `json:"turns"`
	Total  int          `json:"total"`
	Offset int          `json:"offset"`
}

// TurnTails answers the end of an agent's ledger alone: what a line of the feed draws, and
// not every turn the agent ever took.
type TurnTails interface {
	// ListTurnTail is the newest n turns, oldest first (GET /turns?limit=: shared/turn.ts · pageTurns).
	ListTurnTail(ctx context.Context, id string, n int) (TurnTail, error)
}

// ValidatedTurnTail is either a fresh tail or confirmation that the caller's tail still holds.
type ValidatedTurnTail struct {
	TurnTail
	Tag       string
	Unchanged bool
}

// TurnTailValidator reads a feed's tail: its long prompts cut (turn_cut.go), and not transferred
// again when it is unchanged.
type TurnTailValidator interface {
	RevalidateTurnTail(ctx context.Context, id string, n int, tag string) (ValidatedTurnTail, error)
	// WholeTurn is the turn of that index with all its words.
	WholeTurn(ctx context.Context, id string, index int) (TurnRecord, error)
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

func (r *Remote) ListTuning(ctx context.Context) (json.RawMessage, error) {
	return r.get(ctx, "/api/tuning")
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

// TerminalRouteSet: a refusal is the machine's answer, {error: …}, handed back as one and not
// thrown (app/cards.go · pickRoute reads it as a sentence). The route answers it as a 4xx with
// that body: it is read here as the answer it is, so its words are not said with a status after them.
func (r *Remote) TerminalRouteSet(ctx context.Context, id, route string) (json.RawMessage, error) {
	var out json.RawMessage
	err := r.API.Do(ctx, http.MethodPut, terminalPath(id, "/route"), map[string]any{"route": route}, &out)
	var refused *api.HTTPError
	if errors.As(err, &refused) && refused.Status/100 == 4 {
		var said struct {
			Error *string `json:"error"`
		}
		if json.Unmarshal([]byte(refused.Body), &said) == nil && said.Error != nil {
			return json.RawMessage(refused.Body), nil
		}
	}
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
func turnTailPath(id string, n int) string {
	return terminalPath(id, "/turns") + "?limit=" + strconv.Itoa(n)
}

func (r *Remote) ListTurnTail(ctx context.Context, id string, n int) (TurnTail, error) {
	var out TurnTail
	err := r.API.Get(ctx, turnTailPath(id, n), &out)
	return out, err
}

// OlderTurnPages lets the remote feed walk backwards without transferring the
// part of the ledger it already holds.
type OlderTurnPages interface {
	OlderTurnPage(ctx context.Context, id string, n, before int) (TurnTail, error)
}

func (r *Remote) OlderTurnPage(ctx context.Context, id string, n, before int) (TurnTail, error) {
	page, err := r.readTurnPage(ctx, turnTailPath(id, n)+"&beforeIndex="+strconv.Itoa(before), "")
	return page.TurnTail, err
}

func (r *Remote) RevalidateTurnTail(ctx context.Context, id string, n int, tag string) (ValidatedTurnTail, error) {
	return r.readTurnPage(ctx, turnTailPath(id, n), tag)
}

func (r *Remote) readTurnPage(ctx context.Context, path, tag string) (ValidatedTurnTail, error) {
	if !r.RoomLoose { // a room member's road stays whole
		path += "&promptMax=" + strconv.Itoa(FeedPromptMax)
	}
	said, err := r.API.GetTaggedGrowing(ctx, path, tag)
	if err != nil {
		return ValidatedTurnTail{}, err
	}
	if said.Unchanged {
		return ValidatedTurnTail{Unchanged: true}, nil
	}
	var out TurnTail
	if err := json.Unmarshal(said.Body, &out); err != nil {
		return ValidatedTurnTail{}, err
	}
	return ValidatedTurnTail{TurnTail: out, Tag: said.Tag}, nil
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
