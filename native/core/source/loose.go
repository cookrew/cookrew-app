package source

import (
	"context"
	"encoding/json"
	"errors"
)

// Loose words (main/loose-words.ts): words said on the Agents chat page with no @ wait at the
// feed's foot, and the next @ takes them into that agent's prompt. The desktop asks its shell
// (loose:*); another machine's page has no such route, so a Remote is not a LooseBook.

// LooseWord is one message waiting for an @.
type LooseWord struct {
	ID   int64   `json:"id"`
	At   float64 `json:"at"`
	Text string  `json:"text"`
}

// LooseTake is one handover: the words one agent took in, the @'s last.
type LooseTake struct {
	TerminalID string   `json:"terminalId"`
	At         float64  `json:"at"`
	Texts      []string `json:"texts"`
}

// LoosePile is a workspace's waiting words and its recent handovers.
type LoosePile struct {
	Loose []LooseWord `json:"loose"`
	Taken []LooseTake `json:"taken"`
}

// LooseBook is what the chat page asks of its machine about loose words.
type LooseBook interface {
	LooseList(ctx context.Context, workspaceID string) (LoosePile, error)
	LooseAdd(ctx context.Context, workspaceID, text string) (LooseWord, error)
	LooseDrop(ctx context.Context, workspaceID string, id int64) error
	LooseTake(ctx context.Context, terminalID, words string) (LooseTake, error)
}

var errNoLooseShell = errors.New("no shell")

func (o *Owner) LooseList(ctx context.Context, workspaceID string) (LoosePile, error) {
	var out LoosePile
	if o.Link == nil {
		return out, errNoLooseShell
	}
	raw, err := o.invoke(ctx, "loose:list", workspaceID)
	if err != nil {
		return out, err
	}
	return out, json.Unmarshal(raw, &out)
}

func (o *Owner) LooseAdd(ctx context.Context, workspaceID, text string) (LooseWord, error) {
	var out LooseWord
	if o.Link == nil {
		return out, errNoLooseShell
	}
	raw, err := o.invoke(ctx, "loose:add", workspaceID, text)
	if err != nil {
		return out, err
	}
	return out, json.Unmarshal(raw, &out)
}

func (o *Owner) LooseDrop(ctx context.Context, workspaceID string, id int64) error {
	if o.Link == nil {
		return errNoLooseShell
	}
	_, err := o.Link.Invoke(ctx, "loose:drop", workspaceID, id)
	return err
}

func (o *Owner) LooseTake(ctx context.Context, terminalID, words string) (LooseTake, error) {
	var out struct {
		Take LooseTake `json:"take"`
	}
	if o.Link == nil {
		return out.Take, errNoLooseShell
	}
	raw, err := o.invoke(ctx, "loose:take", terminalID, words)
	if err != nil {
		return out.Take, err
	}
	return out.Take, json.Unmarshal(raw, &out)
}
