package source

import (
	"context"
	"net/http"
	"net/url"
	"strconv"
)

type ActionResult struct {
	OK            bool
	Reason, Error string
}
type StrayPane struct {
	Session, TerminalID, Name, Cwd, WorkspaceName string
	Proved                                        bool
}
type Strays interface {
	StrayPanes(context.Context) ([]StrayPane, error)
	EndStrayPane(context.Context, string) (ActionResult, error)
}

func (o *Owner) StrayPanes(ctx context.Context) ([]StrayPane, error) {
	return ownerResult[[]StrayPane](ctx, o, "strays:list")
}
func (r *Remote) StrayPanes(ctx context.Context) ([]StrayPane, error) {
	var result struct{ Strays []StrayPane }
	err := r.API.Get(ctx, "/api/strays", &result)
	return result.Strays, err
}
func (o *Owner) EndStrayPane(ctx context.Context, session string) (ActionResult, error) {
	return ownerResult[ActionResult](ctx, o, "strays:end", session)
}
func (r *Remote) EndStrayPane(ctx context.Context, session string) (ActionResult, error) {
	return remotePost[ActionResult](ctx, r, "/api/strays/"+url.PathEscape(session)+"/end", nil)
}

type GitInfo struct {
	IsRepo, Dirty       bool
	Root, Branch, Error string
	Ahead, Behind       int
}
type GitReader interface {
	GitInfo(context.Context, string) (*GitInfo, error)
}

func (o *Owner) GitInfo(ctx context.Context, dir string) (*GitInfo, error) {
	return ownerResult[*GitInfo](ctx, o, "git:info", dir)
}
func (r *Remote) GitInfo(ctx context.Context, dir string) (*GitInfo, error) {
	var result *GitInfo
	err := r.API.Get(ctx, "/api/git?dir="+url.QueryEscape(dir), &result)
	return result, err
}

type LaneInfo struct {
	Path, Branch, Base string
	IsMain, Dirty      bool
	Conflicts          []string
	Ahead, Behind      int
}
type LandResult struct {
	OK, Closed             bool
	Commits                int
	Landed, Reason, Detail string
	Files                  []string
	Gate                   *string
}
type Lanes interface {
	ListLanes(context.Context, string) ([]LaneInfo, error)
	OpenLane(context.Context, string, string) error
	LandLane(context.Context, string, bool) (LandResult, error)
	CloseLane(context.Context, string) error
	AutoLand(context.Context, string, bool) error
}

func (o *Owner) ListLanes(ctx context.Context, dir string) ([]LaneInfo, error) {
	return ownerResult[[]LaneInfo](ctx, o, "lane:list", dir)
}
func (o *Owner) OpenLane(ctx context.Context, id, name string) error {
	_, err := o.invoke(ctx, "lane:open", id, name)
	return err
}
func (o *Owner) LandLane(ctx context.Context, id string, close bool) (LandResult, error) {
	return ownerResult[LandResult](ctx, o, "lane:land", id, map[string]bool{"close": close})
}
func (o *Owner) CloseLane(ctx context.Context, id string) error {
	_, err := o.invoke(ctx, "lane:close", id, false)
	return err
}
func (o *Owner) AutoLand(ctx context.Context, id string, on bool) error {
	_, err := o.invoke(ctx, "lane:auto", id, on)
	return err
}
func (r *Remote) ListLanes(ctx context.Context, dir string) ([]LaneInfo, error) {
	var result []LaneInfo
	err := r.API.Get(ctx, "/api/lanes?dir="+url.QueryEscape(dir), &result)
	return result, err
}
func (r *Remote) OpenLane(ctx context.Context, id, name string) error {
	_, err := remotePost[any](ctx, r, "/api/lanes/open", map[string]string{"nodeId": id, "name": name})
	return err
}
func (r *Remote) LandLane(ctx context.Context, id string, close bool) (LandResult, error) {
	return remotePost[LandResult](ctx, r, "/api/lanes/land", map[string]any{"nodeId": id, "close": close})
}
func (r *Remote) CloseLane(ctx context.Context, id string) error {
	_, err := remotePost[any](ctx, r, "/api/lanes/close", map[string]any{"nodeId": id, "force": false})
	return err
}
func (r *Remote) AutoLand(ctx context.Context, id string, on bool) error {
	_, err := remotePost[any](ctx, r, "/api/lanes/auto", map[string]any{"nodeId": id, "on": on})
	return err
}

func remotePost[T any](ctx context.Context, r *Remote, path string, body any) (T, error) {
	var result T
	err := r.API.Do(ctx, http.MethodPost, path, body, &result)
	return result, err
}

type Checkpoint struct {
	Index                int
	Title, Prompt, Reply string
}
type History interface {
	TurnHistory(context.Context, string) ([]Checkpoint, error)
}
type LineageSegment struct {
	SessionID string
	Count     int
	Entries   []TraceIndexEntry
}
type TraceIndexEntry struct {
	Index                     int
	Title, Text, Prompt, Kind string
}
type Lineage interface {
	LineageSegments(context.Context, string) ([]LineageSegment, error)
	RestoreSegment(context.Context, string, int, string) (ActionResult, error)
}

func (o *Owner) TurnHistory(ctx context.Context, id string) ([]Checkpoint, error) {
	return ownerResult[[]Checkpoint](ctx, o, "turn:history", id)
}
func (r *Remote) TurnHistory(ctx context.Context, id string) ([]Checkpoint, error) {
	var result []Checkpoint
	err := r.API.Get(ctx, "/api/terminal/"+url.PathEscape(id)+"/turns", &result)
	return result, err
}
func (o *Owner) LineageSegments(ctx context.Context, id string) ([]LineageSegment, error) {
	return ownerResult[[]LineageSegment](ctx, o, "trace:lineage", id)
}
func (o *Owner) RestoreSegment(ctx context.Context, id string, index int, session string) (ActionResult, error) {
	return ownerResult[ActionResult](ctx, o, "agent:restore-checkpoint", id, index, session)
}

type MetricEvent struct {
	Type, EntityID, EntityName, WorkspaceID, WorkspaceName, Actor, Details string
	Timestamp                                                              int64
	DurationMS                                                             *float64
}
type Metrics interface {
	MetricEvents(context.Context, int64, int) ([]MetricEvent, error)
}

func (o *Owner) MetricEvents(ctx context.Context, since int64, limit int) ([]MetricEvent, error) {
	return ownerResult[[]MetricEvent](ctx, o, "events:query", map[string]any{"since": since, "limit": limit})
}
func (r *Remote) MetricEvents(ctx context.Context, since int64, limit int) ([]MetricEvent, error) {
	var result struct{ Events []MetricEvent }
	query := url.Values{"since": {strconv.FormatInt(since, 10)}, "limit": {strconv.Itoa(limit)}}
	err := r.API.Get(ctx, "/api/events/query?"+query.Encode(), &result)
	return result.Events, err
}
