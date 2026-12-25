package source

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"math"
	"net/http"
	"net/url"

	"github.com/cookrew/cookrew-app/native/core/api"
)

// The global prompt's own roads (M09): the presets a new agent can take
// (preset:list; /api/presets), an answer to a waiting agent's menu
// (menu:answer; POST /api/terminal/:id/menu), a reply read in the Mac's
// local voice (speak:available, speak:audio, speak:cancel; POST /api/speak),
// a file saved for the prompt (attach:save; POST /api/attachments) and the
// Mac's ear (listen:available, listen:start, listen:stop; listen:event).

// ListenChanged carries one of the Mac's ear's events: {kind: partial|final|error, text, alternates, message}.
const ListenChanged Kind = "listen"

// LaunchOffer is what a harness takes at launch (shared/launch-tune.ts).
type LaunchOffer struct {
	Harness   string              `json:"harness"`
	Model     []string            `json:"model"`
	Effort    []string            `json:"effort"`
	EffortFor map[string][]string `json:"effortFor,omitempty"`
}

// Preset is one row of preset:list: a harness, or a saved team (`cookrew call · <team>`).
type Preset struct {
	Name    string       `json:"name"`
	Command string       `json:"command"`
	Launch  *LaunchOffer `json:"launch"`
	// HasLaunch is whether the row said `launch` at all (absent: read off the command).
	HasLaunch bool `json:"-"`
}

func (p *Preset) UnmarshalJSON(b []byte) error {
	type plain Preset
	var raw map[string]json.RawMessage
	if err := json.Unmarshal(b, &raw); err != nil {
		return err
	}
	_, p.HasLaunch = raw["launch"]
	return json.Unmarshal(b, (*plain)(p))
}

// MenuAnswer is "this menu, this act" (wait-answer.ts · deliver).
type MenuAnswer struct {
	Menu  string         `json:"menu"`
	Brief string         `json:"brief,omitempty"`
	Act   map[string]any `json:"act"`
	// Label is the answer as its giver saw it (the row's words): a sandbox's feed says who answered what.
	Label string `json:"label,omitempty"`
}

// MenuResult is the answer's fate: ok, or moved / refused.
type MenuResult struct {
	OK     bool   `json:"ok"`
	Reason string `json:"reason"`
}

// Prompting is the box's roads both ends have.
type Prompting interface {
	ListPresets(ctx context.Context) ([]Preset, error)
	AnswerMenu(ctx context.Context, terminalID string, answer MenuAnswer) (MenuResult, error)
	SpeakAvailable(ctx context.Context) (bool, error)
	// SpeakAudio is one chunk in the local voice: its bytes and their type.
	SpeakAudio(ctx context.Context, requestID, text, lang string) ([]byte, string, error)
	SpeakCancel(requestID string)
	// SaveAttachment stores bytes on the agents' machine and answers their path.
	SaveAttachment(ctx context.Context, name string, data []byte) (string, error)
}

// Ear is the Mac's own recognizer, the desktop's only.
type Ear interface {
	ListenAvailable(ctx context.Context) (bool, error)
	ListenStart(ctx context.Context) (bool, error)
	ListenStop(ctx context.Context) error
}

// AttachLimit is the most bytes SaveAttachment carries from the window: what its own door
// takes (OwnBodyMax), which is what one line of the owner link holds as base64.
func (o *Owner) AttachLimit() int {
	if o.own == nil {
		return OwnBodyMax - 64*1024
	}
	return o.own.AttachLimit()
}

// AttachLimit is the most bytes SaveAttachment carries on this road: its body's cap less the
// room a request's head takes, or no cap of the road's own.
func (r *Remote) AttachLimit() int {
	if r.BodyMax <= 0 {
		return math.MaxInt
	}
	return r.BodyMax - 64*1024
}

func (o *Owner) ListenAvailable(ctx context.Context) (bool, error) {
	v, err := o.Link.Invoke(ctx, "listen:available")
	b, _ := v.(bool)
	return b, err
}

func (o *Owner) ListenStart(ctx context.Context) (bool, error) {
	v, err := o.Link.Invoke(ctx, "listen:start")
	b, _ := v.(bool)
	return b, err
}

func (o *Owner) ListenStop(ctx context.Context) error {
	_, err := o.Link.Invoke(ctx, "listen:stop")
	return err
}

func (r *Remote) ListPresets(ctx context.Context) ([]Preset, error) {
	var out []Preset
	raw, err := r.get(ctx, "/api/presets")
	if err == nil {
		err = json.Unmarshal(raw, &out)
	}
	return out, err
}

func (r *Remote) AnswerMenu(ctx context.Context, id string, answer MenuAnswer) (MenuResult, error) {
	var out MenuResult
	if r.RoomLoose {
		// A room member answers through the room's door (main/room/room-loose.ts · turnAct).
		body := map[string]any{"loose": "menu", "terminalId": id, "answer": answer, "label": answer.Label}
		err := r.API.Do(ctx, http.MethodPost, roomLoosePath, body, &out)
		return out, err
	}
	err := r.API.Do(ctx, http.MethodPost, r.seatedPath("/api/terminal/"+url.PathEscape(id)+"/menu"), answer, &out)
	return out, err
}

// SpeakAvailable asks the machine whether its local voice is installed (GET /api/speak), which
// also warms it for the reply about to land. A machine with no such question (404) is asked
// per chunk, as before: its refusal there says why.
func (r *Remote) SpeakAvailable(ctx context.Context) (bool, error) {
	var out struct {
		Available bool `json:"available"`
	}
	err := r.API.Get(ctx, r.seatedPath("/api/speak"), &out)
	var refused *api.HTTPError
	if errors.As(err, &refused) && refused.Status == http.StatusNotFound {
		return true, nil
	}
	return out.Available, err
}

func (r *Remote) SpeakAudio(ctx context.Context, _, text, lang string) ([]byte, string, error) {
	body := map[string]string{"text": text}
	if lang != "" {
		body["lang"] = lang
	}
	b, _ := json.Marshal(body)
	return r.API.Raw(ctx, http.MethodPost, r.seatedPath("/api/speak"), "application/json", bytes.NewReader(b))
}

// SpeakCancel: the caller's context ends the request.
func (r *Remote) SpeakCancel(string) {}

func (r *Remote) SaveAttachment(ctx context.Context, name string, data []byte) (string, error) {
	b, _, err := r.API.Raw(ctx, http.MethodPost, r.seatedPath("/api/attachments?name="+url.QueryEscape(name)), "application/octet-stream", bytes.NewReader(data))
	if err != nil {
		return "", err
	}
	var out struct {
		Path string `json:"path"`
	}
	err = json.Unmarshal(b, &out)
	return out.Path, err
}

func (r *Remote) seatedPath(path string) string {
	r.mu.Lock()
	defer r.mu.Unlock()
	return seated(path, r.seat)
}

// structToMap is v as the generic form the owner link carries.
func structToMap(v any) map[string]any {
	b, _ := json.Marshal(v)
	var m map[string]any
	json.Unmarshal(b, &m)
	return m
}
