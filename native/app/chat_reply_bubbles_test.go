package app

import "github.com/egoist/mygo/ui"

// chatReplyBubbles draws an agent's replies each under the prompts that asked for it, then what
// prompts draws: the bubbles of the feed's messages, for a test of the bubbles alone.
func (s *Store) chatReplyBubbles(c *ui.Context, k Ink, ws *FleetWorkspace, a FleetAgent, replies []chatReply, width float32, prompts func()) {
	const padX = 10
	for i, r := range replies {
		for _, p := range r.prompts {
			s.chatPromptBubble(c, k, ws, a, p, width*0.8, false)
		}
		s.chatAnswerBubble(c, k, a, r, i, len(replies), width, padX)
	}
	prompts()
}
