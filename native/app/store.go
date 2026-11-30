// Package app is Cookrew's UI: the state the views read and the views.
package app

import (
	"context"
	"encoding/json"
	"time"

	"github.com/cookrew/cookrew-app/native/core/source"
)

// Workspace is the part of src/shared/model.ts · WorkspaceState the
// views read so far. Fields are added as screens are ported.
type Workspace struct {
	Name  string            `json:"name"`
	Dir   string            `json:"dir"`
	Dirs  []string          `json:"dirs"`
	Nodes []json.RawMessage `json:"nodes"`
}

// Store is the UI's state. Read and written on the main thread only;
// changes from goroutines go through the update function.
type Store struct {
	Link      string // live, reconnecting, failed, or "" before the first word
	Workspace *Workspace
	Err       string
}

// Updater runs fn on the main thread and redraws (mygo.Window.Update).
type Updater func(fn func())

// Run loads the workspace and follows changes until ctx ends.
func (s *Store) Run(ctx context.Context, src source.Source, update Updater) {
	go func() {
		lctx, cancel := context.WithTimeout(ctx, 15*time.Second)
		defer cancel()
		raw, err := src.Workspace(lctx)
		update(func() {
			if err != nil {
				s.Err = err.Error()
				return
			}
			s.applyWorkspace(raw)
		})
	}()
	go src.Follow(ctx, func(c source.Change) {
		update(func() {
			switch c.Kind {
			case source.WorkspaceChanged:
				s.applyWorkspace(c.Payload)
			case source.LinkChanged:
				var state string
				if json.Unmarshal(c.Payload, &state) == nil {
					s.Link = state
				}
			}
		})
	})
}

func (s *Store) applyWorkspace(raw json.RawMessage) {
	var w Workspace
	if err := json.Unmarshal(raw, &w); err != nil {
		s.Err = "workspace: " + err.Error()
		return
	}
	s.Workspace, s.Err = &w, ""
}
