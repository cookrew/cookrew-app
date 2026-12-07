package source

import (
	"context"
	"encoding/json"
	"net/http"
)

// SAVED ROLES v2 (src/shared/role.ts, src/main/role-service.ts): a role is a
// distilled, scrubbed prompt plus skills and a kind. The desktop asks its
// daemon over the owner link (role:list, role:show, role:distill,
// role:save-draft, role:give, role:take-back); the console asks the same over
// /api/roles and /api/role/<verb> (mobile-api.ts).

// RoleSkill is one skill: its SKILL.md name, when to use it, and its body.
type RoleSkill struct {
	Name        string `json:"name"`
	Description string `json:"description"`
	Body        string `json:"body,omitempty"`
}

// RoleSource is where a role was distilled from.
type RoleSource struct {
	Agent  string `json:"agent"`
	Preset string `json:"preset"`
	Turns  struct {
		From int `json:"from"`
		To   int `json:"to"`
	} `json:"turns"`
	DistilledAt float64 `json:"distilledAt"`
}

// RoleDraft is what the review sheet edits: nothing is on disk until it is saved.
type RoleDraft struct {
	Name    string      `json:"name"`
	Kind    string      `json:"kind"`
	Lane    string      `json:"lane,omitempty"`
	Summary string      `json:"summary"`
	Prompt  string      `json:"prompt"`
	Skills  []RoleSkill `json:"skills"`
	Source  *RoleSource `json:"source,omitempty"`
}

// RoleFinding is a secret the scan found: which field, which credential shape.
type RoleFinding struct {
	Where string `json:"where"`
	Kind  string `json:"kind"`
}

// SavedRole is a role as listed: the skills' bodies stay on disk (RoleDetail has them).
type SavedRole struct {
	ID      string      `json:"id"`
	Name    string      `json:"name"`
	Kind    string      `json:"kind"`
	Lane    string      `json:"lane,omitempty"`
	Summary string      `json:"summary"`
	Prompt  string      `json:"prompt"`
	Skills  []RoleSkill `json:"skills"`
	Source  *RoleSource `json:"source,omitempty"`
	SavedAt float64     `json:"savedAt"`
	Legacy  bool        `json:"legacy,omitempty"`
	Preset  string      `json:"preset,omitempty"`
}

// RoleDetail is a role with its skills' bodies: what the detail view shows.
type RoleDetail struct {
	Role   SavedRole   `json:"role"`
	Skills []RoleSkill `json:"skills"`
}

// RoleDistilled is role:distill's answer: a draft and what would stop its save.
type RoleDistilled struct {
	Draft    RoleDraft     `json:"draft"`
	Findings []RoleFinding `json:"findings"`
}

// RoleSaved is role:save-draft's answer: the role, or why it was refused.
type RoleSaved struct {
	OK       bool          `json:"ok"`
	Role     *SavedRole    `json:"role,omitempty"`
	Replaced bool          `json:"replaced,omitempty"`
	Error    string        `json:"error,omitempty"`
	Findings []RoleFinding `json:"findings,omitempty"`
}

// SessionRole is a role given to one session (the dashed badge); Pending while it waits for the turn to end.
type SessionRole struct {
	RoleID  string  `json:"roleId"`
	Name    string  `json:"name"`
	Kind    string  `json:"kind"`
	Pending bool    `json:"pending,omitempty"`
	GivenAt float64 `json:"givenAt"`
}

// RoleBook is the saved roles v2.
type RoleBook interface {
	Roles(ctx context.Context) ([]SavedRole, error)
	RoleShow(ctx context.Context, role string) (RoleDetail, error)
	RoleDistill(ctx context.Context, terminalID string) (RoleDistilled, error)
	RoleSaveDraft(ctx context.Context, draft RoleDraft) (RoleSaved, error)
	RoleGive(ctx context.Context, role, terminalID string) (SessionRole, error)
	RoleTakeBack(ctx context.Context, terminalID string) error
	RoleDelete(ctx context.Context, role string) error
}

func (o *Owner) Roles(ctx context.Context) ([]SavedRole, error) {
	return ownerResult[[]SavedRole](ctx, o, "role:list")
}
func (o *Owner) RoleShow(ctx context.Context, role string) (RoleDetail, error) {
	return ownerResult[RoleDetail](ctx, o, "role:show", role)
}
func (o *Owner) RoleDistill(ctx context.Context, terminalID string) (RoleDistilled, error) {
	return ownerResult[RoleDistilled](ctx, o, "role:distill", terminalID)
}
func (o *Owner) RoleSaveDraft(ctx context.Context, draft RoleDraft) (RoleSaved, error) {
	return ownerResult[RoleSaved](ctx, o, "role:save-draft", draft)
}
func (o *Owner) RoleGive(ctx context.Context, role, terminalID string) (SessionRole, error) {
	return ownerResult[SessionRole](ctx, o, "role:give", map[string]string{"role": role, "terminalId": terminalID})
}
func (o *Owner) RoleTakeBack(ctx context.Context, terminalID string) error {
	_, err := o.invoke(ctx, "role:take-back", terminalID)
	return err
}

func (o *Owner) RoleDelete(ctx context.Context, role string) error {
	_, err := o.invoke(ctx, "role:delete", role)
	return err
}

func (r *Remote) RoleDelete(ctx context.Context, role string) error {
	var out json.RawMessage
	return r.API.Do(ctx, http.MethodPost, "/api/role/delete", map[string]any{"name": role}, &out)
}

func (r *Remote) Roles(ctx context.Context) ([]SavedRole, error) {
	var out []SavedRole
	err := r.API.Get(ctx, "/api/roles", &out)
	return out, err
}
func (r *Remote) RoleShow(ctx context.Context, role string) (RoleDetail, error) {
	return remotePost[RoleDetail](ctx, r, "/api/role/show", map[string]any{"role": role})
}
func (r *Remote) RoleDistill(ctx context.Context, terminalID string) (RoleDistilled, error) {
	return remotePost[RoleDistilled](ctx, r, "/api/role/distill", map[string]any{"terminalId": terminalID})
}
func (r *Remote) RoleSaveDraft(ctx context.Context, draft RoleDraft) (RoleSaved, error) {
	return remotePost[RoleSaved](ctx, r, "/api/role/save-draft", map[string]any{"draft": draft})
}
func (r *Remote) RoleGive(ctx context.Context, role, terminalID string) (SessionRole, error) {
	return remotePost[SessionRole](ctx, r, "/api/role/give", map[string]any{"role": role, "terminalId": terminalID})
}
func (r *Remote) RoleTakeBack(ctx context.Context, terminalID string) error {
	var out json.RawMessage
	return r.API.Do(ctx, http.MethodPost, "/api/role/take-back", map[string]any{"terminalId": terminalID}, &out)
}
