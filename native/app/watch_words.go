package app

// The M13 sheets' words, in the order a person reads them: what the views
// draw, and what watch_oracle_test.go reads off the rendered TSX.

const peerPressNote = `Press SAME WORDS only if the other screen shows this sheet too, with these words swapped: its "This computer" is the "The other computer" here. Not the same: that computer is refused, whatever your account says.`

const watchWordsAsk = "The watch shows six words. Are they these?"

const (
	changesBaseChanged = "Your files changed since the share: they apply only if they merge cleanly with yours."
	changesCut         = "The diff is cut short here; Apply applies all of it."
)
