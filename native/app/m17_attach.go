package app

import (
	"context"
	"strings"
	"time"
)

// M17 · AttachButton.tsx and shared/attach.ts · buildAttachmentPaste: a dropped
// or picked file becomes an absolute path pasted into the terminal
// (Terminal.app-style), so the agent reads the file itself. One bracketed-paste
// chunk, escaped, with a trailing space — what agent TUIs expect from a drag-in
// and what keeps them from reading the path as keystrokes.

// m17ShellSafe is attach.ts · SHELL_SAFE: the characters left alone.
func m17ShellSafe(ch rune) bool {
	switch {
	case ch >= 'A' && ch <= 'Z', ch >= 'a' && ch <= 'z', ch >= '0' && ch <= '9':
		return true
	}
	return strings.ContainsRune("_-./+:@,%=", ch)
}

// m17BuildAttachmentPaste is attach.ts · buildAttachmentPaste.
func m17BuildAttachmentPaste(paths []string) string {
	if len(paths) == 0 {
		return ""
	}
	quoted := make([]string, 0, len(paths))
	for _, p := range paths {
		if p == "" {
			continue
		}
		quoted = append(quoted, shellQuotePath(p))
	}
	if len(quoted) == 0 {
		return ""
	}
	return "\x1b[200~" + strings.Join(quoted, " ") + " \x1b[201~"
}

// m17PastePaths pastes a file's path into a terminal, as a drop would (nothing
// in the native app drops files yet: the prompt box's paperclip puts them in the
// draft instead, prompt_attach.go).
func (s *Store) m17PastePaths(terminalID string, paths []string) {
	if paste := m17BuildAttachmentPaste(paths); paste != "" {
		s.m17WriteTerminal(terminalID, paste)
	}
}

func (s *Store) m17WriteTerminal(terminalID, text string) {
	// The same channel the merge of a key into a draft uses (source.Owner.Input).
	in, ok := s.src.(interface {
		Input(ctx context.Context, terminalID, data string) error
	})
	if !ok || terminalID == "" {
		return
	}
	go func() {
		ctx, cancel := context.WithTimeout(s.ctx, 10*time.Second)
		defer cancel()
		_ = in.Input(ctx, terminalID, text)
	}()
}
