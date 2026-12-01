package app

import "strings"

// The M13 sheets' words, in the order a person reads them: what the views
// draw, and what watch_oracle_test.go reads off the rendered TSX.

// peerSheetTexts is SealPeerSheet's words: the failed sheet, else the waiting
// computer's, else none.
func peerSheetTexts(peer *waitingPeer, failed bool) []string {
	if failed {
		return []string{"Blocked only in part", blockedPartly, "OK"}
	}
	if peer == nil {
		return []string{}
	}
	return seenLines(
		"Another of your computers",
		peerIntro(peer.DeviceID),
		"This computer",
		strings.Join(peer.Mine, " "),
		"The other computer",
		strings.Join(peer.Theirs, " "),
		peerPressNote,
		"LATER", "NOT THE SAME", "SAME WORDS",
	)
}

// seenLines keeps the lines a person sees: a line of nothing but space is not drawn.
func seenLines(lines ...string) []string {
	out := []string{}
	for _, l := range lines {
		if jsTrim(l) != "" {
			out = append(out, l)
		}
	}
	return out
}

const peerPressNote = `Press SAME WORDS only if the other screen shows this sheet too, with these words swapped: its "This computer" is the "The other computer" here. Not the same: that computer is refused, whatever your account says.`

const watchWordsAsk = "The watch shows six words. Are they these?"

// watchSealTexts is WatchSealWordsView's words (note "" is null).
func watchSealTexts(pending []pendingWatchKey, note string) []string {
	out := []string{}
	if note != "" {
		out = append(out, note)
	}
	for _, row := range pending {
		out = append(out, watchWordsAsk)
		if w := strings.Join(row.Words, " "); jsTrim(w) != "" {
			out = append(out, w)
		}
		out = append(out, "NOT THE SAME", "SAME WORDS ON THE WATCH")
	}
	return out
}

const (
	changesBaseChanged = "Your files changed since the share: they apply only if they merge cleanly with yours."
	changesCut         = "The diff is cut short here; Apply applies all of it."
)

// changesBodyTexts is ChangesBody's words.
func changesBodyTexts(r shareReview) []string {
	out := []string{}
	if r.BaseChanged {
		out = append(out, changesBaseChanged)
	}
	for _, f := range r.Files {
		if jsTrim(f.Path) != "" {
			out = append(out, f.Path)
		}
		out = append(out, shareCount(f.Adds, "+"), shareCount(f.Dels, "−"))
	}
	if jsTrim(r.Text) != "" {
		out = append(out, r.Text)
	}
	if r.Cut {
		out = append(out, changesCut)
	}
	return out
}
