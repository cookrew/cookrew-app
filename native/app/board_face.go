package app

// p7FaceOf is a board row's face (AgentRow.tsx · AgentAvatar preset=row.preset):
// the roster names a preset for people ("Claude Code"), so it is read through
// HarnessOf, as the troop and the prompt menus do. Handed to FaceOf as it
// was, no avatar matched and every row drew the shell prompt.
func p7FaceOf(r p7Row) *Face {
	return FaceOf(r.id, HarnessOf(r.preset), p7InkStatusOfRow(r.phase, r.unread), r.orch, weightFor(24))
}
