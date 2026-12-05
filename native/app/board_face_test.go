package app

import "testing"

// A board row wears its harness's face, as AgentAvatar does from the row's
// preset (ink-marks.ts · harnessMark). The roster names presets for people
// ("Claude Code", "Alma"), not by harness id, so the row must map the name:
// handed over as it was, every agent on the board drew the shell prompt.
func TestBoardRowWearsItsHarnessFace(t *testing.T) {
	for _, c := range []struct{ preset, harness string }{
		{"Claude Code", "claude"},
		{"claude", "claude"},
		{"Codex", "codex"},
		{"Alma", "alma"},
		{"Antigravity CLI", "agy"},
		{"DeepSeek Harness", "dsh"},
		{"Shell", "shell"},
	} {
		r := p7Row{boardRow: boardRow{id: "a1", preset: c.preset, phase: "done"}, phase: "done"}
		status := p7InkStatusOfRow(r.phase, r.unread)
		got, want := p7FaceOf(r), FaceOf("a1", c.harness, status, false, weightFor(24))
		if got != want {
			t.Errorf("preset %q drew another face than harness %q's", c.preset, c.harness)
		}
		if c.harness != "shell" && got == FaceOf("a1", "shell", status, false, weightFor(24)) {
			t.Errorf("preset %q drew the shell prompt", c.preset)
		}
		// Antigravity, Devin and Alma draw their maker's logo over the face (avatars.json · overlay).
		if (c.harness == "alma" || c.harness == "agy") && got.Logo == nil {
			t.Errorf("preset %q: no maker's logo on the face", c.preset)
		}
	}
}
