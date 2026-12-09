package app

import (
	"context"

	"github.com/cookrew/cookrew-app/native/core/source"
)

// p1CardDropped is quick-reply.tsx · usePromptAttach's drop on a card's reply
// (P1): the files go into the agent's draft as paths, through the prompt's own
// attach (pathsForDropped: a file macOS hands over only for the drag is saved
// first), the same draft the prompt keeps for that agent (draftKey(agent.id)).
func (s *Store) p1CardDropped(agentID string, files []string) {
	s.attachInto(agentID, func(ctx context.Context, pr source.Prompting) ([]string, error) {
		return pathsForDropped(ctx, pr, files, dropsAreBytes)
	})
}
