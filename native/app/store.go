// Package app holds the shared MyGo views and their state.
package app

import (
	"context"
	"encoding/json"
	"fmt"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
)

type Card struct {
	ID   string `json:"id"`
	Kind string `json:"kind"`
	Name string `json:"name"`
}

type Workspace struct {
	Name  string `json:"name"`
	Dir   string `json:"dir"`
	Nodes []Card `json:"nodes"`
}

type WorkspaceMeta struct {
	ID   string `json:"id"`
	Name string `json:"name"`
	Icon string `json:"icon"`
}

type WorkspaceList struct {
	Workspaces []WorkspaceMeta `json:"workspaces"`
	ActiveID   string          `json:"activeId"`
}

// Store is read and written on the UI thread. Network results go through update.
type Store struct {
	Link      string
	Workspace *Workspace
	List      WorkspaceList
	Err       string
	Skin      string

	ctx      context.Context
	src      source.Source
	update   Updater
	pending  bool
	inBoard  bool
	stateRev uint64
	listRev  uint64
}

type Updater func(fn func())

func (s *Store) Run(ctx context.Context, src source.Source, update Updater) {
	s.ctx, s.src, s.update = ctx, src, update
	go src.Follow(ctx, func(c source.Change) {
		update(func() {
			if ctx.Err() != nil {
				return
			}
			switch c.Kind {
			case source.WorkspaceChanged:
				if !s.pending {
					s.stateRev++
					s.applyWorkspace(c.Payload)
				}
			case source.WorkspacesChanged:
				if !s.pending {
					s.listRev++
					s.applyList(c.Payload)
				}
			case source.LinkChanged:
				json.Unmarshal(c.Payload, &s.Link)
			case source.SkinChanged:
				json.Unmarshal(c.Payload, &s.Skin)
			}
		})
	})
	stateRev, listRev := s.stateRev, s.listRev
	go func() {
		load, cancel := context.WithTimeout(ctx, 15*time.Second)
		defer cancel()
		// Each answer keeps its own error: the closures run later, on the UI thread.
		state, stateErr := src.Workspace(load)
		update(func() {
			if ctx.Err() != nil || s.stateRev != stateRev || s.pending {
				return
			}
			if stateErr != nil {
				s.Err = stateErr.Error()
				return
			}
			s.applyWorkspace(state)
		})
		list, listErr := src.Workspaces(load)
		update(func() {
			if ctx.Err() != nil || s.listRev != listRev || s.pending {
				return
			}
			if listErr != nil {
				if s.Err == "" {
					s.Err = listErr.Error()
				}
				return
			}
			s.applyList(list)
		})
		if skin, err := src.Skin(load); err == nil && skin != "" {
			update(func() {
				if ctx.Err() == nil && s.Skin == "" {
					s.Skin = skin
				}
			})
		}
	}()
}

func (s *Store) openWorkspace(id string) {
	if s.pending || s.src == nil {
		return
	}
	if s.List.ActiveID == id && s.Workspace != nil {
		s.inBoard = true
		return
	}
	s.pending = true
	s.Err = ""
	s.stateRev++
	s.listRev++
	go func() {
		ctx, cancel := context.WithTimeout(s.ctx, 15*time.Second)
		defer cancel()
		list, err := s.src.SwitchWorkspace(ctx, id)
		var state json.RawMessage
		if err == nil {
			state, err = s.src.Workspace(ctx)
		}
		s.update(func() {
			if s.ctx.Err() != nil {
				return
			}
			s.pending = false
			if list != nil {
				s.applyList(list)
			}
			if err != nil {
				if list != nil {
					s.Workspace = nil
				}
				s.Err = fmt.Sprintf("Cannot open workspace: %v", err)
				return
			}
			s.inBoard = s.applyWorkspace(state)
		})
	}()
}

func (s *Store) applyWorkspace(raw json.RawMessage) bool {
	var w *Workspace
	if err := json.Unmarshal(raw, &w); err != nil || w == nil {
		s.Err = "Cannot read workspace"
		return false
	}
	s.Workspace, s.Err = w, ""
	return true
}

func (s *Store) applyList(raw json.RawMessage) {
	var list WorkspaceList
	if err := json.Unmarshal(raw, &list); err != nil {
		s.Err = "Cannot read workspaces"
		return
	}
	s.List = list
}
