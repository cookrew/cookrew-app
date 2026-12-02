package source

import (
	"context"
	"encoding/json"
	"net/http"
)

// Teams: saved team templates, roles, forking and saving a team, the doors
// this Mac serves (TeamForkPicker.tsx, TeamSaveBar.tsx, ImportServedSheet.tsx).
// The desktop asks its daemon (team:*, role:list, serving:*, template:import);
// the console asks the machine over /api (remote-api.ts), where the serving
// side is the desktop's own and answers empty.
type Teams interface {
	TeamList(ctx context.Context) ([]TeamMeta, error)
	RoleList(ctx context.Context) ([]AgentRole, error)
	TeamFork(ctx context.Context, spec TeamForkSpec) error
	TeamSave(ctx context.Context, name string, nodeIDs []string) error
	TemplateImport(ctx context.Context, team string) error
	ServingList(ctx context.Context) ([]ServedTeam, error)
	ServingSessions(ctx context.Context) ([]ServingSession, error)
}

// TeamMeta is shared/model.ts · TeamMeta.
type TeamMeta struct {
	Name          string     `json:"name"`
	SavedAt       float64    `json:"savedAt"`
	NodeCount     int        `json:"nodeCount"`
	TerminalCount int        `json:"terminalCount"`
	Preview       *TeamGraph `json:"preview,omitempty"`
}

// TeamGraph is shared/model.ts · TeamGraph.
type TeamGraph struct {
	Items  []TeamGraphItem `json:"items"`
	Cables []struct {
		A string `json:"a"`
		B string `json:"b"`
	} `json:"cables"`
}

type TeamGraphItem struct {
	ID       string `json:"id"`
	Kind     string `json:"kind"`
	Name     string `json:"name"`
	Position struct {
		X float64 `json:"x"`
		Y float64 `json:"y"`
	} `json:"position"`
	Size struct {
		Width  float64 `json:"width"`
		Height float64 `json:"height"`
	} `json:"size"`
}

// AgentRole is the part of shared/model.ts · AgentRole the picker reads.
type AgentRole struct {
	Name   string `json:"name"`
	Preset string `json:"preset"`
}

// TeamForkSpec is shared/model.ts · TeamForkSpec.
type TeamForkSpec struct {
	Name          string           `json:"name,omitempty"`
	NodeIDs       []string         `json:"nodeIds"`
	Choices       []TeamForkChoice `json:"choices"`
	FromSavedTeam string           `json:"fromSavedTeam,omitempty"`
	Dirs          []string         `json:"dirs"`
	Worktree      bool             `json:"worktree"`
}

type TeamForkChoice struct {
	NodeID      string `json:"nodeId"`
	Mode        string `json:"mode"`
	TargetDir   string `json:"targetDir"`
	TurnIndexes []int  `json:"turnIndexes,omitempty"`
	RoleName    string `json:"roleName,omitempty"`
}

// ServedTeam is the part of ServedTeamCard.tsx · ServedTeam the shelf reads.
type ServedTeam struct {
	ServiceID  string `json:"serviceId"`
	TemplateID string `json:"templateId"`
}

type ServingSession struct {
	ServiceID string `json:"serviceId"`
}

func (o *Owner) TeamList(ctx context.Context) ([]TeamMeta, error) {
	return ownerResult[[]TeamMeta](ctx, o, "team:list")
}
func (o *Owner) RoleList(ctx context.Context) ([]AgentRole, error) {
	return ownerResult[[]AgentRole](ctx, o, "role:list")
}
func (o *Owner) TeamFork(ctx context.Context, spec TeamForkSpec) error {
	_, err := o.invoke(ctx, "team:fork", spec)
	return err
}
func (o *Owner) TeamSave(ctx context.Context, name string, nodeIDs []string) error {
	_, err := o.invoke(ctx, "team:save", name, nodeIDs)
	return err
}
func (o *Owner) TemplateImport(ctx context.Context, team string) error {
	_, err := o.invoke(ctx, "template:import", team)
	return err
}
func (o *Owner) ServingList(ctx context.Context) ([]ServedTeam, error) {
	return ownerResult[[]ServedTeam](ctx, o, "serving:list")
}
func (o *Owner) ServingSessions(ctx context.Context) ([]ServingSession, error) {
	return ownerResult[[]ServingSession](ctx, o, "serving:sessions")
}

func (r *Remote) TeamList(ctx context.Context) ([]TeamMeta, error) {
	var out []TeamMeta
	err := r.API.Get(ctx, "/api/teams", &out)
	return out, err
}
func (r *Remote) RoleList(ctx context.Context) ([]AgentRole, error) {
	var out []AgentRole
	err := r.API.Get(ctx, "/api/roles", &out)
	return out, err
}

// TeamFork sits the console at the forked workspace, as remote-api.ts · sitAt does.
func (r *Remote) TeamFork(ctx context.Context, spec TeamForkSpec) error {
	var data struct {
		Seat string `json:"seat"`
	}
	if err := r.API.Do(ctx, http.MethodPost, "/api/team/fork", map[string]any{"spec": spec}, &data); err != nil {
		return err
	}
	r.mu.Lock()
	r.setSeat(data.Seat)
	r.mu.Unlock()
	return nil
}
func (r *Remote) TeamSave(ctx context.Context, name string, nodeIDs []string) error {
	return r.API.Do(ctx, http.MethodPost, "/api/team/save", map[string]any{"name": name, "nodeIds": nodeIDs}, nil)
}
func (r *Remote) TemplateImport(ctx context.Context, team string) error {
	return r.API.Do(ctx, http.MethodPost, "/api/templates/import", map[string]any{"team": team}, nil)
}

