package app

import "strings"

// The question boxes of OpenCode, Devin, agy and Codex (shared/wait-tools.ts, which reads them off
// the pane and says how each was measured): what their rows send. Held to the daemon's by the
// table prompt_wait_cases_test.go reads.

func (c *WaitChoice) typeRow() int {
	for i, o := range c.Options {
		if o.Role == "type" {
			return i
		}
	}
	return -1
}

// toolArrows is the way from the cursor to a row, one write or none.
func toolArrows(from, to int) []string {
	switch {
	case to > from:
		return []string{strings.Repeat(keyDown, to-from)}
	case to < from:
		return []string{strings.Repeat(keyUp, from-to)}
	}
	return []string{}
}

// toolRowKeys is wait-tools.ts · toolRowKeys: what a row sends, one entry per write; nil when it cannot.
func toolRowKeys(c *WaitChoice, index int) []string {
	o := c.option(index)
	if o == nil {
		return nil
	}
	switch o.Role {
	case "submit":
		if len(c.Review) > 0 || c.Tool == "devin" {
			return []string{"\r"}
		}
		if c.Tool == "opencode" {
			if c.Typing {
				return []string{"\r", keyRight}
			}
			return []string{keyRight}
		}
		if !c.Typing && isAt(c.Cursor, c.typeRow()) {
			return []string{keyUp, "\r"}
		}
		return []string{"\r"}
	case "type":
		if c.Typing || c.Tool == "codex" {
			return []string{}
		}
		if o.Key != "" {
			return []string{o.Key}
		}
		if c.Cursor == nil {
			return nil
		}
		return toolArrows(*c.Cursor, index)
	}
	if o.Key == "" {
		if c.Cursor == nil {
			return nil
		}
		return append(toolArrows(*c.Cursor, index), "\r")
	}
	if !c.Typing {
		return []string{o.Key}
	}
	if c.Tool == "devin" {
		return []string{keyUp, o.Key}
	}
	return []string{keyEsc, o.Key}
}
