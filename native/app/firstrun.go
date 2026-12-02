package app

import (
	"context"
	"encoding/json"
	"path/filepath"
	"strings"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
)

// The first run (first-run/FirstRunScreens.tsx, first-run-state.ts): the
// computer's check (Preflight), then "What should your agent do?"
// (FirstScreen), then the wait while the first agent comes up (FirstWait).
// Its stage and task are main's (first-run:*); the console opens past it.

var firstStages = []string{"preflight", "task", "phone", "second", "closed"}

func stageAt(s string) int {
	for i, x := range firstStages {
		if x == s {
			return i
		}
	}
	return len(firstStages) - 1
}

// FirstTask is shared/first-run.ts · FirstTask.
type FirstTask struct {
	State   string   `json:"state"` // holding sent returned
	ID      string   `json:"id"`
	Words   string   `json:"words"`
	Harness string   `json:"harness"`
	Wait    string   `json:"wait"`
	Why     *string  `json:"why"`
	Fix     string   `json:"fix"`
	Lines   []string `json:"lines"`
}

// PreflightRow is shared/preflight.ts · PreflightRow.
type PreflightRow struct {
	ID       string  `json:"id"`
	Name     string  `json:"name"`
	Does     string  `json:"does"`
	State    string  `json:"state"` // found missing unknown
	Optional bool    `json:"optional"`
	Note     *string `json:"note"`
	Fix      *struct {
		Label string `json:"label"`
		Line  string `json:"line"`
	} `json:"fix"`
}

var agentTools = map[string]bool{"claude": true, "codex": true, "pi": true, "opencode": true, "agy": true, "devin": true, "dsh": true, "alma": true}

// mayContinue is preflight.ts · mayContinue: one agent tool not known missing.
func mayContinue(rows []PreflightRow) bool {
	for _, r := range rows {
		if agentTools[r.ID] && r.State != "missing" {
			return true
		}
	}
	return false
}

// firstHarness is first-run-rules.ts · firstHarness.
func firstHarness(rows []PreflightRow) string {
	for _, r := range rows {
		if agentTools[r.ID] && r.State == "found" {
			return r.Name
		}
	}
	return ""
}

type firstRun struct {
	stage    string
	task     *FirstTask
	rows     []PreflightRow
	checking bool
	recheck  bool // the person asked for the check again from the task screen
	away     bool // "Look around first"
	folder   string
	problem  string
	harness  string
	busy     bool
}

// setupRun is a Setup card's line as it runs (use-setup-terminal.ts).
type setupRun struct {
	card, line, runID string
	lastLine, asking  string
	running           bool
	err               string
	misses            int
}

func (s *Store) runFirstRun(ctx context.Context) {
	fr, ok := s.src.(source.FirstRun)
	if !ok {
		return
	}
	c, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	stage, err := fr.FirstRunRead(c)
	if err != nil || stage == "" {
		stage = "closed"
	}
	var task *FirstTask
	if stage != "closed" {
		if raw, err := fr.FirstRunTask(c); err == nil {
			json.Unmarshal(raw, &task)
		}
	}
	s.update(func() {
		if s.first == nil {
			s.first = &firstRun{}
		}
		s.first.stage, s.first.task = stage, task
		if stage == "preflight" {
			s.checkComputer()
		} else {
			s.readRoute()
			s.readAccess()
		}
		s.syncAccountNudge()
	})
}

// applyFirstRun takes first-run:changed's {stage, task}.
func (s *Store) applyFirstRun(raw json.RawMessage) {
	var v struct {
		Stage string     `json:"stage"`
		Task  *FirstTask `json:"task"`
	}
	if json.Unmarshal(raw, &v) != nil || v.Stage == "" {
		return
	}
	if s.first == nil {
		s.first = &firstRun{}
	}
	was := s.first.stage
	s.first.stage, s.first.task = v.Stage, v.Task
	s.syncAccountNudge()
	if v.Stage == "preflight" && was != "preflight" {
		s.checkComputer()
	}
}

