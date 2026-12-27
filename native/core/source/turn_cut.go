package source

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"errors"
	"strconv"
	"strings"
	"unicode/utf16"
)

// FeedPromptMax is how much of a prompt a feed's page carries, in UTF-16 units: over what the six
// lines of a folded bubble hold on a desk 1180 wide. A phone's lines hold a third of it, and asking
// for a third would save one more percent of a busy feed's bytes (measured 2026-12-27).
const FeedPromptMax = 1500

// TextCut is the whole text a cut one stands for (src/main/turn-prompt-cut.ts).
type TextCut struct {
	Length int    `json:"length"`
	Hash   string `json:"hash"`
}

// cutNorm is the words both sides hash: one kind of line end, no blanks around them.
func cutNorm(text string) string {
	return strings.Trim(strings.ReplaceAll(text, "\r\n", "\n"), " \t\r\n")
}

// PromptIs is whether text is the prompt of r, which holds all of it or only its start.
func (r TurnRecord) PromptIs(text string) bool {
	whole, held := cutNorm(text), cutNorm(r.Prompt)
	if r.PromptCut == nil {
		return whole == held
	}
	if !strings.HasPrefix(whole, held) || len(utf16.Encode([]rune(whole))) != r.PromptCut.Length {
		return false
	}
	sum := sha256.Sum256([]byte(whole))
	return base64.RawURLEncoding.EncodeToString(sum[:])[:16] == r.PromptCut.Hash
}

// errTurnGone: the ledger has no turn of that index any more (its nearest page answers instead).
var errTurnGone = errors.New("that turn is no longer in the ledger")

func (r *Remote) WholeTurn(ctx context.Context, id string, index int) (TurnRecord, error) {
	var out TurnTail
	if err := r.API.Get(ctx, turnTailPath(id, 1)+"&aroundIndex="+strconv.Itoa(index), &out); err != nil {
		return TurnRecord{}, err
	}
	if len(out.Turns) != 1 || out.Turns[0].Index != index || out.Turns[0].PromptCut != nil {
		return TurnRecord{}, errTurnGone
	}
	return out.Turns[0], nil
}
