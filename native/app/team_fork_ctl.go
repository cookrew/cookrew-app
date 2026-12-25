package app

import (
	"context"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
)

// TeamForkPicker.tsx's doings: what it reads when it opens (saved teams,
// roles, which teams are taking calls), a terminal's checkpoints when its row
// opens (TeamTurnChooser.tsx), and the fork itself (POST /api/team/fork).

// openTeamFork opens the picker on the focused workspace; seed is the ids that
// arrive ticked (none: the whole workspace).
func (s *Store) openTeamFork(seed map[string]bool) {
	teams, ok := s.src.(source.Teams)
	if !ok || s.Workspace == nil {
		return
	}
	s.moreOpen = false
	f := newTeamFork(s.Workspace, seed)
	s.teams.fork = f
	alive := func() bool { return s.teams.fork == f }
	later(s, 15*time.Second, teams.TeamList, func(v []source.TeamMeta, err error) {
		if !alive() {
			return
		}
		if err != nil {
			f.apiMissing = true
			return
		}
		f.teams = v
	})
	later(s, 15*time.Second, teams.RoleList, func(v []source.AgentRole, err error) {
		if alive() && err == nil {
			f.roles = v
		}
	})
	later(s, 15*time.Second, teams.ServingList, func(v []source.ServedTeam, err error) {
		if alive() && err == nil {
			f.served = v
		}
	})
	later(s, 15*time.Second, teams.ServingSessions, func(v []source.ServingSession, err error) {
		if !alive() || err != nil {
			return
		}
		counts := map[string]int{}
		for _, one := range v {
			counts[one.ServiceID]++
		}
		f.sessions = counts
	})
}

// forkTurns reads a terminal's checkpoints once, when its chooser first opens.
func (s *Store) forkTurns(f *teamFork, id string) {
	if _, asked := f.turns[id]; asked {
		return
	}
	f.turns[id] = nil
	cards, ok := s.src.(source.Turns)
	if !ok {
		empty := []source.TurnRecord{}
		f.turns[id] = &empty
		return
	}
	later(s, 15*time.Second, func(ctx context.Context) ([]source.TurnRecord, error) { return cards.ListTurns(ctx, id) },
		func(v []source.TurnRecord, err error) {
			if err != nil || v == nil {
				v = []source.TurnRecord{}
			}
			f.turns[id] = &v
		})
}

func (s *Store) toggleForkRow(f *teamFork, id string) {
	f.expanded[id] = !f.expanded[id]
	if f.expanded[id] {
		s.forkTurns(f, id)
	}
}

func (s *Store) runTeamFork(f *teamFork) {
	teams, ok := s.src.(source.Teams)
	if !ok || f.busy || f.incompleteAssembly() != nil || f.nothingIncluded() {
		return
	}
	f.busy, f.problem = true, ""
	spec := f.spec()
	later(s, 2*time.Minute, func(ctx context.Context) (struct{}, error) { return struct{}{}, teams.TeamFork(ctx, spec) },
		func(_ struct{}, err error) {
			if err != nil {
				f.busy = false
				f.problem = wordsOf(err)
				return
			}
			if s.teams.fork == f {
				s.teams.fork = nil
			}
			s.reloadWorkspaces()
		})
}

// reloadWorkspaces reads the list and the focused workspace again after
// something made or switched one (a fork, a template).
func (s *Store) reloadWorkspaces() {
	go func() {
		ctx, cancel := context.WithTimeout(s.ctx, 15*time.Second)
		defer cancel()
		list, listErr := s.src.Workspaces(ctx)
		state, stateErr := s.src.Workspace(ctx)
		s.update(func() {
			if listErr == nil {
				s.applyList(list)
			}
			if stateErr == nil {
				s.applyWorkspace(state)
			}
		})
	}()
}