// firstShowing is the first run over the stage: its check or its task.
func (s *Store) firstShowing() bool {
	return s.first != nil && (s.first.stage == "preflight" || s.first.stage == "task")
}

// advanceFirst is first-run-state.ts · advance: never back.
func (s *Store) advanceFirst(to string) {
	f := s.first
	if f == nil {
		return
	}
	if stageAt(to) > stageAt(f.stage) {
		f.stage = to
		s.syncAccountNudge()
	}
	if f.task != nil && f.task.State == "sent" && stageAt(f.stage) > stageAt("task") {
		f.task = nil
	}
	if fr, ok := s.src.(source.FirstRun); ok {
		go func() {
			c, cancel := context.WithTimeout(s.ctx, 10*time.Second)
			defer cancel()
			fr.FirstRunAdvance(c, to)
		}()
	}
}

// checkComputer reads the computer's check (first-run:preflight).
func (s *Store) checkComputer() {
	f := s.first
	fr, ok := s.src.(source.FirstRun)
	if f == nil || !ok || f.checking {
		return
	}
	f.checking = true
	s.readRoute()
	s.readAccess()
	s.readModelGuide()
	go func() {
		c, cancel := context.WithTimeout(s.ctx, 30*time.Second)
		defer cancel()
		raw, err := fr.FirstRunPreflight(c)
		var rows []PreflightRow
		if err == nil {
			json.Unmarshal(raw, &rows)
		}
		s.update(func() {
			s.readRemote()
			f.checking = false
			if err == nil {
				f.rows = rows
			}
		})
	}()
}

// onward leaves the check for the task: the first agent runs on the first tool found.
func (s *Store) onward() {
	f := s.first
	h := firstHarness(f.rows)
	if s.access.state != nil && s.access.state.Active != nil && len(s.access.state.Active.Tools) != 0 {
		tools := s.access.state.Active.Tools
		h = tools[0]
	search:
		for _, tool := range tools {
			for _, row := range f.rows {
				if tool == row.Name && row.State == "found" {
					h = tool
					break search
				}
			}
		}
	}
	if h != "" {
		f.harness = h
	}
	s.access.closeForm()
	f.recheck = false
	s.advanceFirst("task")
}

// chooseFolder is first-folder.ts · choose: picked, checked, made the
// workspace's primary, and the workspace named after it while it wears its seeded name.
func (s *Store) chooseFolder() {
	f := s.first
	if s.PickWorkspaceFolder == nil || f.busy {
		return
	}
	f.busy, f.problem = true, ""
	go func() {
		dir, err := s.PickWorkspaceFolder()
		if err == nil && dir != "" {
			err = s.useFolder(dir)
		}
		s.update(func() {
			f.busy = false
			switch {
			case err != nil:
				f.problem = workspaceError(err)
			case dir != "":
				f.folder = dir
			}
		})
	}()
}

func (s *Store) useFolder(picked string) error {
	ctx, cancel := context.WithTimeout(s.ctx, 20*time.Second)
	defer cancel()
	create, ok1 := s.src.(source.WorkspaceCreate)
	dirs, ok2 := s.src.(source.WorkspaceDirectories)
	wall, ok3 := s.src.(source.WorkspaceWall)
	if !ok1 || !ok2 || !ok3 {
		return source.ErrDesktopOnly
	}
	verdict, err := create.CheckWorkspace(ctx, filepath.Base(picked), picked)
	if err != nil {
		return err
	}
	if !verdict.OK {
		if verdict.Reason == "" {
			verdict.Reason = "That folder could not be used. Try another one."
		}
		return errString(verdict.Reason)
	}
	dir := picked
	raw, err := s.src.Workspaces(ctx)
	if err != nil {
		return err
	}
	var list WorkspaceList
	json.Unmarshal(raw, &list)
	var meta WorkspaceMeta
	for _, w := range list.Workspaces {
		if w.ID == list.ActiveID {
			meta = w
		}
	}
	if meta.ID == "" {
		return errString("no active workspace")
	}
	has := false
	for _, d := range append(meta.Dirs, meta.Dir) {
		has = has || d == dir
	}
	if !has {
		if err := dirs.AddWorkspaceDir(ctx, meta.ID, dir); err != nil {
			return err
		}
	}
	if err := dirs.SetPrimaryDir(ctx, meta.ID, dir); err != nil {
		return err
	}
	if meta.Name == "My Workspace" || meta.Name == s.firstAutoName {
		name := filepath.Base(dir)
		s.firstAutoName = name
		wall.RenameWorkspace(ctx, meta.ID, name)
	}
	return nil
}