// The serving side is the desktop's: the console answers empty (remote-api.ts).
func (r *Remote) ServingList(context.Context) ([]ServedTeam, error)         { return nil, nil }
func (r *Remote) ServingSessions(context.Context) ([]ServingSession, error) { return nil, nil }

// ── importing a served team (the caller side; api.ts · serve*) ──

// Serve is the import sheet and its gate. Every answer is kept as the
// daemon wrote it; the sheet reads it (import_gate.go).
type Serve interface {
	ServeInspect(ctx context.Context, link string) (json.RawMessage, error)
	ServeBrowse(ctx context.Context, link string) (json.RawMessage, error)
	ServeGate(ctx context.Context, link, intent string) (json.RawMessage, error)
	ServeCheckout(ctx context.Context, link string) (json.RawMessage, error)
	ServeSettle(ctx context.Context, link, rail, session, shown string) (json.RawMessage, error)
	ServeImport(ctx context.Context, link string, paid *Paid) (json.RawMessage, error)
}

// Paid is what the gate settled on, carried to the placed card.
type Paid struct {
	Price string `json:"price"`
	Asset string `json:"asset"`
	Rail  string `json:"rail"`
}

func optional(s string) any {
	if s == "" {
		return nil
	}
	return s
}

func (o *Owner) ServeInspect(ctx context.Context, link string) (json.RawMessage, error) {
	return o.invoke(ctx, "serve:inspect", link)
}
func (o *Owner) ServeBrowse(ctx context.Context, link string) (json.RawMessage, error) {
	return o.invoke(ctx, "serve:browse", link)
}
func (o *Owner) ServeGate(ctx context.Context, link, intent string) (json.RawMessage, error) {
	if intent == "" {
		return o.invoke(ctx, "serve:gate", link)
	}
	return o.invoke(ctx, "serve:gate", link, intent)
}
func (o *Owner) ServeCheckout(ctx context.Context, link string) (json.RawMessage, error) {
	return o.invoke(ctx, "serve:checkout", link)
}
func (o *Owner) ServeSettle(ctx context.Context, link, rail, session, shown string) (json.RawMessage, error) {
	args := []any{link, rail}
	if session != "" || shown != "" {
		args = append(args, optional(session))
	}
	if shown != "" {
		args = append(args, shown)
	}
	return o.invoke(ctx, "serve:settle", args...)
}
func (o *Owner) ServeImport(ctx context.Context, link string, paid *Paid) (json.RawMessage, error) {
	if paid == nil {
		return o.invoke(ctx, "serve:import", link)
	}
	return o.invoke(ctx, "serve:import", link, nil, paid)
}

func (r *Remote) servePost(ctx context.Context, path string, body map[string]any) (json.RawMessage, error) {
	var out json.RawMessage
	err := r.API.Do(ctx, http.MethodPost, path, body, &out)
	return out, err
}
func (r *Remote) ServeInspect(ctx context.Context, link string) (json.RawMessage, error) {
	return r.servePost(ctx, "/api/serve/inspect", map[string]any{"link": link})
}
func (r *Remote) ServeBrowse(ctx context.Context, link string) (json.RawMessage, error) {
	return r.servePost(ctx, "/api/serve/browse", map[string]any{"link": link})
}
func (r *Remote) ServeGate(ctx context.Context, link, intent string) (json.RawMessage, error) {
	body := map[string]any{"link": link}
	if intent == "buy" {
		body["intent"] = intent
	}
	return r.servePost(ctx, "/api/serve/gate", body)
}

// ServeCheckout: the console opens the hosted page itself; here the address is
// handed back and the caller decides where it opens.
func (r *Remote) ServeCheckout(ctx context.Context, link string) (json.RawMessage, error) {
	return r.servePost(ctx, "/api/serve/checkout", map[string]any{"link": link})
}
func (r *Remote) ServeSettle(ctx context.Context, link, rail, session, shown string) (json.RawMessage, error) {
	body := map[string]any{"link": link, "rail": rail, "session": optional(session)}
	if shown != "" {
		body["shown"] = shown
	}
	return r.servePost(ctx, "/api/serve/settle", body)
}
func (r *Remote) ServeImport(ctx context.Context, link string, paid *Paid) (json.RawMessage, error) {
	body := map[string]any{"link": link}
	if paid != nil {
		body["paid"] = paid
	}
	return r.servePost(ctx, "/api/serve/import", body)
}

// ── cloud sandboxes (new-thing/DesktopDeviceCreation.tsx · desktopSandboxes) ──

// CloudSandboxes orders and ends sandbox devices. Each answer is a CloudAnswer
// ({ok, value} | {ok:false, why} | {ok:false, reason}) as the daemon wrote it.
type CloudSandboxes interface {
	SandboxProviders(ctx context.Context) (json.RawMessage, error)
	SandboxOrders(ctx context.Context) (json.RawMessage, error)
	SandboxOrder(ctx context.Context, provider, firstTask string) (json.RawMessage, error)
	SandboxEnd(ctx context.Context, id string) (json.RawMessage, error)
}

func (o *Owner) SandboxProviders(ctx context.Context) (json.RawMessage, error) {
	return o.invoke(ctx, "cloud:sandbox-providers")
}
func (o *Owner) SandboxOrders(ctx context.Context) (json.RawMessage, error) {
	return o.invoke(ctx, "cloud:sandbox-orders")
}
func (o *Owner) SandboxOrder(ctx context.Context, provider, firstTask string) (json.RawMessage, error) {
	in := map[string]string{"provider": provider}
	if firstTask != "" {
		in["firstTask"] = firstTask
	}
	return o.invoke(ctx, "cloud:sandbox-order", in)
}
func (o *Owner) SandboxEnd(ctx context.Context, id string) (json.RawMessage, error) {
	return o.invoke(ctx, "cloud:sandbox-end", id)
}