type errString string

func (e errString) Error() string { return string(e) }

// exampleNames is first-run-copy.ts · exampleName.
var exampleTasks = []string{"Explain what is in this folder", "Find broken or outdated files here", "Write a short README for this folder"}
var exampleNames = map[string]string{exampleTasks[0]: "Folder Tour", exampleTasks[1]: "File Check", exampleTasks[2]: "Readme Writer"}

// startFirstAgent is GlobalPrompt.tsx · makeNew for the first task: the
// harness may start, a folder is chosen, and an orchestrating agent that
// waits for its tool (patient) gets the words.
func (s *Store) startFirstAgent() {
	f := s.first
	d := s.draftOf("first-task")
	words := strings.TrimSpace(*d)
	makers, ok := s.src.(source.Makers)
	fr, ok2 := s.src.(source.FirstRun)
	if words == "" || f.busy || !ok || !ok2 {
		return
	}
	harness := f.harness
	if harness == "" {
		harness = "Claude Code"
	}
	f.busy, f.problem = true, ""
	var cards []Card
	if s.Workspace != nil {
		cards = s.Workspace.Nodes
	}
	x, y := nextSpot(cards)
	go func() {
		ctx, cancel := context.WithTimeout(s.ctx, 60*time.Second)
		defer cancel()
		fail := func(why string) { s.update(func() { f.busy, f.problem = false, why }) }
		if blocked, err := fr.FirstRunCanStart(ctx, harness); err == nil && blocked != "" {
			fail(blocked)
			return
		}
		if f.folder == "" && s.PickWorkspaceFolder != nil {
			dir, err := s.PickWorkspaceFolder()
			if err != nil {
				fail(workspaceError(err))
				return
			}
			if dir == "" {
				s.update(func() { f.busy = false })
				return
			}
			if err := s.useFolder(dir); err != nil {
				fail(workspaceError(err))
				return
			}
			s.update(func() { f.folder = dir })
		}
		name, auto := exampleNames[words], false
		if name == "" {
			name, auto = NameFromPrompt(words), true
		}
		opts := map[string]any{"name": name, "preset": harness, "position": map[string]float64{"x": x, "y": y},
			"orch": true, "prompt": words, "patient": true}
		if auto {
			opts["autoName"] = true
		}
		raw, err := makers.CreateTerminal(ctx, opts)
		if err != nil {
			fail("That agent could not be made: " + err.Error())
			return
		}
		var made struct {
			ID string `json:"id"`
		}
		json.Unmarshal(raw, &made)
		s.update(func() {
			f.busy = false
			*s.draftOf("first-task") = ""
			if made.ID != "" {
				s.focus = made.ID
			}
		})
	}()
}

// discardFirstTask gives the words back (first-run:discard).
func (s *Store) discardFirstTask() {
	if fr, ok := s.src.(source.FirstRun); ok {
		go func() {
			c, cancel := context.WithTimeout(s.ctx, 10*time.Second)
			defer cancel()
			fr.FirstRunDiscard(c)
		}()
	}
}
